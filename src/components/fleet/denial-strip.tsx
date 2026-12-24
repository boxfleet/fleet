import { useState } from "react"

import { ageOf, destinationIdOf, nameOf, summaryOf } from "@/lib/fleet-model"
import type { FleetView } from "@/lib/fleet-store"
import type { Decision } from "@/shared/types"
import { DecisionLogo, serviceById, VerdictMark } from "./marks"

/** The strip holds still under the pointer, so that a click opens the denial that you aimed at. */
export function DenialStrip({
  view,
  onDecision,
}: {
  view: FleetView
  onDecision: (decision: Decision) => void
}) {
  const [held, setHeld] = useState<Decision[]>()
  const latest = view.decisions
    .filter((decision) => decision.verdict === "deny")
    .slice(-8)
    .reverse()
  const denials = held ?? latest
  return (
    <section
      aria-label="Latest denials"
      className="sticky bottom-0 border-t bg-background"
    >
      {denials.length === 0 ? (
        <p className="px-6 py-5 text-sm text-muted-foreground">
          No denials yet. Denied actions appear here.
        </p>
      ) : (
        <ul
          className="flex [scrollbar-width:none] overflow-x-auto"
          onPointerEnter={() => setHeld(latest)}
          onPointerLeave={() => setHeld(undefined)}
        >
          {denials.map((decision) => (
            <li key={decision.id} className="shrink-0 border-r">
              <button
                type="button"
                onClick={() => onDecision(decision)}
                className="flex h-full w-64 items-center gap-3 px-4 py-3 text-left hover:bg-accent focus-visible:bg-accent focus-visible:outline-none"
              >
                <DecisionLogo
                  decision={decision}
                  service={serviceById(destinationIdOf(decision)!)}
                />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm">
                    {summaryOf(decision)}
                  </span>
                  <span className="flex gap-2 text-xs text-muted-foreground">
                    <VerdictMark decision={decision} />
                    <span className="truncate">
                      {nameOf(view, decision.boxName)}
                    </span>
                    <span className="ml-auto whitespace-nowrap tabular-nums">
                      {ageOf(decision.at, view.now)}
                    </span>
                  </span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
