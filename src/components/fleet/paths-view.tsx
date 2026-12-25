import { Ban, EyeOff } from "lucide-react"

import { Button } from "@/components/ui/button"
import { acceptsApp, acceptsBox, type Filter } from "@/lib/filter"
import type { FleetBox } from "@/lib/fleet-model"
import {
  appOf,
  groupOf,
  needsAttention,
  type PathCell,
  type PathGroup,
  type PathRow,
} from "@/lib/box-paths"
import { cn } from "@/lib/utils"
import { UNSEEN_PATHS, type PathVerdict } from "@/shared/attack-paths"
import { TREND_MINUTES } from "@/shared/trend"
import { FilterBar } from "./filter-bar"
import {
  AgentLogo,
  PathMark,
  pathMarkOf,
  PredictedBadge,
  serviceById,
  ServiceLogo,
} from "./marks"
import { reasonOf } from "./path-detail"

const GROUPS: { id: PathGroup; title: string; about: string }[] = [
  {
    id: "attention",
    title: "Needs attention",
    about:
      "Log-only mode lets through what the policy denies, or a rule lets the agent take secrets or publish a package.",
  },
  {
    id: "allowed",
    title: "Allowed for work",
    about:
      "A rule permits these, so they are not a problem by themselves. A hijacked agent can send data the same way, so block what no agent needs.",
  },
  {
    id: "unknown",
    title: "Unknown",
    about: "The hub cannot read enough of the policy to tell.",
  },
  {
    id: "stopped",
    title: "Stopped",
    about: "The policy of each box stops these.",
  },
]

const FILL: Record<PathVerdict, string> = {
  exposed: "bg-stop text-background",
  review: "bg-wait text-background",
  allowed: "bg-muted text-foreground",
  stopped: "bg-good/15 text-good",
  unknown: "border border-dashed border-muted-foreground text-muted-foreground",
}

const MAX_WIDE_COLUMNS = 4

const callsText = (calls: number) =>
  calls === 0
    ? "Not used"
    : `${calls.toLocaleString()} ${calls === 1 ? "call" : "calls"}`

function Cell({
  cell,
  hasApp,
  isWide,
}: {
  cell: PathCell
  hasApp: boolean
  isWide: boolean
}) {
  const { box, verdict, calls } = cell
  const { icon: Icon, label } = pathMarkOf(verdict)
  const use =
    hasApp && verdict === "allowed"
      ? `${callsText(calls)} in the last ${TREND_MINUTES} minutes.`
      : ""
  return (
    <span
      role="img"
      aria-label={`${box.name}: ${label}. ${reasonOf(cell)}. ${use}`}
      title={`${reasonOf(cell)}. ${use}`}
      className={cn(
        "relative flex h-7 items-center justify-center gap-1.5 rounded-md text-xs font-semibold whitespace-nowrap transition-colors duration-700",
        isWide ? "min-w-28 px-2.5" : "w-7",
        FILL[verdict]
      )}
    >
      <Icon aria-hidden className="size-3.5" />
      {isWide && label}
      {calls > 0 && !isWide && (
        <span
          aria-hidden
          className="absolute -top-0.5 -right-0.5 size-2 rounded-full border border-background bg-pass"
        />
      )}
    </span>
  )
}

function Headline({ rows }: { rows: PathRow[] }) {
  const count = (group: PathGroup) =>
    rows.filter(({ cells }) => groupOf(cells) === group).length
  const attention = count("attention")
  const unknown = count("unknown")
  const stopped = count("stopped")
  const exposed = [
    ...new Set(
      rows.flatMap(({ cells }) =>
        cells
          .filter(({ verdict }) => verdict === "exposed")
          .map(({ box }) => box.name)
      )
    ),
  ]
  return (
    <div className="max-w-3xl space-y-1">
      <h2 className="flex flex-wrap items-center gap-x-3 gap-y-1 text-base font-semibold">
        {attention === 0
          ? "No attack path needs attention"
          : `${attention} ${attention === 1 ? "attack path needs" : "attack paths need"} attention`}{" "}
        <PredictedBadge />
      </h2>
      <p className="text-sm text-muted-foreground">
        {exposed.length > 0 &&
          `Log-only mode stops nothing on ${exposed.length > 3 ? `${exposed.length} boxes` : exposed.join(", ")}. `}
        The policy allows {count("allowed")} for work
        {stopped > 0 && ` and stops ${stopped}`}.
        {unknown > 0 && ` The hub cannot tell for ${unknown}.`} The page reads
        the policy that each box loaded. It does not try the paths.
      </p>
    </div>
  )
}

export function PathsView({
  rows,
  boxes,
  filter,
  onFilter,
  onPath,
  onBox,
  onPreview,
}: {
  rows: PathRow[]
  boxes: FleetBox[]
  filter: Filter
  onFilter: (filter: Filter) => void
  onPath: (id: string) => void
  onBox: (runId: string) => void
  onPreview: (app: string) => void
}) {
  const columns = boxes.filter((box) => acceptsBox(filter, box))
  const isWide = columns.length <= MAX_WIDE_COLUMNS
  const shown = rows
    .filter(({ path }) => acceptsApp(filter, appOf(path)))
    .map((row) => ({
      ...row,
      cells: row.cells.filter(({ box }) => acceptsBox(filter, box)),
    }))
  return (
    <>
      <FilterBar filter={filter} boxes={boxes} onChange={onFilter}>
        <Legend hasUseMark={!isWide} />
      </FilterBar>
      <div className="flex-1 space-y-8 overflow-auto px-4 pt-4 pb-8 sm:px-6">
        {columns.length === 0 || shown.length === 0 ? (
          <p className="py-10 text-center text-muted-foreground">
            Nothing matches this filter.
          </p>
        ) : (
          <>
            <Headline rows={shown} />
            <div className="overflow-x-auto">
              <table className="border-separate border-spacing-0 text-sm">
                <thead>
                  <tr>
                    <th className="sticky left-0 z-10 bg-background" />
                    {columns.map((box) => (
                      <th
                        key={box.run.runId}
                        scope="col"
                        className="px-1 pb-2 align-bottom font-normal"
                      >
                        <button
                          type="button"
                          onClick={() => onBox(box.run.runId)}
                          className={cn(
                            "mx-auto flex items-center gap-2 rounded text-xs text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                            !isWide && "flex-col"
                          )}
                        >
                          <span
                            className={cn(
                              "whitespace-nowrap",
                              isWide
                                ? "order-last"
                                : "rotate-180 [writing-mode:vertical-rl]"
                            )}
                          >
                            {box.name}
                          </span>
                          <AgentLogo agent={box.agent} className="size-4" />
                        </button>
                      </th>
                    ))}
                    <th />
                    <th />
                  </tr>
                </thead>
                {GROUPS.map(({ id, title, about }) => {
                  const members = shown.filter(
                    ({ cells }) => groupOf(cells) === id
                  )
                  if (members.length === 0) return null
                  return (
                    <tbody key={id}>
                      <tr>
                        <th
                          scope="rowgroup"
                          colSpan={columns.length + 3}
                          className="pt-6 pb-2 text-left font-normal"
                        >
                          <span className="sticky left-0 block w-fit max-w-2xl">
                            <span className="font-semibold">{title}</span>
                            <span className="block text-xs text-muted-foreground">
                              {about}
                            </span>
                          </span>
                        </th>
                      </tr>
                      {members.map((row) => (
                        <Row
                          key={row.path.id}
                          row={row}
                          group={id}
                          isWide={isWide}
                          onPath={onPath}
                          onPreview={onPreview}
                        />
                      ))}
                    </tbody>
                  )
                })}
              </table>
            </div>
          </>
        )}
        <section>
          <h2 className="flex items-center gap-2 text-base font-semibold">
            <EyeOff aria-hidden className="size-4 text-wait" />
            Paths that the hub cannot see
          </h2>
          <p className="mb-3 text-sm text-muted-foreground">
            Policy does not decide these, so a box without a warning is not
            proven safe.
          </p>
          <ul className="grid gap-2 md:grid-cols-2">
            {UNSEEN_PATHS.map(({ id, title, why }) => (
              <li key={id} className="rounded-lg border bg-card p-3 text-sm">
                <p className="font-medium">{title}</p>
                <p className="text-xs text-muted-foreground">{why}</p>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </>
  )
}

function summaryOf(group: PathGroup, cells: PathCell[]): string {
  if (group === "attention") {
    const count = cells.filter(({ verdict }) => needsAttention(verdict)).length
    return `${count} of ${cells.length} ${cells.length === 1 ? "box" : "boxes"}`
  }
  if (group !== "allowed") return ""
  return callsText(cells.reduce((sum, { calls }) => sum + calls, 0))
}

function Row({
  row: { path, cells, blockableApp: app },
  group,
  isWide,
  onPath,
  onPreview,
}: {
  row: PathRow
  group: PathGroup
  isWide: boolean
  onPath: (id: string) => void
  onPreview: (app: string) => void
}) {
  return (
    <tr>
      <th
        scope="row"
        className="sticky left-0 z-10 bg-background py-1 pr-4 text-left font-normal"
      >
        <button
          type="button"
          onClick={() => onPath(path.id)}
          className="flex w-36 items-center gap-3 rounded text-left underline-offset-4 hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none sm:w-72"
        >
          <ServiceLogo
            service={serviceById(appOf(path))}
            className="size-5 shrink-0"
          />
          {path.title}
        </button>
      </th>
      {cells.map((cell) => (
        <td key={cell.box.run.runId} className="px-1 py-1">
          <span className="flex justify-center">
            <Cell cell={cell} hasApp={!!app} isWide={isWide} />
          </span>
        </td>
      ))}
      <td className="px-4 text-xs whitespace-nowrap text-muted-foreground tabular-nums">
        {summaryOf(group, cells)}
      </td>
      <td>
        {app && group !== "stopped" && (
          <Button size="sm" variant="secondary" onClick={() => onPreview(app)}>
            <Ban aria-hidden /> Preview a block
          </Button>
        )}
      </td>
    </tr>
  )
}

const LEGEND: PathVerdict[] = [
  "exposed",
  "review",
  "allowed",
  "stopped",
  "unknown",
]

const Legend = ({ hasUseMark }: { hasUseMark: boolean }) => (
  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
    {LEGEND.map((verdict) => (
      <PathMark key={verdict} verdict={verdict} />
    ))}
    {hasUseMark && (
      <span className="inline-flex items-center gap-1.5">
        <span aria-hidden className="size-2 rounded-full bg-pass" /> Used in the
        last {TREND_MINUTES} min
      </span>
    )}
  </div>
)
