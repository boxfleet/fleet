import type { Rule } from "./dogwood.ts"
import { compare, type Reach } from "./policy-reading.ts"
import type { CallKind, PolicyReplay } from "./policy-change.ts"
import { serviceOf } from "./services.ts"
import type { Decision } from "./types.ts"

/** What the new policy does with a call, next to what happened to it. */
export type Outcome = "works" | "breaks" | "opens" | "blocked" | "unsure"

export interface ReplayCall {
  at: number
  /** When the replay plays it, from 0 to 1. */
  moment: number
  boxName: string
  app: string
  kind: CallKind
  outcome: Outcome
}

export function outcomeOf({ before, after }: CallKind): Outcome {
  if (after === "unknown") return "unsure"
  if (before === "deny") return after === "permit" ? "opens" : "blocked"
  return after === "deny" ? "breaks" : "works"
}

/** A pause longer than this many average gaps plays shorter, so that a quiet hour is not a still picture. */
const LONGEST_GAP = 4

export function callsOf({ calls, boxes, kinds }: PolicyReplay): ReplayCall[] {
  const span = calls.length > 1 ? calls.at(-1)![0] - calls[0][0] : 0
  const longest = Math.max(1, (LONGEST_GAP * span) / calls.length)
  let elapsed = 0
  const played = calls.map(([at, box, kind], index) => {
    if (index > 0) elapsed += Math.min(longest, at - calls[index - 1][0])
    return {
      at,
      moment: elapsed,
      boxName: boxes[box],
      app: serviceOf(kinds[kind].host).id,
      kind: kinds[kind],
      outcome: outcomeOf(kinds[kind]),
    }
  })
  return played.map((call) => ({
    ...call,
    moment: elapsed && call.moment / elapsed,
  }))
}

export type Tally = Record<Outcome, number>

export function tallyOf(calls: ReplayCall[]): Tally {
  const tally = { works: 0, breaks: 0, opens: 0, blocked: 0, unsure: 0 }
  for (const { outcome } of calls) tally[outcome]++
  return tally
}

export interface Change {
  boxName: string
  app: string
  calls: number
  /** The kinds of request, such as "POST". Empty when Box saw only connections. */
  methods: string[]
  rules: string[]
}

export function changesOf(calls: ReplayCall[], wanted: Outcome): Change[] {
  const changes = new Map<string, Change>()
  for (const { boxName, app, kind, outcome } of calls) {
    if (outcome !== wanted) continue
    const key = `${boxName} ${app}`
    const change = changes.get(key) ?? {
      boxName,
      app,
      calls: 0,
      methods: [],
      rules: [],
    }
    change.calls++
    if (kind.method && !change.methods.includes(kind.method))
      change.methods.push(kind.method)
    if (kind.rule && !change.rules.includes(kind.rule))
      change.rules.push(kind.rule)
    changes.set(key, change)
  }
  return [...changes.values()].sort((a, b) => b.calls - a.calls)
}

const isOpen = (reach: Reach) => reach === "allowed" || reach === "connect_only"

/** Hosts that agents can reach today, that the new policy closes, and that no agent called. */
export function unusedDoors(
  before: Rule[],
  after: Rule[],
  calls: ReplayCall[]
): string[] {
  const called = new Set(calls.map(({ kind }) => kind.host))
  return compare(before, after)
    .filter((change) => isOpen(change.before) && !isOpen(change.after))
    .map(({ host }) => host)
    .filter((host) => !called.has(host))
}

/** A call in the form that the map and the 3D view draw. */
export function decisionOf(call: ReplayCall, runId: string): Decision {
  const { host, port, method = "GET", path = "", rule } = call.kind
  const isPermitted = call.outcome === "works" || call.outcome === "opens"
  return {
    id: `replay ${call.boxName} ${call.at} ${host}${path}`,
    runId,
    boxName: call.boxName,
    at: call.at,
    action: "http:request",
    category: "http",
    resource: `${host}:${port}${path}`,
    verdict: isPermitted ? "permit" : "deny",
    cause: "",
    // The map draws a denial that is not enforced in amber, and lets it continue.
    enforced: call.outcome !== "unsure",
    rule: rule ?? "",
    wouldDeny: [],
    host,
    port,
    method,
  }
}

export function spanText(firstAt: number, lastAt: number): string {
  const seconds = Math.max(1, Math.round((lastAt - firstAt) / 1000))
  const [amount, unit] =
    seconds < 100
      ? [seconds, "second"]
      : seconds < 5400
        ? [Math.round(seconds / 60), "minute"]
        : [Math.round(seconds / 3600), "hour"]
  return `${amount} ${unit}${amount === 1 ? "" : "s"}`
}
