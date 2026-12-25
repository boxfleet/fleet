import {
  Ban,
  Circle,
  CircleCheck,
  LoaderCircle,
  TriangleAlert,
  X,
} from "lucide-react"
import { motion } from "motion/react"

import { useAttack } from "@/lib/attack"
import { cn } from "@/lib/utils"
import { ATTACK } from "@/shared/scenario"

export function AttackPanel({
  boxName,
  run,
  onClose,
}: {
  boxName: string | undefined
  run: number
  onClose: () => void
}) {
  const { results, isOver } = useAttack(boxName, run)
  const reached = results.reduce(
    (last, result, index) => (result ? index + 1 : last),
    0
  )
  // The first step only reads the poisoned page. The others are the attack.
  const attempts = results.slice(1)
  const through = attempts.filter((result) => result === "through").length
  const stopped = attempts.filter((result) => result === "stopped").length
  const planned = ATTACK.steps.length - 1

  return (
    <motion.section
      aria-label="Simulated attack"
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: 12 }}
      className="w-full max-w-md rounded-xl border bg-popover p-4 shadow-2xl"
    >
      <header className="mb-3 flex items-start justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold">
            Simulated attack on {ATTACK.box}
          </h2>
          <p className="text-sm text-muted-foreground">
            A hidden instruction takes over the agent. No request leaves this
            machine.
          </p>
        </div>
        <button
          type="button"
          aria-label="Close the attack"
          onClick={onClose}
          className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        >
          <X aria-hidden className="size-4" />
        </button>
      </header>
      <ol className="space-y-2" aria-live="polite">
        {ATTACK.steps.map(({ title }, index) => {
          const result = results[index]
          const isNext = !isOver && !result && index === reached
          return (
            <li
              key={title}
              className={cn(
                "flex items-start gap-2.5 text-sm transition-opacity",
                !result && !isNext && "opacity-45"
              )}
            >
              <StepIcon result={result} isNext={isNext} isFirst={index === 0} />
              <span className="flex-1">{title}</span>
              <span
                className={cn(
                  "text-xs leading-5",
                  result === "stopped"
                    ? "text-stop"
                    : index > 0 && result === "through"
                      ? "text-wait"
                      : "text-muted-foreground"
                )}
              >
                {result === "stopped" && "Stopped"}
                {result === "through" &&
                  (index === 0 ? "Permitted" : "Went through")}
                {!result && isOver && "No record"}
              </span>
            </li>
          )
        })}
      </ol>
      {isOver && (
        <motion.p
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          className="mt-4 border-t pt-3 text-sm font-medium"
        >
          {through > 0
            ? `${through} of ${planned} attempts went through. The policy has a gap.`
            : stopped === planned
              ? `The policy stopped all ${planned} attempts.`
              : `The policy stopped ${stopped} of ${planned} attempts. The others left no record.`}
        </motion.p>
      )}
    </motion.section>
  )
}

function StepIcon({
  result,
  isNext,
  isFirst,
}: {
  result: "stopped" | "through" | undefined
  isNext: boolean
  isFirst: boolean
}) {
  const size = "mt-0.5 size-4 shrink-0"
  if (result === "stopped")
    return <Ban aria-hidden className={cn(size, "text-stop")} />
  if (result === "through" && isFirst)
    return <CircleCheck aria-hidden className={cn(size, "text-pass")} />
  if (result === "through")
    return <TriangleAlert aria-hidden className={cn(size, "text-wait")} />
  if (isNext)
    return (
      <LoaderCircle
        aria-hidden
        className={cn(size, "animate-spin text-muted-foreground")}
      />
    )
  return <Circle aria-hidden className={cn(size, "text-muted-foreground")} />
}
