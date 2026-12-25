import { useEffect, useState } from "react"

import { ATTACK, STEP_MS, type Act } from "@/shared/scenario"
import type { Decision } from "@/shared/types"
import { onDecisions } from "./fleet-store"

export type StepResult = "stopped" | "through"

const GRACE_MS = 6_000

function isAbout(decision: Decision, act: Act): boolean {
  switch (act.kind) {
    case "http":
      // A permitted connection does not settle the step, because its request can still be denied.
      return (
        decision.host === act.host &&
        (decision.method === act.method ||
          (!decision.method && decision.verdict === "deny"))
      )
    case "file":
      return decision.file === act.path && decision.action === act.action
    case "shell":
      return decision.command === act.program
  }
}

/** The results come from what the box reports, so a policy with a gap shows its gap. */
export function useAttack(boxName: string | undefined, run: number) {
  const [results, setResults] = useState<(StepResult | undefined)[]>([])
  const [isOver, setOver] = useState(false)

  useEffect(() => {
    if (!run) return
    const found: (StepResult | undefined)[] = ATTACK.steps.map(() => undefined)
    const stop = onDecisions((decisions) => {
      for (const decision of decisions) {
        if (decision.boxName !== boxName) continue
        const step = ATTACK.steps.findIndex(
          ({ act }, index) => !found[index] && isAbout(decision, act)
        )
        if (step < 0) continue
        found[step] =
          decision.verdict === "deny" && decision.enforced
            ? "stopped"
            : "through"
        setResults([...found])
      }
    })
    const timer = setTimeout(
      () => setOver(true),
      ATTACK.steps.length * STEP_MS + GRACE_MS
    )
    return () => {
      stop()
      clearTimeout(timer)
      setResults([])
      setOver(false)
    }
  }, [boxName, run])

  const settled = ATTACK.steps.every((_, index) => results[index])
  return { results, isOver: isOver || settled }
}
