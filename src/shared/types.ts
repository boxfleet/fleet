import type { WayInRun } from "./way-in.ts"
import type { AttemptResult } from "./copy-results.ts"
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
  /** The HTTP methods whose latest call went ahead. Absent when the policy stops them all. */
  open?: string[]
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

/** Each stage starts when the cluster reports it, and they come in this order. */
export const COPY_STAGES = [
  "looking_up",
  "job_created",
  "setting_up",
  "sites_running",
  "attacking",
] as const
export type CopyStage = (typeof COPY_STAGES)[number]

/** One attack on a copy of a box. */
export interface CopyRun {
  id: string
  /** The name of the box in its profile. */
  box: string
  /** The ID of a draft rule that only the copy has, so the results say nothing about the box itself. */
  rule?: string
  state: "queued" | "running" | "done" | "failed"
  stage?: CopyStage
  job?: string
  pod?: string
  reason?: string
  /** What the copy loaded. The results say nothing about a box that loaded something else. */
  policy?: Pick<Revision, "fileName" | "digest"> & { enforcement: Enforcement }
  requestedAt: number
  endedAt?: number
  results: AttemptResult[]
}

/** An older Go hub leaves these out. */
interface Tests {
  copies?: CopyRun[]
  /** The boxes that a connected script can copy. A delta has it only when it changed. */
  copyable?: string[]
  /** The latest test of the way in of each attack. */
  wayIns?: WayInRun[]
  /** The attacks whose way in a connected script can test. A delta has it only when it changed. */
  testableWayIns?: string[]
}

export type CopyEvent = Pick<CopyRun, "id" | "box" | "rule">

/** One Box of the Box Operator. Its namespace is the group of the box in its profile. */
export interface BoxRef {
  namespace: string
  name: string
}

/** A rule that only some boxes have. The Box Operator adds it to their policy files. */
export interface Guard {
  /** The name of the BoxPolicy that carries the rule. */
  name: string
  rule: string
  text: string
  boxes?: BoxRef[]
  namespaces?: string[]
}

/** One policy of the Box Operator, of any owner. */
export interface ClusterPolicy {
  name: string
  text: string
  /** A guard reaches agents with no choice of theirs, and can only forbid. */
  guard: boolean
  /** The hub writes this policy. Every other one belongs to another tool or person. */
  fleet: boolean
  /** The agents that loaded the policy, as the Box Operator reports them. */
  agents: BoxRef[]
}

/** The policy that one box must load. Only its text and its digest are its own. */
export interface BoxPolicy extends Revision {
  box: string
}

/** Only a hub that writes its policy to the Box Operator has these. A delta has them only when they changed. */
interface Guarding {
  guards?: Guard[]
  /**
   * The boxes that must load another text than the newest revision: a guard reaches them, or the
   * Box Operator gives them another policy.
   */
  boxPolicies?: BoxPolicy[]
  /** Every policy of the cluster. A hub beside no Box Operator has none. */
  policies?: ClusterPolicy[]
}

/** The latest copy of a box and its latest copy with a draft rule stay apart. A box name has no space. */
export const copyKey = ({ box, rule }: Pick<CopyRun, "box" | "rule">) =>
  rule ? `draft ${box}` : box

export interface FleetSnapshot extends Tests, Guarding {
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

export interface FleetDelta extends Tests, Guarding {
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
