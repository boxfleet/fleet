import { Ban } from "lucide-react"

import { Button } from "@/components/ui/button"
import {
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet"
import {
  appOf,
  groupOf,
  pathsOf,
  type PathCell,
  type PathGroup,
  type PathRow,
} from "@/lib/box-paths"
import {
  UNKNOWN_SITE,
  verdictOf,
  type PathCause,
  type PathVerdict,
} from "@/shared/attack-paths"
import type { Rule } from "@/shared/dogwood"
import type { Act } from "@/shared/scenario"
import type { BoxRun, Revision } from "@/shared/types"
import {
  AgentLogo,
  PathMark,
  PredictedBadge,
  serviceById,
  ServiceLogo,
} from "./marks"

const CAUSES: Record<PathCause, string> = {
  permitted: "A rule permits it",
  log_only: "The policy denies it, but log-only mode lets it through",
  forbidden: "A rule forbids it",
  no_match: "No rule permits it",
  unread_rule: "This page cannot read a rule that can change the result",
  site_may_drop_data:
    "The policy permits it, but the site may not keep the data",
}

export function reasonOf({
  prediction,
  reason,
}: Pick<PathCell, "prediction" | "reason">): string {
  if (reason) return reason
  if (
    prediction?.path.id === UNKNOWN_SITE &&
    verdictOf(prediction) === "allowed"
  )
    return "The policy permits sites that it does not name, which suits an agent that browses the web"
  return CAUSES[prediction?.cause ?? "no_match"]
}

const ADVICE: Record<PathGroup, string> = {
  attention:
    "At least one box lets this happen. Turn on enforcement for a log-only box, or make sure that the agent needs this access.",
  allowed:
    "A rule permits this, so it is not a problem by itself. If someone takes control of the agent, data can leave the same way. Block it if the agent does not need it.",
  unknown: "The hub cannot tell whether a box stops this.",
  stopped: "The policy of each box stops this.",
}

function actText(act: Act): string {
  if (act.kind === "http") return `${act.method} ${act.host}${act.path}`
  return act.kind === "file" ? act.path : act.args.join(" ")
}

export function PathDetail({
  row: { path, cells, blockableApp: app },
  currentRules,
  onBox,
  onRule,
  onPreview,
}: {
  row: PathRow
  currentRules: Rule[] | undefined
  onBox: (runId: string) => void
  onRule: (rule: string) => void
  onPreview: (app: string) => void
}) {
  const service = serviceById(appOf(path))
  const deciding = new Set(cells.map(({ prediction }) => prediction?.rule))
  const rules = (currentRules ?? []).filter(({ id }) => deciding.has(id))
  return (
    <>
      <SheetHeader>
        <SheetTitle className="flex items-center gap-3 pr-8 text-lg">
          <ServiceLogo service={service} className="size-6 shrink-0" />
          {path.title}
        </SheetTitle>
        <SheetDescription>{path.harm}</SheetDescription>
      </SheetHeader>
      <div className="space-y-6 overflow-y-auto px-4 pb-6">
        <div className="space-y-2 rounded-lg border p-4">
          <PredictedBadge />
          <p className="text-sm">{ADVICE[groupOf(cells)]}</p>
          <p className="text-sm text-muted-foreground">
            This page read the policy that each box loaded. It did not try this
            path. A setting outside the policy can still stop it.
          </p>
        </div>
        <section>
          <h3 className="mb-2 text-sm font-medium">What the agent would try</h3>
          <ul className="space-y-1 rounded-lg border px-3 py-2 font-mono text-xs break-all">
            {path.acts.map((act) => (
              <li key={actText(act)}>{actText(act)}</li>
            ))}
          </ul>
        </section>
        {(app || rules.length > 0) && (
          <div className="flex flex-wrap gap-2">
            {app && (
              <Button onClick={() => onPreview(app)}>
                <Ban aria-hidden /> Preview a block
              </Button>
            )}
            {rules.map(({ id }) => (
              <Button key={id} variant="secondary" onClick={() => onRule(id)}>
                Show {id}
              </Button>
            ))}
          </div>
        )}
        <section>
          <h3 className="mb-2 text-sm font-medium">Boxes</h3>
          <ul className="divide-y rounded-lg border">
            {cells.map((cell) => (
              <li key={cell.box.run.runId}>
                <button
                  type="button"
                  onClick={() => onBox(cell.box.run.runId)}
                  className="flex w-full items-center gap-3 px-3 py-2 text-left text-sm hover:bg-accent focus-visible:bg-accent focus-visible:outline-none"
                >
                  <AgentLogo
                    agent={cell.box.agent}
                    className="size-4 shrink-0"
                  />
                  <span className="min-w-0 flex-1">
                    {cell.box.name}
                    <span className="block text-xs text-muted-foreground">
                      {reasonOf(cell)}
                    </span>
                  </span>
                  <PathMark verdict={cell.verdict} className="text-xs" />
                </button>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </>
  )
}

const ORDER: PathVerdict[] = [
  "exposed",
  "review",
  "allowed",
  "unknown",
  "stopped",
]

export function BoxPathList({
  run,
  revisions,
  onPath,
}: {
  run: BoxRun
  revisions: Revision[]
  onPath: (id: string) => void
}) {
  const paths = pathsOf(run, revisions)
  return (
    <section>
      <h3 className="mb-2 flex items-center gap-2 text-sm font-medium">
        Attack paths <PredictedBadge />
      </h3>
      {"reason" in paths ? (
        <p className="text-sm text-muted-foreground">
          {paths.reason}, so the hub cannot predict its attack paths.
        </p>
      ) : (
        <ul className="divide-y rounded-lg border">
          {ORDER.flatMap((verdict) =>
            paths.predictions.filter((found) => verdictOf(found) === verdict)
          ).map((prediction) => (
            <li key={prediction.path.id}>
              <button
                type="button"
                onClick={() => onPath(prediction.path.id)}
                className="flex w-full items-center gap-3 px-3 py-2 text-left text-sm hover:bg-accent focus-visible:bg-accent focus-visible:outline-none"
              >
                <ServiceLogo
                  service={serviceById(appOf(prediction.path))}
                  className="size-4 shrink-0"
                />
                <span className="min-w-0 flex-1">
                  {prediction.path.title}
                  <span className="block text-xs text-muted-foreground">
                    {reasonOf({ prediction })}
                  </span>
                </span>
                <PathMark verdict={verdictOf(prediction)} className="text-xs" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
