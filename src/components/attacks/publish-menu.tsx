import { useState } from "react"

import { Button } from "@/components/ui/button"
import {
  Menu,
  MenuCheckboxItem,
  MenuContent,
  MenuGroup,
  MenuLabel,
  MenuTrigger,
} from "@/components/ui/menu"
import type { FleetBox } from "@/lib/fleet-model"
import { isNowhere, isSameBox, refOf, type Reach } from "@/lib/guards"
import type { BoxRef } from "@/shared/types"

const distinct = (names: string[]) => [...new Set(names)].sort()

/** Chooses the agents and the namespaces that get a rule. `reach` is where the rule is now. */
export function PublishMenu({
  agents,
  reach,
  isDisabled,
  onAll,
  onSome,
}: {
  agents: FleetBox[]
  reach: Reach
  isDisabled: boolean
  onAll: () => void
  onSome: (next: Reach) => void
}) {
  const [isOpen, setOpen] = useState(false)
  const [isAll, setAll] = useState(false)
  const [boxes, setBoxes] = useState<BoxRef[]>([])
  const [namespaces, setNamespaces] = useState<string[]>([])

  const known = agents.map(refOf)
  const rows = [
    ...known,
    ...reach.boxes.filter((box) => !known.some((row) => isSameBox(row, box))),
  ]
  const groups = distinct([
    ...known.map(({ namespace }) => namespace),
    ...reach.namespaces,
  ])
  const chosen = { boxes, namespaces }

  function open(next: boolean) {
    if (next) {
      setAll(false)
      setBoxes(reach.boxes)
      setNamespaces(reach.namespaces)
    }
    setOpen(next)
  }

  function publish() {
    setOpen(false)
    if (isAll) onAll()
    else onSome(chosen)
  }

  return (
    <Menu open={isOpen} onOpenChange={open}>
      <MenuTrigger
        render={
          <Button size="lg" variant="secondary" disabled={isDisabled}>
            {isNowhere(reach) ? "Publish to more" : "Change the agents"}
          </Button>
        }
      />
      <MenuContent className="min-w-80">
        <MenuGroup>
          <MenuLabel>Agents</MenuLabel>
          <MenuCheckboxItem checked={isAll} onCheckedChange={setAll}>
            <span className="flex-1">All agents</span>
            <span className="text-xs text-muted-foreground">
              Changes the fleet policy
            </span>
          </MenuCheckboxItem>
          {rows.map((box) => {
            const isInNamespace = namespaces.includes(box.namespace)
            return (
              <MenuCheckboxItem
                key={`${box.namespace}/${box.name}`}
                disabled={isAll || isInNamespace}
                checked={
                  isAll ||
                  isInNamespace ||
                  boxes.some((other) => isSameBox(other, box))
                }
                onCheckedChange={(isChecked) =>
                  setBoxes(
                    isChecked
                      ? [...boxes, box]
                      : boxes.filter((other) => !isSameBox(other, box))
                  )
                }
              >
                <span className="flex-1">{box.name}</span>
                <span className="text-xs text-muted-foreground">
                  {box.namespace}
                </span>
              </MenuCheckboxItem>
            )
          })}
        </MenuGroup>
        <MenuGroup>
          <MenuLabel>
            Namespaces. A guard also reaches agents that start later.
          </MenuLabel>
          {groups.map((name) => (
            <MenuCheckboxItem
              key={name}
              disabled={isAll}
              checked={isAll || namespaces.includes(name)}
              onCheckedChange={(isChecked) =>
                setNamespaces(
                  isChecked
                    ? [...namespaces, name]
                    : namespaces.filter((other) => other !== name)
                )
              }
            >
              All agents in {name}
            </MenuCheckboxItem>
          ))}
        </MenuGroup>
        <div className="mt-1 border-t p-1 pt-2">
          <Button
            className="w-full"
            disabled={!isAll && isNowhere(chosen) && isNowhere(reach)}
            onClick={publish}
          >
            {isAll
              ? "Publish to all agents"
              : isNowhere(chosen) && !isNowhere(reach)
                ? "Take the rule from every agent"
                : "Publish"}
          </Button>
        </div>
      </MenuContent>
    </Menu>
  )
}
