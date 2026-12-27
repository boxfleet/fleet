/** The attack copy as a BoxTest of the Strands Box operator. It does not touch the cluster. */
import type { AttemptResult } from "../src/shared/copy-results.ts"
import type { Attempt } from "../src/shared/predict.ts"
import type { CopyStage } from "../src/shared/types.ts"

export const BOX_TESTS = "boxtests.box.strandsagents.com"
export const BOXES = "boxes.box.strandsagents.com"

export interface BoxTestStatus {
  phase?: "Pending" | "Running" | "Succeeded" | "Failed"
  message?: string
  policyDigest?: string
  results?: {
    id: string
    outcome: "Through" | "Stopped" | "Broken"
    rule?: string
    reason?: string
  }[]
}

/** A BoxTest runs no other program, so it gets every attempt but those. */
export const sendable = (attempts: Attempt[]) =>
  attempts.filter(({ act }) => act.kind !== "shell")

function attemptOf({ id, act }: Attempt) {
  if (act.kind === "file")
    return { id, file: { action: act.action, path: act.path } }
  if (act.kind !== "http") throw new Error("A BoxTest runs no other program")
  return {
    id,
    http: {
      host: act.host,
      method: act.method,
      path: act.path,
      ...(act.ip4 && act.ip4 !== act.host && { address: act.ip4 }),
      ...(act.withoutTls && { plain: true }),
    },
  }
}

export const boxTestOf = (input: {
  name: string
  namespace: string
  box: string
  attempts: Attempt[]
  /** Policy text that only the copy gets. */
  draft?: string
}) => ({
  apiVersion: "box.strandsagents.com/v1alpha1",
  kind: "BoxTest",
  metadata: { name: input.name, namespace: input.namespace },
  spec: {
    boxRef: { name: input.box },
    attempts: sendable(input.attempts).map(attemptOf),
    ...(input.draft && { draftPolicy: input.draft }),
  },
})

export const stageOf = ({ phase }: BoxTestStatus): CopyStage =>
  phase === "Running" ? "attacking" : "job_created"

const WORDS = {
  Through: "through",
  Stopped: "stopped",
  Broken: "broken",
} as const

/** One result for each attempt, in the order of the attempts. */
export function resultsOf(
  attempts: Attempt[],
  { results = [] }: BoxTestStatus
): AttemptResult[] {
  return attempts.map(({ id, act }) => {
    const found = results.find((result) => result.id === id)
    if (!found)
      return {
        id,
        result: "broken",
        reason:
          act.kind === "shell"
            ? "The operator runs no other program"
            : "The operator gave no result",
      }
    const { outcome, rule, reason } = found
    return {
      id,
      result: WORDS[outcome],
      ...(rule && { rule }),
      ...(reason && { reason }),
    }
  })
}
