import { Ban, Eye, EyeOff, Lock, LockOpen } from "lucide-react"
import { Fragment } from "react"

import { Button } from "@/components/ui/button"
import { acceptsApp, acceptsBox, type Filter } from "@/lib/filter"
import type { FleetBox } from "@/lib/fleet-model"
import { appOf, type PathCell, type PathRow } from "@/lib/box-paths"
import { cn } from "@/lib/utils"
import { UNSEEN_PATHS, type Goal, type PathState } from "@/shared/attack-paths"
import { TREND_MINUTES } from "@/shared/trend"
import { FilterBar } from "./filter-bar"
import {
  AgentLogo,
  pathLabel,
  PathMark,
  PredictedBadge,
  serviceById,
  ServiceLogo,
} from "./marks"
import { reasonOf } from "./path-detail"

const GOALS: Record<Goal, string> = {
  secrets: "Get secrets",
  data: "Send data out",
  supply_chain: "Reach other people",
}

const FILL: Record<PathState, string> = {
  open: "bg-stop text-background",
  stopped: "bg-good/15 text-good",
  unknown: "border border-dashed border-wait text-wait",
}

const openIn = (cells: PathCell[]) =>
  cells.filter(({ state }) => state === "open")

function Cell({ cell }: { cell: PathCell }) {
  const { box, state, prediction, inUse } = cell
  const Icon =
    state === "stopped"
      ? Lock
      : prediction?.cause === "log_only"
        ? Eye
        : LockOpen
  const text = `${box.name}: ${pathLabel(state)}. ${reasonOf(cell)}.`
    .replace("..", ".")
    .concat(inUse ? " The box uses this app." : "")
  return (
    <span
      role="img"
      aria-label={text}
      title={text}
      className={cn(
        "relative grid size-7 place-items-center rounded-md text-xs font-semibold transition-colors duration-700",
        FILL[state]
      )}
    >
      {state === "unknown" ? "?" : <Icon aria-hidden className="size-3.5" />}
      {inUse && (
        <span
          aria-hidden
          className="absolute -top-0.5 -right-0.5 size-2 rounded-full border border-background bg-pass"
        />
      )}
    </span>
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
  const shown = rows
    .filter(({ path }) => acceptsApp(filter, appOf(path)))
    .map((row) => ({
      ...row,
      cells: row.cells.filter(({ box }) => acceptsBox(filter, box)),
    }))
  const openPaths = shown.filter(({ cells }) => openIn(cells).length > 0)
  const onlyLogged = openPaths.filter(({ cells }) =>
    openIn(cells).every(({ prediction }) => prediction?.cause === "log_only")
  )
  return (
    <>
      <FilterBar filter={filter} boxes={boxes} onChange={onFilter}>
        <Legend />
      </FilterBar>
      <div className="flex-1 space-y-8 overflow-auto px-4 pt-4 pb-8 sm:px-6">
        <div className="max-w-3xl space-y-1">
          <h2 className="flex flex-wrap items-center gap-x-3 gap-y-1 text-base font-semibold">
            {openPaths.length} of {shown.length} attack paths are open on at
            least one box <PredictedBadge />
          </h2>
          <p className="text-sm text-muted-foreground">
            If someone takes control of an agent, these are the ways to do harm.
            The page reads the policy that each box loaded. No box tried the
            paths.
          </p>
          {onlyLogged.length > 0 && (
            <p className="text-sm">
              Open only on boxes in log-only mode: {onlyLogged.length}
            </p>
          )}
        </div>
        {columns.length === 0 || shown.length === 0 ? (
          <p className="py-10 text-center text-muted-foreground">
            Nothing matches this filter.
          </p>
        ) : (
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
                        className="mx-auto flex flex-col items-center gap-2 rounded text-xs text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                      >
                        <span className="rotate-180 whitespace-nowrap [writing-mode:vertical-rl]">
                          {box.name}
                        </span>
                        <AgentLogo agent={box.agent} className="size-4" />
                      </button>
                    </th>
                  ))}
                  <th
                    scope="col"
                    className="px-4 pb-2 text-left align-bottom text-xs font-normal whitespace-nowrap text-muted-foreground"
                  >
                    Boxes
                  </th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {(Object.keys(GOALS) as Goal[]).map((goal) => {
                  const members = shown.filter(({ path }) => path.goal === goal)
                  if (members.length === 0) return null
                  return (
                    <Fragment key={goal}>
                      <tr>
                        <th
                          scope="colgroup"
                          colSpan={columns.length + 3}
                          className="pt-4 pb-1 text-left text-sm font-semibold"
                        >
                          <span className="sticky left-0">{GOALS[goal]}</span>
                        </th>
                      </tr>
                      {members.map((row) => (
                        <Row
                          key={row.path.id}
                          row={row}
                          onPath={onPath}
                          onPreview={onPreview}
                        />
                      ))}
                    </Fragment>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
        <section>
          <h2 className="flex items-center gap-2 text-base font-semibold">
            <EyeOff aria-hidden className="size-4 text-wait" />
            Paths that the hub cannot see
          </h2>
          <p className="mb-3 text-sm text-muted-foreground">
            Policy does not decide these, so a box without open paths is not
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

function Row({
  row: { path, cells, blockable: app },
  onPath,
  onPreview,
}: {
  row: PathRow
  onPath: (id: string) => void
  onPreview: (app: string) => void
}) {
  const users = cells.filter(({ inUse }) => inUse).length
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
            <Cell cell={cell} />
          </span>
        </td>
      ))}
      <td className="px-4 whitespace-nowrap tabular-nums">
        {cells.every(({ state }) => state === "unknown")
          ? "Unknown"
          : `${openIn(cells).length} open`}
        {app && (
          <span className="block text-xs text-muted-foreground">
            {users === 0 ? "No box uses the app" : `${users} use the app`}
          </span>
        )}
      </td>
      <td>
        {app && (
          <Button size="sm" variant="secondary" onClick={() => onPreview(app)}>
            <Ban aria-hidden /> Preview a block
          </Button>
        )}
      </td>
    </tr>
  )
}

const Legend = () => (
  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
    <PathMark state="open" />
    <span className="inline-flex items-center gap-1.5">
      <Eye aria-hidden className="size-3.5 text-stop" /> Open, log only
    </span>
    <PathMark state="stopped" />
    <PathMark state="unknown" />
    <span className="inline-flex items-center gap-1.5">
      <span aria-hidden className="size-2 rounded-full bg-pass" /> Used in the
      last {TREND_MINUTES} min
    </span>
  </div>
)
