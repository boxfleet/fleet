import { useSyncExternalStore } from "react"

import type { PolicyDraft, PolicyReplay } from "@/shared/policy-change"
import { trim } from "@/shared/trim"
import {
  copyKey,
  type BoxPolicy,
  type BoxProfile,
  type BoxRef,
  type BoxRun,
  type CopyRun,
  type Decision,
  type Denial,
  type Finding,
  type FleetDelta,
  type FleetSnapshot,
  type ClusterPolicy,
  type Guard,
  type HostStat,
  type Revision,
  type Route,
  type Sensor,
} from "@/shared/types"
import type { WayInRun } from "@/shared/way-in"
import { at, BASE } from "@/lib/base"

const MAX_DECISIONS = 400
const MAX_ENTRIES = 2_000
/** Three missed heartbeats. A proxy can hold a stream open after the hub behind it is gone. */
const STALE_AFTER_MS = 6_000

export interface FleetView {
  connected: boolean
  /** False until the first snapshot arrives. */
  loaded: boolean
  now: number
  runs: Map<string, BoxRun>
  profiles: Map<string, BoxProfile>
  hosts: Map<string, HostStat>
  routes: Map<string, Route>
  denials: Map<string, Denial>
  ruleHits: Map<string, number>
  decisions: Decision[]
  revisions: Revision[]
  findings: Map<string, Finding>
  sensors: Map<string, Sensor>
  /** The latest attack copy of each box, with and without a draft rule, by `copyKey`. */
  copies: Map<string, CopyRun>
  copyable: string[]
  /** The latest test of each way in, by the ID of its attack. */
  wayIns: Map<string, WayInRun>
  testableWayIns: string[]
  /** `undefined` in a hub that cannot give a rule to some boxes only. */
  guards: Guard[] | undefined
  /** The policy that a box must load when a guard reaches it, by the box name of its run. */
  boxPolicies: Map<string, Revision>
  /** `undefined` in a hub beside no Box Operator, which knows its own policy only. */
  policies: ClusterPolicy[] | undefined
}

let view: FleetView = {
  connected: false,
  loaded: false,
  now: Date.now(),
  runs: new Map(),
  profiles: new Map(),
  hosts: new Map(),
  routes: new Map(),
  denials: new Map(),
  ruleHits: new Map(),
  decisions: [],
  revisions: [],
  findings: new Map(),
  sensors: new Map(),
  copies: new Map(),
  copyable: [],
  wayIns: new Map(),
  testableWayIns: [],
  guards: undefined,
  boxPolicies: new Map(),
  policies: undefined,
}
/** The hub's clock minus ours, so ages stay right when the two machines disagree. */
let skew = 0

const listeners = new Set<() => void>()
const decisionListeners = new Set<(decisions: Decision[]) => void>()

function update(next: Partial<FleetView>) {
  view = { ...view, now: Date.now() + skew, ...next }
  listeners.forEach((listener) => listener())
}

function merged<T>(into: Map<string, T>, items: T[], key: (item: T) => string) {
  if (items.length === 0) return into
  const next = new Map(into)
  for (const item of items) {
    next.delete(key(item))
    next.set(key(item), item)
  }
  trim(next, MAX_ENTRIES)
  return next
}

const byBox = (policies: BoxPolicy[]) =>
  new Map(policies.map((policy) => [policy.box, policy]))

const routeKey = ({ boxName, host }: Route) => `${boxName} ${host ?? ""}`

let heardAt = 0

function openStream() {
  const stream = new EventSource(at("/api/stream"))
  heardAt = Date.now()
  stream.addEventListener("heartbeat", () => {
    heardAt = Date.now()
  })
  stream.addEventListener("snapshot", (event) => {
    heardAt = Date.now()
    const snapshot: FleetSnapshot = JSON.parse(event.data)
    skew = snapshot.now - Date.now()
    update({
      connected: true,
      loaded: true,
      runs: merged(new Map(), snapshot.runs, (run) => run.runId),
      profiles: merged(new Map(), snapshot.profiles, (p) => p.boxName),
      hosts: merged(new Map(), snapshot.hosts, (host) => host.host),
      routes: merged(new Map(), snapshot.routes, routeKey),
      denials: merged(new Map(), snapshot.denials, (denial) => denial.id),
      ruleHits: new Map(snapshot.ruleHits.map((r) => [r.rule, r.hits])),
      decisions: snapshot.decisions,
      revisions: snapshot.revisions,
      findings: merged(new Map(), snapshot.findings ?? [], (f) => f.id),
      sensors: merged(new Map(), snapshot.sensors ?? [], (s) => s.node),
      copies: merged<CopyRun>(new Map(), snapshot.copies ?? [], copyKey),
      copyable: snapshot.copyable ?? [],
      wayIns: merged(new Map(), snapshot.wayIns ?? [], (w) => w.attack),
      testableWayIns: snapshot.testableWayIns ?? [],
      guards: snapshot.guards,
      boxPolicies: byBox(snapshot.boxPolicies ?? []),
      policies: snapshot.policies,
    })
  })
  stream.addEventListener("delta", (event) => {
    heardAt = Date.now()
    const delta: FleetDelta = JSON.parse(event.data)
    skew = delta.now - Date.now()
    const runs = merged(view.runs, delta.runs, (run) => run.runId)
    for (const id of delta.removedRuns) runs.delete(id)
    update({
      runs,
      profiles: merged(view.profiles, delta.profiles, (p) => p.boxName),
      hosts: merged(view.hosts, delta.hosts, (host) => host.host),
      routes: merged(view.routes, delta.routes, routeKey),
      denials: merged(view.denials, delta.denials, (denial) => denial.id),
      ruleHits: delta.ruleHits.length
        ? new Map([
            ...view.ruleHits,
            ...delta.ruleHits.map((r) => [r.rule, r.hits] as const),
          ])
        : view.ruleHits,
      decisions: [...view.decisions, ...delta.decisions].slice(-MAX_DECISIONS),
      revisions: [...view.revisions, ...delta.revisions],
      findings: merged(view.findings, delta.findings ?? [], (f) => f.id),
      sensors: merged(view.sensors, delta.sensors ?? [], (s) => s.node),
      copies: merged(view.copies, delta.copies ?? [], copyKey),
      copyable: delta.copyable ?? view.copyable,
      wayIns: merged(view.wayIns, delta.wayIns ?? [], (w) => w.attack),
      testableWayIns: delta.testableWayIns ?? view.testableWayIns,
      guards: delta.guards ?? view.guards,
      boxPolicies: delta.boxPolicies
        ? byBox(delta.boxPolicies)
        : view.boxPolicies,
      policies: delta.policies ?? view.policies,
    })
    decisionListeners.forEach((listener) => listener(delta.decisions))
  })
  stream.onerror = () => update({ connected: false })
  return stream
}

function connect() {
  let stream = openStream()
  const tick = setInterval(() => {
    if (Date.now() - heardAt < STALE_AFTER_MS) return update({})
    stream.close()
    update({ connected: false })
    stream = openStream()
  }, 1000)
  // Chrome keeps a page that the user left, with its stream, and permits only six connections to the hub.
  const leave = () => stream.close()
  window.addEventListener("pagehide", leave)
  return () => {
    window.removeEventListener("pagehide", leave)
    stream.close()
    clearInterval(tick)
  }
}

let disconnect: (() => void) | undefined

function subscribe(listener: () => void) {
  listeners.add(listener)
  disconnect ??= connect()
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) {
      disconnect?.()
      disconnect = undefined
    }
  }
}

export const useFleet = () => useSyncExternalStore(subscribe, () => view)

export function onDecisions(listener: (decisions: Decision[]) => void) {
  decisionListeners.add(listener)
  return () => void decisionListeners.delete(listener)
}

const NO_ADVICE =
  "This hub cannot replay calls. Use the Go hub, or run `discover -serve` beside this one."

async function send<T = Revision>(
  path: string,
  body: object,
  missing?: string
): Promise<T> {
  const response = await fetch(at(path), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  })
  const answer = await response.json().catch(() => ({}))
  // Behind the Box gateway, a session that ended sends the person to its sign-in page.
  if (response.status === 401 && BASE !== "") window.location.assign("/")
  if (missing && response.status === 404) throw new Error(missing)
  if (!response.ok) throw new Error(answer.error ?? "The hub did not answer.")
  return answer
}

export const blockHosts = (hosts: string[]) => send("/api/block", { hosts })
export const unblockHosts = (hosts: string[]) => send("/api/unblock", { hosts })
export const allowHosts = (hosts: string[]) => send("/api/allow", { hosts })
export const disallowHosts = (hosts: string[]) =>
  send("/api/disallow", { hosts })
export const startAttack = (box: string) =>
  send<{ startedAt: number }>("/api/attack", { box })
export const startCopy = (box: string, rule?: string) =>
  send<CopyRun>("/api/copies", { box, rule })
export const startWayIn = (attack: string) =>
  send<WayInRun>("/api/way-in", { attack })
/** `policy` names another policy than the fleet policy. */
export const draftFromUse = (leaveOut: string[], policy?: string) =>
  send<PolicyDraft>("/api/change/draft", { leaveOut, policy }, NO_ADVICE)
export const replayPolicy = (text: string, policy?: string) =>
  send<PolicyReplay>("/api/change/replay", { text, policy }, NO_ADVICE)
export const publishPolicy = (text: string, note: string) =>
  send("/api/policy", { text, note })
/** Gives a rule to these boxes and namespaces, and takes it from every other one. */
export const publishGuard = (
  rule: { id: string; text: string },
  boxes: BoxRef[],
  namespaces: string[]
) =>
  send<{ guards: Guard[] }>("/api/guards", {
    rule: rule.id,
    text: rule.text,
    boxes,
    namespaces,
  })
