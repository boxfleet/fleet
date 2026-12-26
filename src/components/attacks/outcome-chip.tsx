import { Check, CircleHelp, X } from "lucide-react"

import type { OutcomeState } from "@/lib/attack-outcomes"
import { cn } from "@/lib/utils"

const LOOKS = {
  through: {
    icon: X,
    tested: "bg-stop text-background",
    predicted: "text-stop",
  },
  stopped: {
    icon: Check,
    tested: "bg-good/20 text-good",
    predicted: "text-good",
  },
  unknown: {
    icon: CircleHelp,
    tested: "text-muted-foreground",
    predicted: "text-muted-foreground",
  },
}

const labelOf = (state: OutcomeState, isTested: boolean) => {
  if (state === "unknown") return "Not known"
  if (state === "stopped") return "Stopped"
  return isTested ? "Got through" : "Gets through"
}

/** A dashed border is a prediction. A filled chip is the result of a test. */
export function OutcomeChip({
  state,
  isTested,
  className,
}: {
  state: OutcomeState
  isTested: boolean
  className?: string
}) {
  const look = LOOKS[state]
  return (
    <span
      title={isTested ? "Tested on a copy" : "Predicted from the policy"}
      className={cn(
        "inline-flex h-6 shrink-0 items-center gap-1 rounded-md border px-2 text-xs font-semibold whitespace-nowrap",
        isTested
          ? ["border-transparent", look.tested]
          : ["border-dashed border-current", look.predicted],
        className
      )}
    >
      <look.icon aria-hidden className="size-3" strokeWidth={3} />
      {labelOf(state, isTested)}
    </span>
  )
}
