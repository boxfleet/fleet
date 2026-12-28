import { evidenceOf } from "@/shared/coverage"
import { parsePolicy } from "@/shared/dogwood"
import { isWatching, targetOf } from "@/shared/observed"
import { isBlockableProgram, programBlock } from "@/shared/policy"
import { serviceOf, type Service } from "@/shared/services"
import { TREND_MINUTES } from "@/shared/trend"
import type { BoxRun, Finding, Revision } from "@/shared/types"
import { loadedBy, type FleetBox } from "./fleet-model"
import type { FleetView } from "./fleet-store"

type Evidence = Pick<FleetView, "findings" | "sensors" | "revisions" | "now">

/** How far a block has reached one box. */
export type BlockState =
  "open" | "log_only" | "older" | "unchecked" | "quiet" | "silent" | "loaded"

const ORDER: BlockState[] = [
  "open",
  "log_only",
  "older",
  "unchecked",
  "quiet",
  "silent",
  "loaded",
]

export interface BlockedBox {
  box: FleetBox
  state: BlockState
  connections: number
  bytesSent: number
}

export interface BlockEffect {
  since: Revision
  boxes: BlockedBox[]
}

/** A box that restarts keeps its name, so an old finding must not follow it into the new run. */
const isOfRun = ({ boxName, network, lastAt }: Finding, run: BoxRun) =>
  boxName === run.boxName &&
  lastAt >= run.startedAt &&
  (!run.network || run.network.pod === network.pod)

/** The revisions since the service was blocked. Each one holds the block. */
function blockingRevisions(
  revisions: Revision[],
  { domains }: Service
): Revision[] {
  const last = revisions.findLastIndex(
    ({ blockedHosts }) =>
      !domains.every((domain) => blockedHosts.includes(domain))
  )
  return revisions.slice(last + 1)
}

/** `undefined` when the newest policy does not block the service. */
export function effectOf(
  { findings, sensors, revisions, now }: Evidence,
  boxes: FleetBox[],
  service: Service
): BlockEffect | undefined {
  const blocking = blockingRevisions(revisions, service)
  const since = blocking.at(0)
  if (!since) return undefined
  const violations = [...findings.values()].filter(
    ({ kind, host, lastAt }) =>
      kind === "blocked_host" &&
      host !== undefined &&
      serviceOf(host).id === service.id &&
      lastAt > since.createdAt
  )

  function stateOf({ run, coverage }: FleetBox, isOpen: boolean): BlockState {
    if (coverage === "silent") return "silent"
    if (isOpen) return "open"
    if (blocking.some((revision) => evidenceOf(run, revision)))
      return run.policy?.enforcement === "log_only" ? "log_only" : "loaded"
    if (sensors.size === 0) return "older"
    const sensor = run.network && sensors.get(run.network.node)
    return sensor && isWatching(sensor, now) ? "quiet" : "unchecked"
  }

  const reached = boxes
    .filter(({ coverage }) => coverage !== "ended")
    .map((box): BlockedBox => {
      const own = violations.filter((finding) => isOfRun(finding, box.run))
      return {
        box,
        state: stateOf(box, own.length > 0),
        connections: own.reduce((sum, { count }) => sum + count, 0),
        bytesSent: own.reduce((sum, { bytesSent }) => sum + bytesSent, 0),
      }
    })
  return {
    since,
    boxes: reached.sort(
      (a, b) =>
        ORDER.indexOf(a.state) - ORDER.indexOf(b.state) ||
        b.connections - a.connections
    ),
  }
}

export interface OpenBlock {
  box: FleetBox
  app: string
  connections: number
}

export function openBlocksOf(view: Evidence, boxes: FleetBox[]): OpenBlock[] {
  const services = new Map<string, Service>()
  for (const { kind, host } of view.findings.values()) {
    if (kind !== "blocked_host" || !host) continue
    const service = serviceOf(host)
    services.set(service.id, service)
  }
  return [...services.values()].flatMap((service) =>
    (effectOf(view, boxes, service)?.boxes ?? [])
      .filter(({ state }) => state === "open")
      .map(({ box, connections }) => ({ box, app: service.id, connections }))
  )
}

/** What the policy does about a program that connects without Box. */
export type ProgramState =
  | { kind: "not_started_by_box" }
  | { kind: "open"; program: string }
  | { kind: "blocked"; program: string; removable: boolean; loaded: boolean }

export function programStateOf(
  { program, ...finding }: Finding,
  known: Pick<FleetView, "revisions"> & Partial<Pick<FleetView, "boxPolicies">>,
  boxes: FleetBox[]
): ProgramState {
  if (!program || !isBlockableProgram(program))
    return { kind: "not_started_by_box" }
  const blockIn = (revision: Revision | undefined) => {
    try {
      return revision && programBlock(parsePolicy(revision.text), program)
    } catch {
      return undefined
    }
  }
  const block = blockIn(known.revisions.at(-1))
  if (!block) return { kind: "open", program }
  const run = runOf(finding, boxes)?.run
  const loaded = run && loadedBy(known, run)
  return {
    kind: "blocked",
    program,
    removable: block.removable,
    loaded: blockIn(loaded) !== undefined,
  }
}

const runOf = (finding: Finding, boxes: FleetBox[]) =>
  boxes.find(
    ({ run, coverage }) => coverage !== "ended" && isOfRun(finding, run)
  )

/** False when the box ended or the block now holds. A denial that failed stays until someone looks. */
export function isCurrent(
  finding: Finding,
  view: Evidence,
  boxes: FleetBox[]
): boolean {
  if (finding.kind === "after_denial") return true
  if (!finding.boxName)
    return view.now - finding.lastAt < TREND_MINUTES * 60_000
  const box = runOf(finding, boxes)
  if (!box || finding.kind !== "blocked_host") return !!box
  const app = finding.host && serviceOf(finding.host).id
  return openBlocksOf(view, boxes).some(
    (open) => open.app === app && open.box === box
  )
}

export interface Outside {
  title: string
  connections: number
  /** The boxes that the hub knows, for the lines on the map. */
  runIds: string[]
}

/** What the tools that do not go through Box reached. */
export function outsideOf(
  view: Evidence,
  boxes: FleetBox[]
): Outside | undefined {
  const direct = [...view.findings.values()].filter(
    (finding) => finding.kind === "direct" && isCurrent(finding, view, boxes)
  )
  if (direct.length === 0) return undefined
  const targets = new Set(direct.map(targetOf))
  return {
    title: targets.size === 1 ? [...targets][0] : `${targets.size} addresses`,
    connections: direct.reduce((sum, { count }) => sum + count, 0),
    runIds: [
      ...new Set(
        direct.flatMap((finding) => runOf(finding, boxes)?.run.runId ?? [])
      ),
    ],
  }
}

export const findingsOfRun = ({ findings }: Evidence, run: BoxRun) =>
  [...findings.values()]
    .filter((finding) => isOfRun(finding, run))
    .sort((a, b) => b.lastAt - a.lastAt)
