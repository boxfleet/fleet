import type { Verdict } from "./types.ts"

/** The hub's answers about a policy change. The Go hub and `discover -serve` give them. */

export interface Counts {
  permitted: number
  denied: number
}

export interface Dependency {
  host: string
  port: number
  review: "allow" | "keep_blocked" | "investigate"
  reason: string
  methods: (Counts & { method: string; paths: number })[]
  connections: Counts
  boxes: string[]
}

export interface RecordedUse {
  firstAt: number
  lastAt: number
  boxes: string[]
  decisions: number
  dependencies: Dependency[]
  outside: { action: string; count: number }[]
  traffic: {
    kind: string
    address: string
    port: number
    binary: string
    count: number
  }[]
}

export interface PolicyDraft {
  report: RecordedUse
  rev: number
  base: string
  /** Why there is no draft, or empty. */
  problem: string
}

export interface Answer {
  verdict: Verdict
  rules: string[]
}

export interface ChangedCase {
  caseId: string
  input: { host: string; port: number; method?: string; path?: string }
  count: number
  boxes: string[]
  change: "newly_denied" | "newly_permitted" | "unknown"
  candidate?: Answer
  unknownBecause?: string
}

export interface Impact {
  boxVersion: string
  rev: number
  totals: {
    decisions: number
    evaluated: number
    newlyDenied: number
    newlyPermitted: number
    stillPermitted: number
    stillDenied: number
    unknown: number
  }
  cases: ChangedCase[]
  omitted: number
}

export const requestsOf = ({ methods, connections }: Dependency): Counts =>
  methods.length === 0
    ? connections
    : {
        permitted: methods.reduce((sum, { permitted }) => sum + permitted, 0),
        denied: methods.reduce((sum, { denied }) => sum + denied, 0),
      }

export function periodText({ firstAt, lastAt }: RecordedUse): string {
  const seconds = Math.max(1, Math.round((lastAt - firstAt) / 1000))
  const [amount, unit] =
    seconds < 120
      ? [seconds, "second"]
      : seconds < 7200
        ? [Math.round(seconds / 60), "minute"]
        : [Math.round(seconds / 3600), "hour"]
  return `${amount} ${unit}${amount === 1 ? "" : "s"}`
}
