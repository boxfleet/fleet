import { useState } from "react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import {
  Menu,
  MenuContent,
  MenuGroup,
  MenuLabel,
  MenuTrigger,
} from "@/components/ui/menu"
import type { FleetBox } from "@/lib/fleet-model"
import { publishGuard } from "@/lib/fleet-store"
import { reachOf, refOf } from "@/lib/guards"
import type { GapRule } from "@/shared/attacks"
import type { Guard } from "@/shared/types"

/** Gives one agent each rule that closes one of its open gaps. */
export function FixAll({
  box,
  rules,
  guards,
}: {
  box: FleetBox
  rules: GapRule[]
  guards: Guard[]
}) {
  const [isOpen, setOpen] = useState(false)
  const [isBusy, setBusy] = useState(false)
  const count = `${rules.length} ${rules.length === 1 ? "rule" : "rules"}`

  async function publish() {
    setOpen(false)
    setBusy(true)
    try {
      // One at a time: each answer has the guards that the next call must keep.
      let known = guards
      for (const rule of rules) {
        const reach = reachOf(known, rule.id)
        const answer = await publishGuard(
          rule,
          [...reach.boxes, refOf(box)],
          reach.namespaces
        )
        known = answer.guards
      }
      toast(`${box.name} has ${count} more.`)
    } catch (error) {
      toast.error((error as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Menu open={isOpen} onOpenChange={setOpen}>
      <MenuTrigger
        render={
          <Button size="sm" variant="secondary" disabled={isBusy}>
            {isBusy ? "Publishing…" : `Close all gaps: ${count}`}
          </Button>
        }
      />
      <MenuContent className="min-w-80">
        <MenuGroup>
          <MenuLabel>Only {box.name} gets these rules</MenuLabel>
          <ul className="space-y-1 px-2 pb-2 text-sm">
            {rules.map(({ id, title }) => (
              <li key={id}>{title}</li>
            ))}
          </ul>
        </MenuGroup>
        <div className="border-t p-1 pt-2">
          <Button className="w-full" onClick={publish}>
            Publish {count} to {box.name}
          </Button>
        </div>
      </MenuContent>
    </Menu>
  )
}
