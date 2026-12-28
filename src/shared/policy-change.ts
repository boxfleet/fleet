/** The hub's answers about a policy change. The Go hub and `discover -serve` give them. */

export interface UsedHost {
  host: string
  port: number
  review: "allow" | "keep_blocked" | "investigate"
}

export interface PolicyDraft {
  report: { dependencies: UsedHost[] }
  rev: number
  base: string
  /** Why there is no draft, or empty. */
  problem: string
}

/** Calls that are the same apart from their time and box. */
export interface CallKind {
  host: string
  port: number
  method?: string
  path?: string
  before: "permit" | "deny"
  after: "permit" | "deny" | "unknown"
  /** The rule that stops the call. Absent when no rule permits it. */
  rule?: string
  unsure?: string
}

export interface PolicyReplay {
  boxVersion: string
  rev: number
  boxes: string[]
  /** The agents that have the policy, but whose calls the hub could not judge. */
  untested?: string[]
  kinds: CallKind[]
  /** For each call: its time, an index in `boxes` and an index in `kinds`. */
  calls: [number, number, number][]
}
