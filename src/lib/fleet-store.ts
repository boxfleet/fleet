import { useSyncExternalStore } from "react"

import type {
  BoxProfile,
  BoxRun,
  Decision,
  FleetDelta,
  FleetSnapshot,
  HostStat,
  Revision,
} from "@/shared/types"

const MAX_DECISIONS = 400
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
  decisions: Decision[]
  revisions: Revision[]
}

let view: FleetView = {
  connected: false,
  loaded: false,
  now: Date.now(),
  runs: new Map(),
  profiles: new Map(),
  hosts: new Map(),
  decisions: [],
  revisions: [],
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
  for (const item of items) next.set(key(item), item)
  return next
}

let heardAt = 0

function openStream() {
  const stream = new EventSource("/api/stream")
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
      decisions: snapshot.decisions,
      revisions: snapshot.revisions,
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
      decisions: [...view.decisions, ...delta.decisions].slice(-MAX_DECISIONS),
      revisions: [...view.revisions, ...delta.revisions],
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
  return () => {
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

async function send(path: string, body: object): Promise<Revision> {
  const response = await fetch(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  })
  const answer = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(answer.error ?? "The hub did not answer.")
  return answer
}

export const blockHosts = (hosts: string[]) => send("/api/block", { hosts })
export const unblockHosts = (hosts: string[]) => send("/api/unblock", { hosts })
export const publishPolicy = (text: string, note: string) =>
  send("/api/policy", { text, note })
