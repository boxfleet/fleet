import { Ban, Undo2 } from "lucide-react"
import { useState, type ReactNode } from "react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet"
import {
  ageOf,
  COVERAGE_MEANING,
  destinationIdOf,
  nameOf,
  destinationsOf,
  desiredOf,
  summaryOf,
  type FleetBox,
} from "@/lib/fleet-model"
import { blockHosts, unblockHosts, type FleetView } from "@/lib/fleet-store"
import { evidenceOf } from "@/shared/coverage"
import { isBlockableHost } from "@/shared/policy"
import { AGENTS, serviceOf } from "@/shared/services"
import type { Decision } from "@/shared/types"
import {
  AgentLogo,
  CoverageMark,
  serviceById,
  ServiceLogo,
  VerdictMark,
} from "./marks"

export type Selection =
  | { kind: "box"; runId: string }
  | { kind: "destination"; id: string }
  | { kind: "decision"; decision: Decision }

interface Props {
  view: FleetView
  boxes: FleetBox[]
  selection: Selection | undefined
  onSelect: (selection: Selection | undefined) => void
}

const Facts = ({ children }: { children: ReactNode }) => (
  <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2.5 text-sm">
    {children}
  </dl>
)

const Fact = ({ name, children }: { name: string; children: ReactNode }) => (
  <>
    <dt className="text-muted-foreground">{name}</dt>
    <dd className="min-w-0 break-words">{children}</dd>
  </>
)

const CAUSES: Record<string, string> = {
  permitted: "A permit rule matched.",
  forbidden: "A forbid rule matched.",
  no_match: "No rule permits this action, so Box denies it.",
  policy_pending: "The box had not loaded its full policy.",
  internal_fault: "Box could not evaluate the request, so it denied it.",
  enforcement: "Box itself decided this, not the policy.",
}

function DecisionList({
  decisions,
  now,
  onSelect,
}: {
  decisions: Decision[]
  now: number
  onSelect: Props["onSelect"]
}) {
  if (decisions.length === 0)
    return <p className="text-sm text-muted-foreground">No recent decisions.</p>
  return (
    <ul className="divide-y rounded-lg border">
      {decisions.map((decision) => (
        <li key={decision.id}>
          <button
            type="button"
            onClick={() => onSelect({ kind: "decision", decision })}
            className="flex w-full items-center gap-3 px-3 py-2 text-left text-sm hover:bg-accent focus-visible:bg-accent focus-visible:outline-none"
          >
            <VerdictMark
              decision={decision}
              className="w-24 text-xs text-muted-foreground"
            />
            <span className="min-w-0 flex-1 truncate">
              {summaryOf(decision)}
            </span>
            <span className="text-xs text-muted-foreground tabular-nums">
              {ageOf(decision.at, now)}
            </span>
          </button>
        </li>
      ))}
    </ul>
  )
}

function BoxDetail({
  view,
  box,
  onSelect,
}: {
  view: FleetView
  box: FleetBox
  onSelect: Props["onSelect"]
}) {
  const { run } = box
  const desired = desiredOf(view)
  const evidence = desired && evidenceOf(run, desired)
  const recent = view.decisions
    .filter((d) => d.runId === run.runId && destinationIdOf(d))
    .slice(-12)
    .reverse()
  return (
    <>
      <SheetHeader>
        <SheetTitle className="flex items-center gap-3 text-lg">
          <AgentLogo agent={box.agent} /> {box.name}
        </SheetTitle>
        <SheetDescription>
          {AGENTS[box.agent].name}, {box.group}
          {box.simulated && ", simulated"}
        </SheetDescription>
      </SheetHeader>
      <div className="space-y-6 overflow-y-auto px-4 pb-6">
        <div className="rounded-lg border p-4">
          <CoverageMark coverage={box.coverage} className="font-medium" />
          <p className="mt-1 text-sm text-muted-foreground">
            {COVERAGE_MEANING[box.coverage]}
          </p>
          {run.refusal && (
            <p className="mt-2 font-mono text-xs text-stop">
              {run.refusal.reason}
            </p>
          )}
        </div>
        <Facts>
          <Fact name="Loaded policy">
            {run.policy?.subject ?? "Not reported"}
          </Fact>
          <Fact name="Proof">
            {evidence === "digest" && "The policy hash matches"}
            {evidence === "file_name" &&
              "The file name matches. This Box version sends no hash."}
            {!evidence && "None for the current policy"}
          </Fact>
          <Fact name="Mode">
            {run.policy?.enforcement === "log_only" ? "Log only" : "Enforce"}
          </Fact>
          <Fact name="Decisions">
            <span className="tabular-nums">
              {run.permits} permitted, {run.denies} denied
            </span>
          </Fact>
          <Fact name="Last record">{ageOf(run.lastSeenAt, view.now)}</Fact>
          <Fact name="Box ID">
            <span className="font-mono text-xs">{run.boxName}</span>
          </Fact>
          <Fact name="Run">
            <span className="font-mono text-xs">{run.runId}</span>
          </Fact>
        </Facts>
        <section>
          <h3 className="mb-2 text-sm font-medium">Recent decisions</h3>
          <DecisionList decisions={recent} now={view.now} onSelect={onSelect} />
        </section>
      </div>
    </>
  )
}

function DestinationDetail({
  view,
  id,
  onSelect,
}: {
  view: FleetView
  id: string
  onSelect: Props["onSelect"]
}) {
  const [busy, setBusy] = useState(false)
  const destination = destinationsOf(view).find((d) => d.service.id === id)
  const service = destination?.service ?? serviceById(id)
  const blocked = destination?.blocked ?? false
  const blockable = service.domains.every(isBlockableHost)
  const recent = view.decisions
    .filter((d) => d.host && serviceOf(d.host).id === id && destinationIdOf(d))
    .slice(-12)
    .reverse()

  async function change() {
    setBusy(true)
    try {
      const revision = await (blocked ? unblockHosts : blockHosts)(
        service.domains
      )
      toast(
        `Policy r${revision.rev} published. ${service.name} is ${blocked ? "no longer blocked" : "blocked"}.`
      )
      onSelect(undefined)
    } catch (error) {
      toast.error((error as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <SheetHeader>
        <SheetTitle className="flex items-center gap-3 text-lg">
          <ServiceLogo service={service} className="size-6" /> {service.name}
        </SheetTitle>
        <SheetDescription>{destination?.hosts.join(", ")}</SheetDescription>
      </SheetHeader>
      <div className="space-y-6 overflow-y-auto px-4 pb-6">
        <div className="space-y-3 rounded-lg border p-4">
          <p className="text-sm">
            {blocked
              ? "Every agent is blocked from this service. If you remove the block, the other rules decide."
              : "A block adds one forbid rule for each domain. A forbid rule overrides every permit."}
          </p>
          <p className="font-mono text-xs text-muted-foreground">
            {service.domains.join(", ")}
          </p>
          <Button
            onClick={change}
            disabled={busy || !blockable}
            variant={blocked ? "secondary" : "default"}
          >
            {blocked ? <Undo2 aria-hidden /> : <Ban aria-hidden />}
            {blocked
              ? "Remove the block"
              : `Block ${service.name} for all agents`}
          </Button>
        </div>
        <section>
          <h3 className="mb-2 text-sm font-medium">Recent decisions</h3>
          <DecisionList decisions={recent} now={view.now} onSelect={onSelect} />
        </section>
      </div>
    </>
  )
}

function DecisionDetail({
  view,
  decision,
  onSelect,
}: {
  view: FleetView
  decision: Decision
  onSelect: Props["onSelect"]
}) {
  const service = serviceById(destinationIdOf(decision) ?? decision.host ?? "")
  return (
    <>
      <SheetHeader>
        <SheetTitle className="flex items-center gap-3 text-lg">
          <ServiceLogo service={service} className="size-6" />
          <span className="min-w-0 break-words">{summaryOf(decision)}</span>
        </SheetTitle>
        <SheetDescription>
          {new Date(decision.at).toLocaleTimeString()}
        </SheetDescription>
      </SheetHeader>
      <div className="space-y-6 overflow-y-auto px-4 pb-6">
        <div className="rounded-lg border p-4">
          <VerdictMark decision={decision} className="font-medium" />
          <p className="mt-1 text-sm text-muted-foreground">
            {CAUSES[decision.cause] ?? decision.reason}
            {!decision.enforced &&
              " The box runs in log-only mode, so the action went ahead."}
          </p>
          {decision.description && (
            <p className="mt-2 text-sm">{decision.description}</p>
          )}
        </div>
        <Facts>
          <Fact name="Rule">
            <span className="font-mono text-xs">{decision.rule}</span>
          </Fact>
          <Fact name="Action">
            <span className="font-mono text-xs">{decision.action}</span>
          </Fact>
          <Fact name="Resource">
            <span className="font-mono text-xs">{decision.resource}</span>
          </Fact>
          {decision.commandArgs && decision.commandArgs.length > 0 && (
            <Fact name="Command">
              <span className="font-mono text-xs">
                {decision.commandArgs.join(" ")}
              </span>
            </Fact>
          )}
        </Facts>
        <div className="flex flex-wrap gap-2">
          {view.runs.has(decision.runId) && (
            <Button
              variant="secondary"
              onClick={() => onSelect({ kind: "box", runId: decision.runId })}
            >
              Open {nameOf(view, decision.boxName)}
            </Button>
          )}
          {decision.host && (
            <Button
              variant="secondary"
              onClick={() =>
                onSelect({
                  kind: "destination",
                  id: serviceOf(decision.host!).id,
                })
              }
            >
              Open {serviceOf(decision.host).name}
            </Button>
          )}
        </div>
      </div>
    </>
  )
}

export function DetailSheet({ view, boxes, selection, onSelect }: Props) {
  const box =
    selection?.kind === "box"
      ? boxes.find(({ run }) => run.runId === selection.runId)
      : undefined
  return (
    <Sheet
      open={selection !== undefined}
      onOpenChange={(open) => !open && onSelect(undefined)}
    >
      <SheetContent className="w-full data-[side=right]:sm:max-w-lg">
        {selection?.kind === "box" && box && (
          <BoxDetail view={view} box={box} onSelect={onSelect} />
        )}
        {selection?.kind === "box" && !box && (
          <SheetHeader>
            <SheetTitle>This run ended</SheetTitle>
            <SheetDescription>
              The hub keeps a run for one minute after it ends.
            </SheetDescription>
          </SheetHeader>
        )}
        {selection?.kind === "destination" && (
          <DestinationDetail
            view={view}
            id={selection.id}
            onSelect={onSelect}
          />
        )}
        {selection?.kind === "decision" && (
          <DecisionDetail
            view={view}
            decision={selection.decision}
            onSelect={onSelect}
          />
        )}
      </SheetContent>
    </Sheet>
  )
}
