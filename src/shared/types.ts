import type { Trend } from "./trend.ts"

export type Verdict = "permit" | "deny"
export type Enforcement = "enforce" | "log_only"

export interface Decision {
  id: string
  runId: string
  boxName: string
  at: number
  action: string
  category: string
  resource: string
  verdict: Verdict
  cause: string
  /** False when log-only mode let a denial through. */
  enforced: boolean
  rule: string
  reason?: string
  description?: string
  wouldDeny: string[]
  host?: string
  port?: number
  method?: string
  file?: string
  command?: string
  commandArgs?: string[]
}

export interface LoadedPolicy {
  subject: string
  digest?: string
  enforcement: Enforcement
  at: number
}

export type RunPhase = "starting" | "running" | "stopped" | "failed"

export interface BoxRun {
  runId: string
  boxName: string
  phase: RunPhase
  startedAt: number
  lastSeenAt: number
  policy?: LoadedPolicy
  refusal?: { subject: string; reason: string; at: number }
  permits: number
  denies: number
  /** Known when a sensor sees the box. */
  network?: PodPlace
}

/** Where a sensor sees a box. */
export interface PodPlace {
  node: string
  namespace: string
  pod: string
}

export type AgentKind =
  "claude-code" | "codex" | "cursor" | "strands" | "custom"

/** What the operator tells the hub about a box. Box telemetry carries only a generated ID. */
export interface BoxProfile {
  boxName: string
  name: string
  agent: AgentKind
  group: string
  simulated: boolean
}

export interface Revision {
  rev: number
  fileName: string
  digest: string
  base: string
  blockedHosts: string[]
  allowedHosts: string[]
  text: string
  note: string
  createdAt: number
}

export interface HostStat {
  host: string
  permits: number
  denies: number
  lastSeenAt: number
}

/** Calls from one box to one host, or to its own files and shell when `host` is absent. */
export interface Route {
  boxName: string
  host?: string
  permits: Trend
  denies: Trend
}

/** Repeats of one denial: the same box, target and rule. */
export interface Denial {
  id: string
  latest: Decision
  count: number
  firstAt: number
  trend: Trend
  proof?: Proof
}

/** What a sensor saw of the repeats of one denial. */
export interface Proof {
  held: number
  sent: number
  unclear: number
}

export type FindingKind =
  "after_denial" | "direct" | "blocked_host" | "unrecorded"

/** A difference between what a sensor saw and what the policy or Box says. */
export interface Finding {
  id: string
  kind: FindingKind
  firstAt: number
  lastAt: number
  count: number
  bytesSent: number
  network: PodPlace
  boxName?: string
  binary: string
  address: string
  port: number
  host?: string
  /** True when Box reported a tool that runs outside its gateway. */
  declared: boolean
  /** How Box names the program, when Box started it. A policy can stop only such a program. */
  program?: string
}

export interface Sensor {
  node: string
  healthy: boolean
  problems: string[]
  unseen: number
  lastSeenAt: number
}

export interface RuleHits {
  rule: string
  hits: number
}

export interface AttackEvent {
  box: string
}

export interface FleetSnapshot {
  now: number
  runs: BoxRun[]
  profiles: BoxProfile[]
  hosts: HostStat[]
  routes: Route[]
  denials: Denial[]
  ruleHits: RuleHits[]
  decisions: Decision[]
  revisions: Revision[]
  /** The TypeScript hub reads no sensor, so it leaves these out. */
  findings?: Finding[]
  sensors?: Sensor[]
}

export interface FleetDelta {
  now: number
  runs: BoxRun[]
  removedRuns: string[]
  profiles: BoxProfile[]
  hosts: HostStat[]
  routes: Route[]
  denials: Denial[]
  ruleHits: RuleHits[]
  decisions: Decision[]
  revisions: Revision[]
  /** The TypeScript hub reads no sensor, so it leaves these out. */
  findings?: Finding[]
  sensors?: Sensor[]
}
