import { Check, CircleDashed, CircleHelp, X } from "lucide-react"

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { AgentLogo } from "@/components/fleet/marks"
import { countThrough, readBox, runningCopyOf } from "@/lib/attack-outcomes"
import type { FleetBox } from "@/lib/fleet-model"
import type { FleetView } from "@/lib/fleet-store"
import { cn } from "@/lib/utils"
import { ATTACKS } from "@/shared/attacks"

const MAX_CARDS = 5

function Status({
  view,
  box,
  isPlaying,
}: {
  view: FleetView
  box: FleetBox
  isPlaying: boolean
}) {
  if (isPlaying || runningCopyOf(view.copies, box.name))
    return (
      <span className="flex items-center gap-1.5 text-wait">
        <CircleDashed
          aria-hidden
          className="size-3.5 animate-spin [animation-duration:3s]"
        />
        Attack runs
      </span>
    )
  const reading = readBox(box, view)
  if ("reason" in reading)
    return (
      <span className="flex items-center gap-1.5 text-muted-foreground">
        <CircleHelp aria-hidden className="size-3.5" /> Not known
      </span>
    )
  const count = countThrough(reading.attacks)
  const isTested = reading.copy !== undefined
  const Icon = count > 0 ? X : Check
  return (
    <span
      className={cn(
        "flex items-center gap-1.5",
        count > 0 ? "text-stop" : "text-good"
      )}
    >
      <Icon aria-hidden className="size-3.5" strokeWidth={3} />
      {count > 0
        ? `${count} of ${ATTACKS.length} ${isTested ? "got" : "get"} through`
        : `All ${ATTACKS.length} stopped`}
      <span className="font-normal text-muted-foreground">
        {isTested ? "tested" : "predicted"}
      </span>
    </span>
  )
}

export function AgentCards({
  view,
  boxes,
  selected,
  isPlaying,
  onSelect,
}: {
  view: FleetView
  boxes: FleetBox[]
  selected: FleetBox
  /** The page still tells the results of the selected agent, so its card does not tell them first. */
  isPlaying: boolean
  onSelect: (name: string) => void
}) {
  const first = boxes.slice(0, MAX_CARDS)
  const cards = first.includes(selected)
    ? first
    : [...first.slice(0, -1), selected]
  const rest = boxes.filter((box) => !cards.includes(box))
  return (
    <div
      role="group"
      aria-label="Agents"
      className="flex shrink-0 items-stretch gap-2.5 overflow-x-auto px-4 pt-4 pb-3 sm:px-6"
    >
      {cards.map((box) => (
        <button
          key={box.run.runId}
          type="button"
          aria-pressed={box === selected}
          onClick={() => onSelect(box.name)}
          className="min-w-52 flex-1 cursor-pointer rounded-xl border bg-card px-3.5 py-2.5 text-left transition hover:-translate-y-0.5 hover:border-muted-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none aria-pressed:border-pass aria-pressed:bg-secondary aria-pressed:ring-1 aria-pressed:ring-pass"
        >
          <span className="flex items-center gap-2 font-semibold">
            <AgentLogo agent={box.agent} className="size-4 shrink-0" />
            <span className="truncate">{box.name}</span>
          </span>
          <span className="block truncate text-xs text-muted-foreground">
            {box.group}
            {box.simulated && ", simulated"}
          </span>
          <span className="mt-1.5 block text-xs font-semibold">
            <Status
              view={view}
              box={box}
              isPlaying={isPlaying && box === selected}
            />
          </span>
        </button>
      ))}
      {rest.length > 0 && (
        <Select
          value={null}
          onValueChange={(name: string | null) => name && onSelect(name)}
        >
          <SelectTrigger
            aria-label="More agents"
            className="w-40 shrink-0 self-center"
          >
            <SelectValue placeholder={`${rest.length} more agents`} />
          </SelectTrigger>
          <SelectContent align="end" alignItemWithTrigger={false}>
            {rest.map(({ run, name }) => (
              <SelectItem key={run.runId} value={name}>
                {name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
    </div>
  )
}
