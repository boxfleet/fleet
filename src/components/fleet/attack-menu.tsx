import { Skull } from "lucide-react"

import { Button } from "@/components/ui/button"
import {
  Menu,
  MenuContent,
  MenuGroup,
  MenuItem,
  MenuLabel,
  MenuTrigger,
} from "@/components/ui/menu"
import type { FleetBox } from "@/lib/fleet-model"
import { targetsOf } from "@/lib/story"
import { AgentLogo, CoverageMark } from "./marks"

export function AttackMenu({
  boxes,
  onPick,
}: {
  boxes: FleetBox[]
  onPick: (box: FleetBox) => void
}) {
  const targets = targetsOf(boxes)
  const groups = [
    {
      label: "Real boxes. The agent makes harmless attempts.",
      members: targets.filter(({ simulated }) => !simulated),
    },
    {
      label: "Simulated boxes. No request leaves this machine.",
      members: targets.filter(({ simulated }) => simulated),
    },
  ].filter(({ members }) => members.length > 0)
  return (
    <Menu>
      <MenuTrigger
        render={
          <Button variant="outline" disabled={targets.length === 0}>
            <Skull aria-hidden /> Simulate an attack
          </Button>
        }
      />
      <MenuContent>
        {groups.map(({ label, members }) => (
          <MenuGroup key={label}>
            <MenuLabel>{label}</MenuLabel>
            {members.map((box) => (
              <MenuItem key={box.run.runId} onClick={() => onPick(box)}>
                <AgentLogo agent={box.agent} className="size-4" />
                <span className="flex-1">{box.name}</span>
                <CoverageMark
                  coverage={box.coverage}
                  className="text-xs text-muted-foreground"
                />
              </MenuItem>
            ))}
          </MenuGroup>
        ))}
      </MenuContent>
    </Menu>
  )
}
