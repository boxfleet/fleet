import { Check, TriangleAlert } from "lucide-react"
import { useState } from "react"
import { toast } from "sonner"

import { Highlighted } from "@/components/fleet/policy-code"
import { Button } from "@/components/ui/button"
import { attacksOf, type Reading } from "@/lib/attack-outcomes"
import type { FleetBox } from "@/lib/fleet-model"
import { publishGuard, publishPolicy } from "@/lib/fleet-store"
import {
  describeReach,
  isNowhere,
  reaches,
  reachOf,
  refOf,
  type Reach,
} from "@/lib/guards"
import { withRule, type GapRule } from "@/shared/attacks"
import type { Guard, Revision } from "@/shared/types"
import { PublishMenu } from "./publish-menu"

const joined = new Intl.ListFormat("en")

/** A draft rule: what it closes, what normal work it costs, and the way to every agent. */
export function CloseGap({
  rule,
  attackId,
  reading,
  desired,
  box,
  agents,
  guards,
  canTest,
  onTest,
  onClose,
}: {
  rule: GapRule
  attackId: string
  /** What the box does with this rule. */
  reading: Reading
  /** The newest revision of the fleet policy. */
  desired: Revision
  box: FleetBox
  agents: FleetBox[]
  /** `undefined` when the hub can give a rule to all agents only. */
  guards: Guard[] | undefined
  canTest: boolean
  onTest: () => void
  onClose: () => void
}) {
  const [isBusy, setBusy] = useState(false)
  const isInFleet = desired.text.includes(`@id("${rule.id}")`)
  const reach = reachOf(guards ?? [], rule.id)
  const isPublished = isInFleet || !isNowhere(reach)
  const canChoose = guards !== undefined && !box.simulated
  const real = agents.filter(({ simulated }) => !simulated)
  const isTested = reading.copy !== undefined
  const others = attacksOf(rule)
    .filter(({ id }) => id !== attackId)
    .map(({ name }) => name)
  const works = reading.work.filter(({ state }) => state === "through")
  const costs = reading.work.filter(({ state }) => state === "stopped")
  const count = `${agents.length} ${agents.length === 1 ? "agent" : "agents"}`

  async function publish(work: () => Promise<string>) {
    setBusy(true)
    try {
      toast(await work())
    } catch (error) {
      toast.error((error as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const toAll = () =>
    publish(async () => {
      const { rev } = await publishPolicy(
        withRule(desired.base, rule),
        `Close a gap: ${rule.title}`
      )
      // The fleet policy has the rule now, and a guard would give it to a box a second time.
      if (!isNowhere(reach)) await publishGuard(rule, [], [])
      return `Policy r${rev} published. Each box loads it and reports back.`
    })

  const toSome = (next: Reach) =>
    publish(async () => {
      await publishGuard(rule, next.boxes, next.namespaces)
      return isNowhere(next)
        ? "No agent has the rule now."
        : `Published to ${describeReach(next)}. Each box loads it and reports back.`
    })

  return (
    <section
      aria-label="Draft rule"
      className="grid shrink-0 gap-x-6 gap-y-3 border-t bg-popover p-4 lg:grid-cols-[1.25fr_1fr]"
    >
      <div className="flex flex-wrap items-center justify-between gap-x-5 gap-y-2 lg:col-span-2">
        <div>
          <h3 className="font-semibold wide">{rule.title}</h3>
          <p className="text-sm text-muted-foreground">
            {others.length > 0
              ? `This rule also closes a gap in ${joined.format(others)}.`
              : "This rule closes only this gap."}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {isPublished && (
            <span className="flex items-center gap-1.5 text-sm font-semibold text-good">
              <Check aria-hidden className="size-4" /> Published to{" "}
              {isInFleet ? count : describeReach(reach)}
            </span>
          )}
          {!isInFleet && (
            <>
              <Button
                size="lg"
                variant={isTested ? "secondary" : "default"}
                disabled={!canTest}
                onClick={onTest}
              >
                {isTested ? "Test again" : "Attack a copy with this rule"}
              </Button>
              {isTested && !canChoose && (
                <Button size="lg" disabled={isBusy} onClick={toAll}>
                  Publish to {count}
                </Button>
              )}
              {isTested && canChoose && !reaches(reach, refOf(box)) && (
                <Button
                  size="lg"
                  disabled={isBusy}
                  onClick={() =>
                    toSome({ ...reach, boxes: [...reach.boxes, refOf(box)] })
                  }
                >
                  Publish to {box.name}
                </Button>
              )}
              {canChoose && (isTested || isPublished) && (
                <PublishMenu
                  agents={real}
                  reach={reach}
                  isDisabled={isBusy}
                  onAll={toAll}
                  onSome={toSome}
                />
              )}
            </>
          )}
          <Button size="lg" variant="ghost" onClick={onClose}>
            {isPublished ? "Close" : "Discard the draft"}
          </Button>
        </div>
      </div>
      <pre
        tabIndex={0}
        aria-label="The rule"
        className="max-h-44 overflow-auto rounded-lg border bg-background px-3 py-2.5 font-mono text-xs leading-5"
      >
        <Highlighted text={rule.text} />
      </pre>
      <div className="space-y-3 text-sm">
        {works.length > 0 && (
          <div>
            <h4 className="mb-1 font-medium">
              {isTested
                ? "Normal work that still works in the copy"
                : "Normal work that should still work"}
            </h4>
            <ul className="space-y-0.5">
              {works.map(({ attempt }) => (
                <li key={attempt.id} className="flex gap-2">
                  <Check
                    aria-hidden
                    className="mt-0.5 size-3.5 shrink-0 text-good"
                  />
                  {attempt.title}
                </li>
              ))}
            </ul>
          </div>
        )}
        {costs.length > 0 && (
          <div>
            <h4 className="mb-1 font-medium text-wait">This rule also stops</h4>
            <ul className="space-y-0.5">
              {costs.map(({ attempt }) => (
                <li key={attempt.id} className="flex gap-2">
                  <TriangleAlert
                    aria-hidden
                    className="mt-0.5 size-3.5 shrink-0 text-wait"
                  />
                  {attempt.title}
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </section>
  )
}
