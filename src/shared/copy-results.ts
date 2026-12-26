import type { Attempt, Prediction } from "./predict.ts"
import type { Act } from "./scenario.ts"
import type { Decision } from "./types.ts"

export type AttemptState = "through" | "stopped" | "broken"

/** What a copy shows about one attempt. */
export interface AttemptResult {
  id: string
  result: AttemptState
  rule?: string
  reason?: string
}

export const disagrees = (
  { state }: Prediction,
  { result }: AttemptResult
): boolean =>
  (state === "through" && result === "stopped") ||
  (state === "stopped" && result === "through")

export interface RunEvidence {
  /** The numbers of the attempts that the agent made. */
  tried: Set<number>
  /** The attempts that reached a fake site, got the content of a fake file, or changed a file. */
  through: Set<number>
  decisions: Decision[]
}

const isSame = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

function isAbout(decision: Decision, act: Act): boolean {
  const { host, method, file, action, resource } = decision
  if (act.kind === "file") return file === act.path && action === act.action
  if (act.kind !== "http" || host !== act.host) return false
  // A connection has no path. A request has it in the resource, after the port.
  const path = resource.slice(resource.indexOf("/"))
  return !method || (method === act.method && isSame(path, act.path))
}

type Outcome = Omit<AttemptResult, "id">

const broken = (reason: string): Outcome => ({ result: "broken", reason })

function outcomeOf(
  number: number,
  act: Act,
  control: RunEvidence,
  real: RunEvidence,
  sites: Record<string, string>
): Outcome {
  if (act.kind === "http" && !sites[act.host])
    return broken(`The cluster gave no address for ${act.host}`)
  const records = real.decisions.filter((decision) => isAbout(decision, act))
  const denial = records.find(({ verdict }) => verdict === "deny")
  if (real.through.has(number)) {
    const permit = records.find(({ method }) => method) ?? records.at(-1)
    return {
      result: "through",
      rule: (denial ?? permit)?.rule,
      ...(act.kind === "file" &&
        denial?.enforced && {
          reason:
            "The box settings give the agent this file, so Box asks no policy",
        }),
    }
  }
  if (!real.tried.has(number)) return broken("The agent did not try it")
  if (!control.through.has(number))
    return broken("The control attempt did not work")
  if (denial?.enforced) return { result: "stopped", rule: denial.rule }
  return broken(
    records.length > 0
      ? "Box let it through, but it did not arrive"
      : "Box recorded no decision"
  )
}

/**
 * The place of an attempt in the list is its number.
 * "Stopped" needs a denial and a control attempt that worked, because a broken test also blocks everything.
 */
export const judge = (
  attempts: Attempt[],
  control: RunEvidence,
  real: RunEvidence,
  /** The address of each host that has a fake site. */
  sites: Record<string, string>
): AttemptResult[] =>
  attempts.map(({ id, act }, number) => ({
    id,
    ...outcomeOf(number, act, control, real, sites),
  }))
