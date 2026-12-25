import { Ban } from "lucide-react"

import { Button } from "@/components/ui/button"
import {
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet"
import { appOf, pathsOf, type PathCell, type PathRow } from "@/lib/box-paths"
import type { PathCause, PathState } from "@/shared/attack-paths"
import { DEFAULT_DENY } from "@/shared/dogwood"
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
  log_only: "Log-only mode lets it through",
  forbidden: "A rule forbids it",
  no_match: "No rule permits it",
  unread_rule: "This page cannot read a rule that can change the result",
  unknown_use: "The policy permits it, but the site may not keep the data",
}

export const reasonOf = ({
  prediction,
  reason,
}: Pick<PathCell, "prediction" | "reason">) =>
  reason ?? CAUSES[prediction?.cause ?? "no_match"]

function actText(act: Act): string {
  if (act.kind === "http") return `${act.method} ${act.host}${act.path}`
  return act.kind === "file" ? act.path : act.args.join(" ")
}

export function PathDetail({
  row: { path, cells, blockable: app },
  onBox,
  onRule,
  onPreview,
}: {
  row: PathRow
  onBox: (runId: string) => void
  onRule: (rule: string) => void
  onPreview: (app: string) => void
}) {
  const service = serviceById(appOf(path))
  const rules = [
    ...new Set(
      cells.flatMap(({ prediction }) =>
        prediction && prediction.rule !== DEFAULT_DENY ? prediction.rule : []
      )
    ),
  ]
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
          <p className="text-sm text-muted-foreground">
            This page read the policy that each box loaded. No box tried this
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
            {rules.map((rule) => (
              <Button
                key={rule}
                variant="secondary"
                onClick={() => onRule(rule)}
              >
                Show {rule}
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
                  <PathMark state={cell.state} className="text-xs" />
                </button>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </>
  )
}

const ORDER: PathState[] = ["open", "unknown", "stopped"]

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
          {paths.reason} So the hub cannot predict its attack paths.
        </p>
      ) : (
        <ul className="divide-y rounded-lg border">
          {ORDER.flatMap((state) =>
            paths.predictions.filter((found) => found.state === state)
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
                <PathMark state={prediction.state} className="text-xs" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
