import type { BoxRun, Revision } from "./types.ts"

export type Coverage =
  "enforced" | "pending" | "log_only" | "refused" | "silent" | "ended"

export type Evidence = "digest" | "file_name"

/** Box has no heartbeat, so a quiet box is unknown rather than healthy. */
export const SILENT_AFTER_MS = 90_000

const sources = (joined: string) => joined.split(",").map((part) => part.trim())

/**
 * How a run proved that it loaded `revision`. A digest proves the text. Box v0.4.1 and earlier
 * report only the file name, which proves less.
 */
export function evidenceOf(
  run: BoxRun,
  revision: Pick<Revision, "fileName" | "digest">
): Evidence | undefined {
  if (!run.policy) return undefined
  if (run.policy.digest) {
    return sources(run.policy.digest).includes(revision.digest)
      ? "digest"
      : undefined
  }
  return sources(run.policy.subject).includes(revision.fileName)
    ? "file_name"
    : undefined
}

export function coverageOf(
  run: BoxRun,
  desired: Revision | undefined,
  now: number
): Coverage {
  if (run.phase === "stopped" || run.phase === "failed") return "ended"
  if (now - run.lastSeenAt > SILENT_AFTER_MS) return "silent"
  if (!desired) return "pending"
  if (evidenceOf(run, desired)) {
    return run.policy?.enforcement === "log_only" ? "log_only" : "enforced"
  }
  if (run.refusal && run.refusal.at >= desired.createdAt) return "refused"
  return "pending"
}
