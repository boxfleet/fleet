import { Copy } from "lucide-react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import type { BlockedBox, BlockEffect, BlockState } from "@/lib/evidence"
import { ageOf } from "@/lib/fleet-model"
import { cn } from "@/lib/utils"
import { bytesText } from "@/shared/observed"

const STATES: Record<BlockState, { label: string; tone: string }> = {
  open: { label: "Still open", tone: "bg-wait/15 text-wait" },
  log_only: { label: "Log only", tone: "bg-wait/15 text-wait" },
  older: { label: "Older policy", tone: "bg-muted text-muted-foreground" },
  unchecked: { label: "Not checked", tone: "bg-muted text-muted-foreground" },
  quiet: { label: "No traffic seen", tone: "bg-muted text-muted-foreground" },
  silent: { label: "Not known", tone: "bg-muted text-muted-foreground" },
  loaded: { label: "Block in effect", tone: "bg-good/15 text-good" },
}

function detailOf({ box, state, bytesSent }: BlockedBox): string {
  switch (state) {
    case "open":
      return `${bytesText(bytesSent)} sent since the block`
    case "log_only":
      return "Loaded the block, but lets denied calls through"
    case "older":
      return "Has not loaded the block"
    case "unchecked":
      return box.run.network
        ? "Older policy, and the sensor on its node does not work"
        : "Older policy, and no sensor has matched this box"
    case "quiet":
      return "Older policy"
    case "silent":
      return "No record for 90 seconds"
    case "loaded":
      return "Loaded the block"
  }
}

const RELOADS: BlockState[] = ["open", "older", "unchecked", "quiet"]

function adviceOf({ boxes }: BlockEffect): string {
  const open = boxes.filter(({ state }) => state === "open").length
  const older = boxes.filter(({ state }) => RELOADS.includes(state)).length
  if (open > 0)
    return `${open} ${open === 1 ? "box still sends" : "boxes still send"} data. A box loads a policy only when it starts, so restart ${open === 1 ? "it" : "them"}.`
  if (older > 0)
    return `${older} ${older === 1 ? "box has" : "boxes have"} an older policy. Restart ${older === 1 ? "it" : "them"} to load the block.`
  return "No box that reports has an older policy."
}

async function copyPod(pod: string) {
  try {
    await navigator.clipboard.writeText(pod)
    toast(`Copied ${pod}`)
  } catch {
    toast.error(`This browser did not copy the name: ${pod}`)
  }
}

export function BlockReach({
  effect,
  now,
  onBox,
}: {
  effect: BlockEffect
  now: number
  onBox: (runId: string) => void
}) {
  const { since, boxes } = effect
  return (
    <section>
      <h3 className="text-sm font-medium">
        Blocked in r{since.rev}, {ageOf(since.createdAt, now)}
      </h3>
      <p className="mt-1 mb-3 text-sm text-muted-foreground">
        {adviceOf(effect)}
      </p>
      <ul className="divide-y rounded-lg border">
        {boxes.map((reached) => {
          const { box, state, connections } = reached
          const { label, tone } = STATES[state]
          const pod = box.run.network?.pod
          return (
            <li
              key={box.run.runId}
              className="flex items-center gap-3 px-3 py-2 text-sm"
            >
              <span className="min-w-0 flex-1">
                <button
                  type="button"
                  onClick={() => onBox(box.run.runId)}
                  className="block max-w-full truncate rounded font-medium underline-offset-4 hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                >
                  {box.name}
                </button>
                <span className="block text-xs text-muted-foreground">
                  {detailOf(reached)}
                </span>
              </span>
              <span
                className={cn(
                  "rounded-md px-2 py-0.5 text-xs whitespace-nowrap tabular-nums",
                  tone
                )}
              >
                {label}
                {state === "open" && ` ${connections}×`}
              </span>
              {pod && RELOADS.includes(state) && (
                <Button
                  size="sm"
                  variant="secondary"
                  title={pod}
                  aria-label={`Copy the pod name of ${box.name}`}
                  onClick={() => copyPod(pod)}
                >
                  <Copy aria-hidden /> Pod
                </Button>
              )}
            </li>
          )
        })}
      </ul>
    </section>
  )
}
