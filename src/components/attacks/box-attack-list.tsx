import { Button } from "@/components/ui/button"
import { readBox } from "@/lib/attack-outcomes"
import type { FleetBox } from "@/lib/fleet-model"
import type { FleetView } from "@/lib/fleet-store"
import { AttackHint } from "./attack-hint"
import { AttackLogo } from "./attack-logo"
import { OutcomeChip } from "./outcome-chip"

export function BoxAttackList({
  view,
  box,
  onOpen,
}: {
  view: FleetView
  box: FleetBox
  onOpen: () => void
}) {
  const reading = readBox(box, view)
  return (
    <section>
      <div className="mb-2 flex items-center justify-between gap-3">
        <h3 className="text-sm font-medium">Attack paths</h3>
        <Button size="sm" variant="secondary" onClick={onOpen}>
          Open Attack paths
        </Button>
      </div>
      {"reason" in reading ? (
        <p className="text-sm text-muted-foreground">{reading.reason}</p>
      ) : (
        <ul className="divide-y rounded-lg border">
          {reading.attacks.map(({ attack, state, isTested }) => (
            <AttackHint
              key={attack.id}
              attack={attack}
              side="left"
              render={
                <li className="flex items-center gap-3 px-3 py-1.5 text-sm" />
              }
            >
              <AttackLogo attack={attack} className="size-6 rounded-md" />
              <span className="min-w-0 flex-1 truncate">{attack.name}</span>
              <OutcomeChip state={state} isTested={isTested} />
            </AttackHint>
          ))}
        </ul>
      )}
    </section>
  )
}
