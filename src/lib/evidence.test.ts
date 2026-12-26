import { expect, test } from "vitest"

import { blockProgram } from "@/shared/policy"
import { serviceOf } from "@/shared/services"
import type { Finding, Revision, Sensor } from "@/shared/types"
import {
  effectOf,
  isCurrent,
  openBlocksOf,
  outsideOf,
  programStateOf,
} from "./evidence"
import type { FleetBox } from "./fleet-model"

const NODE = "node-a"
const NOW = 1_000_000

const revision = (rev: number, createdAt: number, blockedHosts: string[]) =>
  ({ rev, createdAt, blockedHosts, fileName: `r${rev}.dw` }) as Revision

const box = (
  name: string,
  loaded: string,
  { network = true, node = NODE, startedAt = 0, ...rest } = {} as {
    network?: boolean
    node?: string
    startedAt?: number
    coverage?: string
    enforcement?: string
  }
) =>
  ({
    name,
    coverage: rest.coverage ?? "pending",
    run: {
      runId: `run-${name}-${startedAt}`,
      boxName: `id-${name}`,
      startedAt,
      policy: { subject: loaded, enforcement: rest.enforcement ?? "enforce" },
      ...(network && {
        network: { node, namespace: "agents", pod: `${name}-0` },
      }),
    },
  }) as FleetBox

const finding = (
  name: string | undefined,
  rest: Partial<Finding>
): Finding => ({
  id: `${name} ${rest.kind ?? "blocked_host"} ${rest.address ?? ""}`,
  kind: "blocked_host",
  firstAt: 500_000,
  lastAt: 900_000,
  count: 35,
  bytesSent: 10_920,
  network: { node: NODE, namespace: "agents", pod: `${name}-0` },
  boxName: name && `id-${name}`,
  binary: "/opt/box/box",
  address: "104.20.4.235",
  port: 443,
  host: "pastebin.com",
  declared: false,
  ...rest,
})

const sensor = (node: string, healthy = true): [string, Sensor] => [
  node,
  { node, healthy, problems: [], unseen: 0, lastSeenAt: NOW },
]

const viewOf = (findings: Finding[], revisions: Revision[]) => ({
  now: NOW,
  revisions,
  findings: new Map(findings.map((f) => [f.id, f])),
  sensors: new Map([sensor(NODE), sensor("node-b", false)]),
})

const PASTEBIN = serviceOf("pastebin.com")
const BLOCK = [
  revision(1, 0, []),
  revision(2, 400_000, ["pastebin.com"]),
  revision(3, 600_000, ["pastebin.com", "ngrok.io"]),
]

test("a block shows how far it reached each box", () => {
  const boxes = [
    box("newest", "r3.dw", { coverage: "enforced" }),
    box("loaded", "r2.dw"),
    box("quiet", "r1.dw"),
    box("unmatched", "r1.dw", { network: false }),
    box("blind", "r1.dw", { node: "node-b" }),
    box("watcher", "r3.dw", { enforcement: "log_only" }),
    box("lost", "r1.dw", { coverage: "silent" }),
    box("gone", "r1.dw", { coverage: "ended" }),
    box("open", "r1.dw"),
  ]
  const byName = (name: string) => boxes.find((b) => b.name === name)!
  const none = { connections: 0, bytesSent: 0 }
  expect(
    effectOf(viewOf([finding("open", {})], BLOCK), boxes, PASTEBIN)
  ).toEqual({
    since: BLOCK[1],
    boxes: [
      {
        box: byName("open"),
        state: "open",
        connections: 35,
        bytesSent: 10_920,
      },
      { box: byName("watcher"), state: "log_only", ...none },
      { box: byName("unmatched"), state: "unchecked", ...none },
      { box: byName("blind"), state: "unchecked", ...none },
      { box: byName("quiet"), state: "quiet", ...none },
      { box: byName("lost"), state: "silent", ...none },
      { box: byName("newest"), state: "loaded", ...none },
      { box: byName("loaded"), state: "loaded", ...none },
    ],
  })
})

test("without a sensor, a block shows only what Box reports", () => {
  const older = box("older", "r1.dw", { network: false })
  const loaded = box("loaded", "r3.dw", { network: false })
  const none = { connections: 0, bytesSent: 0 }
  expect(
    effectOf(
      { ...viewOf([], BLOCK), sensors: new Map() },
      [loaded, older],
      PASTEBIN
    )
  ).toEqual({
    since: BLOCK[1],
    boxes: [
      { box: older, state: "older", ...none },
      { box: loaded, state: "loaded", ...none },
    ],
  })
})

test("a service that the newest policy does not block has no block to follow", () => {
  const unblocked = [...BLOCK, revision(4, 700_000, [])]
  expect(effectOf(viewOf([], unblocked), [], PASTEBIN)).toBeUndefined()
})

test("a restart or a removed block ends a finding", () => {
  const seen = finding("open", {})
  const before = box("open", "r1.dw")
  const after = box("open", "r3.dw", { startedAt: 950_000 })
  const view = viewOf([seen], BLOCK)
  const open = { box: before, app: PASTEBIN.id, connections: 35 }
  const removed = viewOf([seen], [...BLOCK, revision(4, 950_000, [])])
  const blockedAgain = viewOf(
    [seen],
    [...removed.revisions, revision(5, 960_000, ["pastebin.com"])]
  )
  expect(
    [
      [view, before],
      [view, after],
      [removed, before],
      [blockedAgain, before],
    ].map(([v, b]) => {
      const [state, boxes] = [v as typeof view, [b as FleetBox]]
      return [openBlocksOf(state, boxes), isCurrent(seen, state, boxes)]
    })
  ).toEqual([
    [[open], true],
    [[], false],
    [[], false],
    [[], false],
  ])
})

test("a denial that failed stays, and an unknown box counts while it is recent", () => {
  const view = viewOf([], BLOCK)
  const cases: [Finding, boolean][] = [
    [finding("gone", { kind: "after_denial" }), true],
    [finding("gone", { kind: "direct" }), false],
    [finding(undefined, { kind: "unrecorded" }), true],
    [
      finding(undefined, { kind: "unrecorded", lastAt: NOW - 3_600_000 }),
      false,
    ],
  ]
  expect(cases.map(([f]) => isCurrent(f, view, []))).toEqual(
    cases.map(([, current]) => current)
  )
})

test("traffic outside Box names one address and counts several", () => {
  const boxes = [box("a", "r3.dw"), box("b", "r3.dw", { coverage: "ended" })]
  const direct = (name: string | undefined, address: string) =>
    finding(name, { kind: "direct", host: undefined, address, count: 2 })
  const of = (...findings: Finding[]) =>
    outsideOf(viewOf(findings, BLOCK), boxes)
  const runIds = [boxes[0].run.runId]
  expect([
    of(),
    of(direct("b", "203.0.113.7")),
    of(direct("a", "203.0.113.7")),
    of(direct("a", "203.0.113.7"), direct(undefined, "203.0.113.8")),
  ]).toEqual([
    undefined,
    undefined,
    { title: "203.0.113.7:443", connections: 2, runIds },
    { title: "2 addresses", connections: 4, runIds },
  ])
})

test("a program can be blocked only when Box started it, and the block counts when the box loads it", () => {
  const program = "/opt/tools/sync"
  const direct = finding("a", { kind: "direct", host: undefined, program })
  const open = { ...revision(1, 0, []), text: "" }
  const blocked = { ...revision(2, 1, []), text: blockProgram("", program) }
  const state = (seen: Finding, revisions: Revision[], loaded = "r1.dw") =>
    programStateOf(seen, { revisions }, [box("a", loaded)])
  expect([
    state({ ...direct, program: undefined }, [open]),
    state({ ...direct, program: '/opt/a"b' }, [open]),
    state(direct, [open]),
    state(direct, [open, blocked]),
    state(direct, [open, blocked], "r2.dw"),
  ]).toEqual([
    { kind: "not_started_by_box" },
    { kind: "not_started_by_box" },
    { kind: "open", program },
    { kind: "blocked", program, removable: true, loaded: false },
    { kind: "blocked", program, removable: true, loaded: true },
  ])
})
