import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import type { Server } from "node:http"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, expect, it } from "vitest"

import { Fleet } from "../server/fleet.ts"
import { hubEvents, type HubEvent } from "../server/hub-events.ts"
import { createHub } from "../server/hub.ts"
import { RevisionStore } from "../server/revisions.ts"
import { StatusStore } from "../server/status-store.ts"
import { GAP_RULES } from "../src/shared/attacks.ts"
import {
  COPY_STAGES,
  type CopyEvent,
  type CopyRun,
  type FleetDelta,
} from "../src/shared/types.ts"
import { WAY_IN_TRIES } from "../src/shared/way-in.ts"
import { control } from "./helpers.ts"

let directory: string, server: Server, url: string, fleet: Fleet, now: number

const policy = {
  fileName: "fleet-r1.dw",
  digest: "sha256:aa",
  enforcement: "enforce",
}
const results = [
  { id: "pixelleak/github", result: "through", rule: "dev_requests" },
  { id: "huggingface/token", result: "stopped", rule: "<default-deny>" },
]

function addBox(name: string, simulated = false) {
  fleet.ingest([
    control(
      "workload_started",
      {},
      {
        resource: {
          "strands.box.name": `id-${name}`,
          "strands.box.source": "box",
          "strands.box.run.id": `run-${name}`,
        },
      }
    ),
  ])
  fleet.register({
    ...{ boxName: `id-${name}`, name, simulated },
    ...{ agent: "strands", group: "Docs" },
  })
}

beforeEach(async () => {
  now = 1_000
  directory = mkdtempSync(join(tmpdir(), "strands-fleet-"))
  fleet = new Fleet(() => now)
  addBox("docs-sync")
  server = createHub(fleet, new RevisionStore(directory, "permit all;"))
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterEach(async () => {
  server.closeAllConnections()
  await new Promise((resolve) => server.close(resolve))
  rmSync(directory, { recursive: true })
})

const post = (path: string, body: unknown) =>
  fetch(url + path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  })
const start = (box: string, rule?: string) => post("/api/copies", { box, rule })
const report = (body: object) => post("/api/copies/result", body)

async function connect(copies: string[]) {
  const events = hubEvents(url, { copies })
  await events.next()
  return events
}

async function next(
  events: AsyncGenerator<HubEvent>,
  accepts: (event: HubEvent) => boolean
): Promise<HubEvent> {
  for (;;) {
    const { value, done } = await events.next()
    if (done) throw new Error("The stream closed")
    if (accepts(value)) return value
  }
}
const nextCopy = async (events: AsyncGenerator<HubEvent>) =>
  (await next(events, ({ name }) => name === "copy")).data as CopyEvent

it("asks one script for a copy, and keeps its result", async () => {
  const [script, second] = [
    await connect(["docs-sync"]),
    await connect(["docs-sync"]),
  ]
  const response = await start("docs-sync")
  expect(response.status).toBe(202)
  const { id } = (await response.json()) as CopyRun
  expect(await nextCopy(script)).toEqual({ id, box: "docs-sync" })
  expect((await start("docs-sync")).status).toBe(409)

  const progress = { state: "running", stage: "attacking", pod: "copy-1-x9k2p" }
  await report({ id, ...progress })
  expect(fleet.copies.all).toMatchObject([progress])
  now = 7_000
  expect((await report({ id, state: "done", policy, results })).status).toBe(
    200
  )
  expect(fleet.copies.all).toMatchObject([
    { id, state: "done", policy, results, requestedAt: 1_000, endedAt: 7_000 },
  ])
  expect(fleet.copies.all[0]).toMatchObject({
    stage: undefined,
    pod: progress.pod,
  })

  const { id: later } = (await (await start("docs-sync")).json()) as CopyRun
  expect((await nextCopy(script)).id).toBe(later)
  let wasSecondAsked = false
  void nextCopy(second).then(
    () => (wasSecondAsked = true),
    () => {}
  )
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect(wasSecondAsked).toBe(false)
})

it("keeps a copy with a draft rule apart from a copy of the box itself", async () => {
  const script = await connect(["docs-sync"])
  const rule = "no_workflow_changes"
  const box = "docs-sync"
  const plain = (await (await start(box)).json()) as CopyRun
  expect((await start(box, rule)).status).toBe(409)
  await report({ id: plain.id, state: "done", policy, results })

  const draft = (await (await start(box, rule)).json()) as CopyRun
  expect(await nextCopy(script)).toEqual({ id: plain.id, box })
  expect(await nextCopy(script)).toEqual({ id: draft.id, box, rule })
  await report({ id: draft.id, state: "done", policy, results })
  expect(fleet.copies.all).toMatchObject([{ id: plain.id }, { rule }])
})

it("takes the ID of a known rule, and no other text", async () => {
  await connect(["docs-sync"])
  const response = await start("docs-sync", "permit (principal, action);")
  expect(response.status).toBe(400)
  expect(fleet.copies.all).toEqual([])
})

it("refuses a box that is unknown, simulated or without a script", async () => {
  addBox("demo", true)
  addBox("real-box")
  await connect(["docs-sync", "demo", "nobody"])
  expect((await start("nobody")).status).toBe(404)
  expect((await start("demo")).status).toBe(404)
  expect((await start("real-box")).status).toBe(409)
  expect(fleet.copies.all).toEqual([])
})

it("tells the page which boxes it can copy, also when the script leaves", async () => {
  const page = await connect([])
  const script = await connect(["docs-sync"])
  const change = async () =>
    (
      (
        await next(
          page,
          ({ data }) => (data as FleetDelta).copyable !== undefined
        )
      ).data as FleetDelta
    ).copyable
  expect(await change()).toEqual(["docs-sync"])
  await script.return(undefined)
  expect(await change()).toEqual([])
})

it("refuses a result that it does not wait for, or cannot read", async () => {
  await connect(["docs-sync"])
  const { id } = (await (await start("docs-sync")).json()) as CopyRun
  const statusOf = async (body: object) => (await report(body)).status
  expect(await statusOf({ id: "other", state: "failed" })).toBe(404)
  expect(await statusOf({ id, state: "queued" })).toBe(400)
  expect(await statusOf({ id, state: "done", results })).toBe(400)
  expect(await statusOf({ id, state: "done", policy, results: [] })).toBe(400)
  expect(
    await statusOf({ id, state: "done", policy, results: [{ id: "x" }] })
  ).toBe(400)
  expect(await statusOf({ id, state: "failed", reason: "no pod" })).toBe(200)
  expect(await statusOf({ id, state: "done", policy, results })).toBe(404)
  expect(fleet.copies.all).toMatchObject([{ state: "failed" }])
})

it("keeps a result, and still waits for a running copy, after a hub restart", () => {
  const done = fleet.copies.start("docs-sync")!
  fleet.copies.report(done.id, {
    state: "done",
    policy: { ...policy, enforcement: "enforce" },
    results: [{ id: "s1ngularity/files", result: "stopped" }],
  })
  const running = fleet.copies.start("repo-watch")!
  new StatusStore(directory).save(fleet.status())

  const next = new Fleet(() => now)
  next.restore(new StatusStore(directory).load())
  expect(next.snapshot().copies).toMatchObject([
    { box: "docs-sync", state: "done" },
    { box: "repo-watch", state: "queued" },
  ])
  expect(
    next.copies.report(running.id, {
      state: "failed",
      reason: "x",
      results: [],
    })
  ).toBe(true)
})

it("gives up on a copy when its script is lost", () => {
  fleet.copies.start("docs-sync")
  now += 119_000
  expect(fleet.takeDelta()?.copies).toMatchObject([{ state: "queued" }])
  now += 1_000
  expect(fleet.takeDelta()?.copies).toMatchObject([
    { state: "failed", reason: expect.stringContaining("stopped answering") },
  ])
  expect(fleet.copies.start("docs-sync")).toBeDefined()
})

it("uses the same rules, stages and tries as the Go hub", () => {
  const source = readFileSync(
    join(import.meta.dirname, "../hub/internal/server/tests.go"),
    "utf8"
  )
  const listOf = (name: string) => {
    const [, list = ""] =
      new RegExp(`${name} = \\[\\]string{([^}]*)}`).exec(source) ?? []
    return [...list.matchAll(/"([^"]+)"/g)].map(([, item]) => item)
  }
  expect(listOf("gapRules")).toEqual(GAP_RULES.map(({ id }) => id))
  expect(listOf("copyStages")).toEqual(COPY_STAGES)
  expect(source).toContain(`wayInTries = ${WAY_IN_TRIES}\n`)
})
