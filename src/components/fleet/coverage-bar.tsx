import { cn } from "@/lib/utils"
import { COVERAGE_LABEL, type FleetBox } from "@/lib/fleet-model"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import type { Coverage } from "@/shared/coverage"

const FILL: Record<Coverage, string> = {
  enforced: "bg-good",
  pending: "bg-wait/25 ring-1 ring-wait ring-inset",
  log_only: "bg-wait",
  refused: "bg-stop",
  silent: "bg-muted-foreground/40",
  ended: "bg-muted",
}

/** One segment for each box, so a rollout is visible box by box. */
export function CoverageBar({ boxes }: { boxes: FleetBox[] }) {
  const live = boxes.filter((box) => box.coverage !== "ended")
  const enforced = live.filter((box) => box.coverage === "enforced").length
  return (
    <div className="flex items-center gap-4">
      <p className="text-sm whitespace-nowrap tabular-nums">
        <span className="text-xl font-semibold wide">{enforced}</span>
        <span className="text-muted-foreground">
          {" "}
          of {live.length} boxes enforced
        </span>
      </p>
      <div
        className="hidden h-5 gap-0.5 md:flex"
        role="img"
        aria-label={`${enforced} of ${live.length} boxes enforce the current policy`}
      >
        {live.map((box) => (
          <Tooltip key={box.run.runId}>
            <TooltipTrigger
              render={
                <span
                  className={cn(
                    "h-full w-3 rounded-[3px] transition-colors duration-500",
                    FILL[box.coverage]
                  )}
                />
              }
            />
            <TooltipContent>
              {box.run.boxName}: {COVERAGE_LABEL[box.coverage]}
            </TooltipContent>
          </Tooltip>
        ))}
      </div>
    </div>
  )
}
