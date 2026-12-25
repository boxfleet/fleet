import { X } from "lucide-react"
import type { ReactNode } from "react"

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { isFiltered, NO_FILTER, toggled, type Filter } from "@/lib/filter"
import type { FleetBox } from "@/lib/fleet-model"
import { AgentLogo, serviceById, ServiceLogo } from "./marks"

const ALL_TEAMS = "All teams"

export function FilterBar({
  filter,
  boxes,
  onChange,
  canShowDeniedOnly,
  children,
}: {
  filter: Filter
  boxes: FleetBox[]
  onChange: (filter: Filter) => void
  canShowDeniedOnly?: boolean
  children?: ReactNode
}) {
  const teams = [...new Set(boxes.map(({ group }) => group))].sort()
  const change = (part: Partial<Filter>) => onChange({ ...filter, ...part })
  return (
    <div
      role="group"
      aria-label="Filters"
      className="flex min-h-12 flex-wrap items-center gap-2 px-4 pt-2 sm:px-6"
    >
      <Select
        value={filter.team ?? ALL_TEAMS}
        onValueChange={(team) =>
          change({ team: team && team !== ALL_TEAMS ? team : undefined })
        }
      >
        <SelectTrigger aria-label="Team" className="w-36">
          <SelectValue />
        </SelectTrigger>
        <SelectContent align="start" alignItemWithTrigger={false}>
          {[ALL_TEAMS, ...teams].map((team) => (
            <SelectItem key={team} value={team}>
              {team}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {canShowDeniedOnly && (
        <ToggleGroup
          aria-label="Traffic"
          variant="outline"
          spacing={0}
          value={[filter.deniedOnly ? "denied" : "all"]}
          onValueChange={([value]) =>
            value && change({ deniedOnly: value === "denied" })
          }
        >
          <ToggleGroupItem value="all">All traffic</ToggleGroupItem>
          <ToggleGroupItem value="denied">Denied</ToggleGroupItem>
        </ToggleGroup>
      )}
      {filter.boxes.map((name) => (
        <Chip
          key={name}
          label={name}
          onRemove={() => change({ boxes: toggled(filter.boxes, name) })}
        >
          <AgentLogo
            agent={boxes.find((box) => box.name === name)?.agent ?? "custom"}
            className="size-4"
          />
        </Chip>
      ))}
      {filter.apps.map((id) => (
        <Chip
          key={id}
          label={serviceById(id).name}
          onRemove={() => change({ apps: toggled(filter.apps, id) })}
        >
          <ServiceLogo service={serviceById(id)} className="size-4" />
        </Chip>
      ))}
      {isFiltered(filter) && (
        <button
          type="button"
          onClick={() => onChange(NO_FILTER)}
          className="rounded-md px-1.5 py-1 text-sm text-muted-foreground underline-offset-4 hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        >
          Clear
        </button>
      )}
      <div className="ml-auto flex items-center gap-3">{children}</div>
    </div>
  )
}

function Chip({
  label,
  onRemove,
  children,
}: {
  label: string
  onRemove: () => void
  children: ReactNode
}) {
  return (
    <span className="flex h-8 items-center gap-2 rounded-lg bg-secondary pr-1 pl-2.5 text-sm">
      {children}
      {label}
      <button
        type="button"
        aria-label={`Remove ${label} from the filter`}
        onClick={onRemove}
        className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
      >
        <X aria-hidden className="size-3.5" />
      </button>
    </span>
  )
}
