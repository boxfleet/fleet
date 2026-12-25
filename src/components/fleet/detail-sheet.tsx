import { Ban, CircleCheck, Undo2 } from "lucide-react"
import { useMemo, useState, type ReactNode } from "react"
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
import {
  allowHosts,
  disallowHosts,
  unblockHosts,
  type FleetView,
} from "@/lib/fleet-store"
import { effectOf, findingsOfRun } from "@/lib/evidence"
import type { PathRow } from "@/lib/box-paths"
import { evidenceOf } from "@/shared/coverage"
import { parsePolicy, type Rule } from "@/shared/dogwood"
import { bytesText, proofOf, targetOf } from "@/shared/observed"
import { reachOf, sentenceOf } from "@/shared/policy-reading"
import { isBlockableHost } from "@/shared/policy"
import { AGENTS, serviceOf } from "@/shared/services"
import { cn } from "@/lib/utils"
import type { Decision } from "@/shared/types"
import { BlockReach } from "./block-reach"
import { KINDS } from "./finding-kinds"
import {
  AgentLogo,
  CoverageMark,
  serviceById,
  ServiceLogo,
  VerdictMark,
} from "./marks"
import { BoxPathList, PathDetail } from "./path-detail"

export type Selection =
  | { kind: "box"; runId: string }
  | { kind: "destination"; id: string }
  | { kind: "decision"; decision: Decision }
  | { kind: "path"; id: string }

interface Props {
  view: FleetView
  boxes: FleetBox[]
  paths: PathRow[]
  selection: Selection | undefined
  onSelect: (selection: Selection | undefined) => void
  onPreview: (app: string) => void
  onRule: (rule: string) => void
}

/** `undefined` when this page cannot parse the current policy. */
function useRules(view: FleetView): Rule[] | undefined {
  const text = desiredOf(view)?.text
  return useMemo(() => {
    try {
      return text === undefined ? undefined : parsePolicy(text)
    } catch {
      return undefined
    }
  }, [text])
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
  const findings = findingsOfRun(view, run)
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
          {view.sensors.size > 0 && (
            <Fact name="Network sensor">
              {run.network
                ? `Sees pod ${run.network.namespace}/${run.network.pod}`
                : "Has not matched this box, so only Box reports on it"}
            </Fact>
          )}
          <Fact name="Last record">{ageOf(run.lastSeenAt, view.now)}</Fact>
          <Fact name="Box ID">
            <span className="font-mono text-xs">{run.boxName}</span>
          </Fact>
          <Fact name="Run">
            <span className="font-mono text-xs">{run.runId}</span>
          </Fact>
        </Facts>
        {findings.length > 0 && (
          <section>
            <h3 className="mb-2 text-sm font-medium">Seen by the sensor</h3>
            <ul className="divide-y rounded-lg border">
              {findings.map((finding) => {
                const { title, icon: Icon, tone } = KINDS[finding.kind]
                return (
                  <li
                    key={finding.id}
                    className="flex items-start gap-3 px-3 py-2 text-sm"
                  >
                    <Icon
                      aria-hidden
                      className={cn("mt-0.5 size-4 shrink-0", tone)}
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate">
                        {targetOf(finding)}
                      </span>
                      <span className="block truncate text-xs text-muted-foreground">
                        {title}, {finding.binary}
                      </span>
                    </span>
                    <span className="text-right text-xs tabular-nums">
                      {finding.count}×
                      <span className="block text-muted-foreground">
                        {bytesText(finding.bytesSent)}
                      </span>
                    </span>
                  </li>
                )
              })}
            </ul>
          </section>
        )}
        <BoxPathList
          run={run}
          revisions={view.revisions}
          onPath={(id) => onSelect({ kind: "path", id })}
        />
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
  boxes,
  id,
  onSelect,
  onPreview,
}: {
  view: FleetView
  boxes: FleetBox[]
  id: string
  onSelect: Props["onSelect"]
  onPreview: Props["onPreview"]
}) {
  const [busy, setBusy] = useState(false)
  const destination = destinationsOf(view).find((d) => d.service.id === id)
  const service = destination?.service ?? serviceById(id)
  const effect = effectOf(view, boxes, service)
  const blocked = destination?.blocked ?? !!effect
  const blockable = service.domains.every(isBlockableHost)
  const rules = useRules(view)
  const hosts = destination?.hosts ?? []
  const allowed = hosts.filter((host) =>
    desiredOf(view)?.allowedHosts.includes(host)
  )
  const refused = rules
    ? hosts.filter(
        (host) =>
          isBlockableHost(host) && reachOf(rules, host).reach === "denied"
      )
    : []
  const recent = view.decisions
    .filter((d) => d.host && serviceOf(d.host).id === id && destinationIdOf(d))
    .slice(-12)
    .reverse()

  async function change(
    send: typeof allowHosts,
    names: string[],
    result: string
  ) {
    setBusy(true)
    try {
      const revision = await send(names)
      toast(`Policy r${revision.rev} published. ${result}`)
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
        {effect && effect.boxes.length > 0 && (
          <BlockReach
            effect={effect}
            now={view.now}
            onBox={(runId) => onSelect({ kind: "box", runId })}
          />
        )}
        {!blocked && refused.length > 0 && (
          <Choice
            text="No rule permits this, so Box denies it. Allow it only if the agents need it for their work."
            hosts={refused}
          >
            <Button
              disabled={busy}
              onClick={() =>
                change(
                  allowHosts,
                  refused,
                  `Agents can reach ${refused.join(", ")}.`
                )
              }
            >
              <CircleCheck aria-hidden /> Allow for all agents
            </Button>
          </Choice>
        )}
        {!blocked && allowed.length > 0 && (
          <Choice
            text="You allowed this for every agent. If you stop, the other rules decide."
            hosts={allowed}
          >
            <Button
              variant="secondary"
              disabled={busy}
              onClick={() =>
                change(
                  disallowHosts,
                  allowed,
                  `The other rules decide on ${allowed.join(", ")}.`
                )
              }
            >
              <Undo2 aria-hidden /> Stop allowing
            </Button>
          </Choice>
        )}
        {blocked ? (
          <Choice
            text="Every agent is blocked from this service. If you remove the block, the other rules decide."
            hosts={service.domains}
          >
            <Button
              variant="secondary"
              disabled={busy}
              onClick={() =>
                change(
                  unblockHosts,
                  service.domains,
                  `${service.name} is no longer blocked.`
                )
              }
            >
              <Undo2 aria-hidden /> Remove the block
            </Button>
          </Choice>
        ) : (
          <Choice
            text="A block adds one forbid rule for each domain. A forbid rule overrides every permit."
            hosts={service.domains}
          >
            <Button
              variant={refused.length > 0 ? "secondary" : "default"}
              disabled={busy || !blockable}
              onClick={() => onPreview(id)}
            >
              <Ban aria-hidden /> Preview a block
            </Button>
          </Choice>
        )}
        <section>
          <h3 className="mb-2 text-sm font-medium">Recent decisions</h3>
          <DecisionList decisions={recent} now={view.now} onSelect={onSelect} />
        </section>
      </div>
    </>
  )
}

const Choice = ({
  text,
  hosts,
  children,
}: {
  text: string
  hosts: string[]
  children: ReactNode
}) => (
  <div className="space-y-3 rounded-lg border p-4">
    <p className="text-sm">{text}</p>
    <p className="font-mono text-xs text-muted-foreground">
      {hosts.join(", ")}
    </p>
    {children}
  </div>
)

function DecisionDetail({
  view,
  decision,
  onSelect,
  onRule,
}: {
  view: FleetView
  decision: Decision
  onSelect: Props["onSelect"]
  onRule: Props["onRule"]
}) {
  const rule = useRules(view)?.find(({ id }) => id === decision.rule)
  const sentence = rule && sentenceOf(rule)
  const service = serviceById(destinationIdOf(decision) ?? decision.host ?? "")
  const denial = [...view.denials.values()].find(
    ({ latest }) => latest.id === decision.id
  )
  const proof = denial?.proof && proofOf(denial.proof)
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
          {!decision.description && sentence && (
            <p className="mt-2 text-sm">{sentence}</p>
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
          {proof && (
            <Fact name="Network sensor">
              {proof.text}
              <span className="block text-xs text-muted-foreground">
                {proof.note && `${proof.note}. `}This covers each repeat of the
                action.
              </span>
            </Fact>
          )}
          {decision.commandArgs && decision.commandArgs.length > 0 && (
            <Fact name="Command">
              <span className="font-mono text-xs">
                {decision.commandArgs.join(" ")}
              </span>
            </Fact>
          )}
        </Facts>
        <div className="flex flex-wrap gap-2">
          {rule && (
            <Button variant="secondary" onClick={() => onRule(rule.id)}>
              Show the rule
            </Button>
          )}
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

export function DetailSheet({
  view,
  boxes,
  paths,
  selection,
  onSelect,
  onPreview,
  onRule,
}: Props) {
  const box =
    selection?.kind === "box"
      ? boxes.find(({ run }) => run.runId === selection.runId)
      : undefined
  const currentRules = useRules(view)
  const path =
    selection?.kind === "path"
      ? paths.find((row) => row.path.id === selection.id)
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
            boxes={boxes}
            id={selection.id}
            onSelect={onSelect}
            onPreview={onPreview}
          />
        )}
        {selection?.kind === "path" && path && (
          <PathDetail
            row={path}
            currentRules={currentRules}
            onBox={(runId) => onSelect({ kind: "box", runId })}
            onRule={onRule}
            onPreview={onPreview}
          />
        )}
        {selection?.kind === "path" && !path && (
          <SheetHeader>
            <SheetTitle>No box has this path now</SheetTitle>
            <SheetDescription>
              The policy that each box loaded no longer names this site.
            </SheetDescription>
          </SheetHeader>
        )}
        {selection?.kind === "decision" && (
          <DecisionDetail
            view={view}
            decision={selection.decision}
            onSelect={onSelect}
            onRule={onRule}
          />
        )}
      </SheetContent>
    </Sheet>
  )
}
