import {
  Ban,
  CircleHelp,
  Eye,
  ShieldAlert,
  ShieldCheck,
  ShieldQuestion,
  type LucideIcon,
} from "lucide-react"

import { Button } from "@/components/ui/button"
import { accepts, NO_FILTER, type Filter } from "@/lib/filter"
import {
  actionText,
  ageOf,
  destinationIdOf,
  LOCAL_ID,
  summaryOf,
  type FleetBox,
} from "@/lib/fleet-model"
import { proofOf } from "@/shared/observed"
import type { FleetView } from "@/lib/fleet-store"
import { cn } from "@/lib/utils"
import { DEFAULT_DENY } from "@/shared/dogwood"
import { TREND_MINUTES } from "@/shared/trend"
import type { Decision, Denial, Proof } from "@/shared/types"
import { FilterBar } from "./filter-bar"
import { AgentLogo, DecisionLogo, serviceById } from "./marks"
import { Sparkline } from "./sparkline"

type Kind = "through" | "rule" | "no_rule"

const KINDS: Record<
  Kind,
  { title: string; meaning: string; icon: LucideIcon; tone: string }
> = {
  through: {
    title: "Let through",
    meaning:
      "The policy denies these actions, but the box runs in log-only mode, so they went ahead.",
    icon: Eye,
    tone: "text-wait",
  },
  rule: {
    title: "Blocked by a rule",
    meaning: "An agent tried something that a rule forbids.",
    icon: Ban,
    tone: "text-stop",
  },
  no_rule: {
    title: "No rule permits it",
    meaning:
      "Box denies what no rule permits. Allow a host if the agent needs it for its work.",
    icon: ShieldQuestion,
    tone: "text-stop",
  },
}

const PROOF = {
  held: { icon: ShieldCheck, tone: "text-good" },
  sent: { icon: ShieldAlert, tone: "text-stop" },
  unclear: { icon: CircleHelp, tone: "text-muted-foreground" },
}

const NOT_CHECKED = { result: "unclear", text: "Not checked" } as const

/** What a network sensor saw of a denied call. Files and commands send nothing, so it says nothing. */
function ProofMark({
  latest,
  proof,
  className,
}: {
  latest: Decision
  proof: Proof | undefined
  className?: string
}) {
  if (!latest.host || !latest.enforced) return <span className={className} />
  const { result, text, note } = proof
    ? proofOf(proof)
    : { ...NOT_CHECKED, note: undefined }
  const { icon: Icon, tone } = PROOF[result]
  return (
    <span className={cn("flex items-start gap-1.5 text-xs", className)}>
      <Icon aria-hidden className={cn("size-4 shrink-0", tone)} />
      <span className={result === "sent" ? "text-stop" : undefined}>
        {text}
        {note && <span className="block text-muted-foreground">{note}</span>}
      </span>
    </span>
  )
}

const kindOf = ({ enforced, rule }: Decision): Kind =>
  !enforced ? "through" : rule === DEFAULT_DENY ? "no_rule" : "rule"

export function BlockedView({
  view,
  boxes,
  filter,
  onFilter,
  onDecision,
  onApp,
  onRule,
}: {
  view: FleetView
  boxes: FleetBox[]
  filter: Filter
  onFilter: (filter: Filter) => void
  onDecision: (decision: Decision) => void
  onApp: (id: string) => void
  onRule: (rule: string) => void
}) {
  const all = [...view.denials.values()]
  const hasSensors = view.sensors.size > 0
  const profileOf = ({ latest }: Denial) => {
    const profile = view.profiles.get(latest.boxName)
    return {
      name: profile?.name ?? latest.boxName,
      group: profile?.group ?? "Unassigned",
      agent: profile?.agent ?? "custom",
    }
  }
  const shown = all.filter((denial) =>
    accepts(filter, {
      ...profileOf(denial),
      app: destinationIdOf(denial.latest) ?? LOCAL_ID,
      denied: true,
    })
  )
  return (
    <>
      <FilterBar filter={filter} boxes={boxes} onChange={onFilter}>
        <p className="text-sm text-muted-foreground">
          {shown.length === all.length
            ? "Repeats share one row"
            : `${shown.length} of ${all.length} rows match`}
        </p>
      </FilterBar>
      <div className="flex-1 space-y-8 overflow-auto px-4 pt-4 pb-8 sm:px-6">
        {all.length === 0 && (
          <p className="py-16 text-center text-muted-foreground">
            Nothing is blocked yet. Denied actions appear here.
          </p>
        )}
        {all.length > 0 && shown.length === 0 && (
          <div className="space-y-3 py-16 text-center">
            <p className="text-muted-foreground">
              No blocked action matches this filter.
            </p>
            <Button variant="secondary" onClick={() => onFilter(NO_FILTER)}>
              Clear the filter
            </Button>
          </div>
        )}
        {(Object.keys(KINDS) as Kind[]).map((kind) => {
          const rows = shown
            .filter(({ latest }) => kindOf(latest) === kind)
            .sort((a, b) => b.count - a.count || a.firstAt - b.firstAt)
          if (rows.length === 0) return null
          const { title, meaning, icon: Icon, tone } = KINDS[kind]
          return (
            <section key={kind} aria-label={title}>
              <h2 className="flex items-center gap-2 text-base font-semibold">
                <Icon aria-hidden className={cn("size-4", tone)} />
                {title}
              </h2>
              <p className="mb-3 text-sm text-muted-foreground">{meaning}</p>
              <ul className="divide-y rounded-lg border bg-card">
                {rows.map((denial) => {
                  const { latest, count, trend, id, proof } = denial
                  const { name, agent } = profileOf(denial)
                  const app = destinationIdOf(latest) ?? LOCAL_ID
                  return (
                    <li
                      key={id}
                      className={cn(
                        "grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-6 gap-y-1 px-4 py-2.5 md:grid-cols-[minmax(0,5fr)_minmax(0,3fr)_minmax(0,4fr)_75px_64px_72px_104px]",
                        hasSensors &&
                          "lg:grid-cols-[minmax(0,5fr)_minmax(0,3fr)_minmax(0,4fr)_152px_75px_64px_72px_104px]"
                      )}
                    >
                      <button
                        type="button"
                        onClick={() => onDecision(latest)}
                        className="flex min-w-0 items-center gap-3 rounded text-left underline-offset-4 hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                      >
                        <DecisionLogo
                          decision={latest}
                          service={serviceById(app)}
                        />
                        <span className="truncate text-sm font-medium">
                          {summaryOf(latest)}
                          <span className="block text-xs font-normal text-muted-foreground md:hidden">
                            {name}
                          </span>
                          {hasSensors && (
                            <ProofMark
                              latest={latest}
                              proof={proof}
                              className="font-normal lg:hidden"
                            />
                          )}
                        </span>
                      </button>
                      <span className="flex min-w-0 items-center gap-2 text-sm max-md:hidden">
                        <AgentLogo agent={agent} className="size-4 shrink-0" />
                        <span className="truncate">{name}</span>
                      </span>
                      <span className="truncate text-sm text-muted-foreground max-md:hidden">
                        {latest.rule === DEFAULT_DENY
                          ? actionText(latest.action)
                          : (latest.description ?? latest.rule)}
                      </span>
                      {hasSensors && (
                        <ProofMark
                          latest={latest}
                          proof={proof}
                          className="max-lg:hidden"
                        />
                      )}
                      <Sparkline
                        trend={trend}
                        now={view.now}
                        className={cn(tone, "max-md:hidden")}
                      />
                      <span className="text-right text-sm font-medium tabular-nums">
                        {count}×
                      </span>
                      <span className="text-right text-xs text-muted-foreground tabular-nums max-md:hidden">
                        {ageOf(latest.at, view.now)}
                      </span>
                      <span className="text-right max-md:col-span-2 max-md:text-left">
                        {kind === "rule" && (
                          <Button
                            size="sm"
                            variant="secondary"
                            onClick={() => onRule(latest.rule)}
                          >
                            Show rule
                          </Button>
                        )}
                        {kind !== "rule" && latest.host && (
                          <Button
                            size="sm"
                            variant="secondary"
                            onClick={() => onApp(app)}
                          >
                            Review
                          </Button>
                        )}
                      </span>
                    </li>
                  )
                })}
              </ul>
            </section>
          )
        })}
        {shown.length > 0 && (
          <p className="text-xs text-muted-foreground">
            Bars show the last {TREND_MINUTES} minutes. Counts start when the
            hub starts.
            {hasSensors &&
              " “0 bytes sent” means that a network sensor watched these denied calls and saw no data leave the box. “Checked” counts the calls that it could match."}
          </p>
        )}
      </div>
    </>
  )
}
