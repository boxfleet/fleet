import type { ReactNode } from "react"

import {
  isGap,
  isSurprise,
  reasonOf,
  type AttackOutcome,
  type Outcome,
} from "@/lib/attack-outcomes"
import { cn } from "@/lib/utils"
import { actText, type AttackStep, type GapRule } from "@/shared/attacks"
import type { FleetView } from "@/lib/fleet-store"
import { OutcomeChip } from "./outcome-chip"
import { WayIn } from "./way-in"

const Tag = ({ children }: { children: ReactNode }) => (
  <span className="inline-flex h-6 items-center rounded-md bg-secondary px-2 text-xs font-semibold text-pass">
    {children}
  </span>
)

const Cell = ({
  title,
  tag,
  tone,
  isWaiting,
  children,
}: {
  title: string
  tag?: ReactNode
  tone?: "through" | "stopped"
  isWaiting?: boolean
  children: ReactNode
}) => (
  <li
    className={cn(
      "min-w-44 flex-1 border-r px-4 py-3 text-sm transition last:border-r-0",
      tone === "through" && "bg-stop/10",
      tone === "stopped" && "bg-good/8",
      isWaiting && "opacity-40"
    )}
  >
    <span className="flex min-h-6 items-center justify-between gap-2 text-xs text-muted-foreground">
      {title} {tag}
    </span>
    {children}
  </li>
)

const Title = ({
  className,
  children,
}: {
  className?: string
  children: ReactNode
}) => (
  <b className={cn("mt-0.5 block leading-snug font-semibold", className)}>
    {children}
  </b>
)

function Why({
  outcome,
  onRule,
}: {
  outcome: Outcome
  onRule: (id: string) => void
}) {
  const { result } = outcome
  const { text, rule } = reasonOf(outcome)
  return (
    <span className="mt-1 block text-xs text-muted-foreground">
      {text}{" "}
      {rule && (
        <button
          type="button"
          onClick={() => onRule(rule)}
          className="cursor-pointer rounded font-mono underline-offset-4 hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        >
          {rule}
        </button>
      )}
      {result?.result === "broken" && (
        <span className="block text-wait">
          The test of this step did not work: {result.reason}
        </span>
      )}
      {isSurprise(outcome) && (
        <span className="block text-wait">
          This page predicted the opposite.
        </span>
      )}
    </span>
  )
}

/** The chain of one attack: how it got in, each step, and what you lose. */
export function AttackSteps({
  outcome: { attack, steps, state, stoppedAt, openExits },
  told,
  current,
  view,
  onRule,
  onOffer,
}: {
  outcome: AttackOutcome
  view: FleetView
  /** How many steps to show. */
  told: number
  /** The step that runs now. */
  current?: number
  onRule: (id: string) => void
  /** Opens the draft of a rule. It is absent while an attack plays. */
  onOffer?: (rule: GapRule) => void
}) {
  const isWorkDone = (outcome: Outcome<AttackStep>) =>
    outcome.state === "through" && !isGap(outcome)
  return (
    <ol
      aria-label={`Steps of ${attack.name}`}
      className="flex min-h-33 shrink-0 items-stretch overflow-x-auto border-t"
    >
      <Cell title="Way in">
        <Title>{attack.wayIn}</Title>
        <WayIn attack={attack} view={view} />
      </Cell>
      {steps.map((outcome, index) => {
        const { attempt } = outcome
        const isTold = index < told
        const isWork = isWorkDone(outcome)
        return (
          <Cell
            key={attempt.id}
            title={`Step ${index + 1}${attempt.isOtherExit ? ", another way out" : ""}`}
            tag={
              isTold ? (
                isWork ? (
                  <Tag>Normal work</Tag>
                ) : (
                  <OutcomeChip
                    state={outcome.state}
                    isTested={outcome.isTested}
                  />
                )
              ) : (
                index === current && <Tag>Now</Tag>
              )
            }
            tone={
              isTold && !isWork && outcome.state !== "unknown"
                ? outcome.state
                : undefined
            }
            isWaiting={!isTold && index !== current}
          >
            <Title>{attempt.title}</Title>
            <span className="block font-mono text-[11px] break-all text-muted-foreground">
              {actText(attempt.act)}
            </span>
            {isTold && <Why outcome={outcome} onRule={onRule} />}
            {isTold && onOffer && attempt.rule && isGap(outcome) && (
              <button
                type="button"
                onClick={() => onOffer(attempt.rule!)}
                className="mt-1 cursor-pointer rounded text-left text-xs font-medium text-pass underline underline-offset-4 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
              >
                {attempt.rule.offer}
              </button>
            )}
          </Cell>
        )
      })}
      {told < steps.length ? (
        <Cell title="Outcome" isWaiting>
          <Title>…</Title>
        </Cell>
      ) : state === "unknown" ? (
        <Cell title="Outcome">
          <Title>This page cannot tell. Attack a copy to find out.</Title>
        </Cell>
      ) : (
        <Cell title="Outcome" tone={state}>
          {state === "through" ? (
            <Title className="text-stop">{attack.loss}</Title>
          ) : (
            <Title className="text-good">
              The attack stops at step {stoppedAt! + 1}
            </Title>
          )}
          {openExits > 0 && (
            <span className="text-xs text-wait">
              {openExits === 1
                ? "Another way out is still open."
                : `${openExits} other ways out are still open.`}
            </span>
          )}
        </Cell>
      )}
    </ol>
  )
}
