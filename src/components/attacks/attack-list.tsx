import type { AttackOutcome } from "@/lib/attack-outcomes"
import { ATTACKS, type Attack } from "@/shared/attacks"
import { AttackHint } from "./attack-hint"
import { AttackLogo } from "./attack-logo"
import { OutcomeChip } from "./outcome-chip"

/** How far a run is with one attack. */
export type Progress = "waiting" | "now" | "told"

function AttackButton({
  outcome: { attack, state, isTested, openExits },
  progress,
  isSelected,
  isDisabled,
  onSelect,
}: {
  outcome: AttackOutcome
  progress: Progress
  isSelected: boolean
  isDisabled: boolean
  onSelect: () => void
}) {
  const isTold = progress === "told"
  return (
    <button
      type="button"
      aria-current={isSelected}
      disabled={isDisabled}
      onClick={onSelect}
      className="flex w-full items-center gap-3 rounded-lg border border-transparent px-2 py-1.5 text-left transition focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none enabled:cursor-pointer enabled:hover:bg-card disabled:pointer-events-none aria-[current=true]:border-input aria-[current=true]:bg-secondary"
    >
      <AttackLogo attack={attack} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-semibold">
          {attack.name}
        </span>
        <span className="block truncate text-xs text-muted-foreground">
          {attack.kind}
          {attack.when && ` · ${attack.when}`}
          {isTold && openExits > 0 && (
            <span className="text-wait">
              {" · "}
              {openExits} {openExits === 1 ? "way" : "ways"} out open
            </span>
          )}
        </span>
      </span>
      {isTold ? (
        <OutcomeChip state={state} isTested={isTested} />
      ) : progress === "now" ? (
        <span className="text-xs font-semibold text-pass">Attacking…</span>
      ) : (
        <span className="text-xs text-muted-foreground">Waiting</span>
      )}
    </button>
  )
}

const GROUPS = [
  { state: "through", title: "Get through" },
  { state: "unknown", title: "Not known" },
  { state: "stopped", title: "Stopped" },
] as const

export function AttackList({
  outcomes,
  selected,
  progressOf,
  isRunning,
  onSelect,
}: {
  outcomes: AttackOutcome[]
  selected: Attack
  progressOf: (attack: Attack) => Progress
  /** The order stays the same while a run tells its results. */
  isRunning: boolean
  onSelect: (attack: Attack) => void
}) {
  const groups = isRunning
    ? [{ title: `${ATTACKS.length} attacks`, items: outcomes }]
    : GROUPS.map(({ state, title }) => ({
        title,
        items: outcomes.filter((outcome) => outcome.state === state),
      }))
  return groups.map(
    ({ title, items }) =>
      items.length > 0 && (
        <section key={title} className="mt-3">
          <h3 className="mb-1 px-2 text-xs font-semibold text-muted-foreground">
            {title}
          </h3>
          <ul className="space-y-1">
            {items.map((outcome) => (
              <AttackHint
                key={outcome.attack.id}
                attack={outcome.attack}
                render={<li />}
              >
                <AttackButton
                  outcome={outcome}
                  progress={progressOf(outcome.attack)}
                  isSelected={outcome.attack === selected}
                  isDisabled={isRunning}
                  onSelect={() => onSelect(outcome.attack)}
                />
              </AttackHint>
            ))}
          </ul>
        </section>
      )
  )
}
