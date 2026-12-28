import { ArrowRight, CircleCheck, CircleX, FlaskConical } from "lucide-react"
import { useDeferredValue, useMemo, useState } from "react"
import { toast } from "sonner"

import { OutcomeChip } from "@/components/attacks/outcome-chip"
import { Button } from "@/components/ui/button"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { compareAttacks } from "@/lib/attack-outcomes"
import { MANAGE } from "@/lib/base"
import {
  agentsText,
  inListOrder,
  isFleetPolicy,
  ownerNote,
} from "@/lib/cluster-policies"
import { ageOf, type FleetBox } from "@/lib/fleet-model"
import type { Flow } from "@/lib/flows"
import { publishPolicy, type FleetView } from "@/lib/fleet-store"
import { cn } from "@/lib/utils"
import { parsePolicy, type Rule } from "@/shared/dogwood"
import { compare } from "@/shared/policy-reading"
import { renderPolicy } from "@/shared/policy"
import { CoverageMark } from "./marks"
import { PolicyCode, PolicyEditor } from "./policy-code"
import { PolicySummary, reachLabel } from "./policy-summary"

type Read = { rules: Rule[] } | { error: string }

function read(text: string): Read {
  try {
    return { rules: parsePolicy(text) }
  } catch (error) {
    return { error: (error as Error).message }
  }
}

export function PolicyView({
  view,
  boxes,
  flows,
  rule,
  onRule,
  onPreview,
  draft,
  onDraft,
  onTest,
}: {
  view: FleetView
  boxes: FleetBox[]
  flows: Flow[]
  /** The rule to show in the source. */
  rule: string | undefined
  onRule: (rule: string | undefined) => void
  onPreview: (app: string) => void
  draft: string | undefined
  onDraft: (draft: string | undefined) => void
  onTest: () => void
}) {
  const [selectedRev, setSelectedRev] = useState<number>()
  const [selectedPolicy, setSelectedPolicy] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [source, setSource] = useState(false)
  const current = view.revisions.at(-1)
  const shown = view.revisions.find(({ rev }) => rev === selectedRev) ?? current
  const policies = useMemo(
    () => inListOrder(view.policies ?? []),
    [view.policies]
  )
  // A draft is always a draft of the fleet policy.
  const other = useMemo(
    () =>
      draft === undefined
        ? policies.find(
            (known) => known.name === selectedPolicy && !isFleetPolicy(known)
          )
        : undefined,
    [draft, policies, selectedPolicy]
  )
  const text = other?.text ?? shown?.text ?? ""
  const policy = useMemo(() => read(text), [text])
  if (!current || !shown) return null
  const live = boxes.filter((box) => box.coverage !== "ended")
  const focus =
    rule !== undefined && "rules" in policy
      ? policy.rules.find(({ id }) => id === rule)
      : undefined
  // A guard only forbids, so a summary of what it allows would show nothing.
  const showsSource =
    source || rule !== undefined || "error" in policy || other?.guard === true
  const rules = MANAGE.find(({ name }) => name === "Rules")

  async function publish() {
    setBusy(true)
    try {
      const revision = await publishPolicy(draft!, "Edit policy")
      toast(`Policy r${revision.rev} published.`)
      onDraft(undefined)
      setSelectedRev(undefined)
    } catch (error) {
      toast.error((error as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="grid min-h-0 flex-1 gap-6 overflow-auto px-4 py-4 sm:px-6 lg:grid-cols-[200px_minmax(0,1fr)_240px] lg:overflow-hidden">
      <div className="space-y-4 lg:overflow-auto">
        {policies.length > 0 && (
          <section aria-label="Policies">
            <h2 className="mb-2 text-sm font-medium">Policies</h2>
            <ul className="space-y-1">
              {policies.map((known) => {
                const isShown = other
                  ? known.name === other.name
                  : isFleetPolicy(known)
                return (
                  <li key={known.name}>
                    <button
                      type="button"
                      aria-pressed={isShown}
                      disabled={draft !== undefined}
                      onClick={() => {
                        setSelectedPolicy(known.name)
                        setSource(false)
                        onRule(undefined)
                      }}
                      className={cn(
                        "w-full rounded-lg px-3 py-2 text-left text-sm focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none enabled:hover:bg-accent",
                        isShown && "bg-secondary"
                      )}
                    >
                      <span className="block truncate font-medium">
                        {known.name}
                      </span>
                      <span className="block text-xs text-muted-foreground">
                        {known.guard ? "Guard" : "Policy"}, {agentsText(known)}
                      </span>
                    </button>
                  </li>
                )
              })}
            </ul>
          </section>
        )}
        {!other && (
          <section aria-label="Revisions">
            <h2 className="mb-2 text-sm font-medium">Revisions</h2>
            <ul className="space-y-1">
              {[...view.revisions].reverse().map((revision) => (
                <li key={revision.rev}>
                  <button
                    type="button"
                    aria-pressed={revision.rev === shown.rev}
                    disabled={draft !== undefined}
                    onClick={() => {
                      setSelectedRev(revision.rev)
                      onRule(undefined)
                    }}
                    className={cn(
                      "w-full rounded-lg px-3 py-2 text-left text-sm focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none enabled:hover:bg-accent",
                      revision.rev === shown.rev && "bg-secondary"
                    )}
                  >
                    <span className="flex justify-between gap-2">
                      <span className="font-medium">r{revision.rev}</span>
                      <span className="text-xs text-muted-foreground">
                        {ageOf(revision.createdAt, view.now)}
                      </span>
                    </span>
                    <span className="line-clamp-2 text-xs text-muted-foreground">
                      {revision.note}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>

      <section
        aria-label="Policy"
        className="flex min-h-0 min-w-0 flex-col gap-3"
      >
        <div className="flex flex-wrap items-center gap-3">
          {draft === undefined && !other?.guard && (
            <ToggleGroup
              aria-label="Show"
              variant="outline"
              spacing={0}
              value={[showsSource ? "source" : "summary"]}
              onValueChange={([value]) => {
                if (!value) return
                setSource(value === "source")
                onRule(undefined)
              }}
            >
              <ToggleGroupItem value="summary" disabled={"error" in policy}>
                Summary
              </ToggleGroupItem>
              <ToggleGroupItem value="source">Source</ToggleGroupItem>
            </ToggleGroup>
          )}
          <h2 className="font-mono text-xs text-muted-foreground">
            {other
              ? other.name
              : draft === undefined
                ? shown.fileName
                : "Draft of the base policy"}
          </h2>
          <span className="ml-auto flex items-center gap-2">
            {other ? (
              <>
                <span className="text-xs text-muted-foreground">
                  {ownerNote(other)}
                </span>
                {rules && !other.fleet && (
                  <Button
                    variant="secondary"
                    render={
                      <a
                        href={`${rules.href}/${encodeURIComponent(other.name)}`}
                      />
                    }
                  >
                    Open in Rules
                  </Button>
                )}
              </>
            ) : draft === undefined ? (
              <>
                {shown.rev === current.rev && (
                  <Button onClick={onTest}>
                    <FlaskConical aria-hidden /> Test a new policy
                  </Button>
                )}
                <Button variant="secondary" onClick={() => onDraft(shown.base)}>
                  {shown.rev === current.rev
                    ? "Edit"
                    : `Start from r${shown.rev}`}
                </Button>
              </>
            ) : (
              <>
                <Button variant="ghost" onClick={() => onDraft(undefined)}>
                  Discard
                </Button>
                <Button
                  variant="secondary"
                  onClick={onTest}
                  disabled={!draft.trim() || draft === current.base}
                  title={
                    draft === current.base ? "Change a rule first" : undefined
                  }
                >
                  <FlaskConical aria-hidden /> Test on real calls
                </Button>
                <Button onClick={publish} disabled={busy || !draft.trim()}>
                  Publish to all boxes
                </Button>
              </>
            )}
          </span>
        </div>
        {draft !== undefined ? (
          <>
            <PolicyEditor value={draft} onChange={onDraft} />
            <DraftCheck draft={draft} current={current} />
          </>
        ) : showsSource ? (
          <>
            {"error" in policy && (
              <p className="text-sm text-stop">
                This page cannot read the policy: {policy.error}
              </p>
            )}
            <PolicyCode text={text} focus={focus} />
          </>
        ) : (
          "rules" in policy && (
            <PolicySummary
              rules={policy.rules}
              hits={view.ruleHits}
              usage={
                !other && shown.rev === current.rev
                  ? { flows, onPreview }
                  : undefined
              }
              onRule={onRule}
            />
          )
        )}
      </section>

      {other ? (
        <section aria-label="Agents" className="lg:overflow-auto">
          <h2 className="mb-2 text-sm font-medium">Loaded by</h2>
          {other.agents.length === 0 ? (
            <p className="text-sm text-muted-foreground">No agent loaded it.</p>
          ) : (
            <ul className="divide-y rounded-lg border">
              {other.agents.map(({ namespace, name }) => (
                <li
                  key={`${namespace}/${name}`}
                  className="flex items-center justify-between gap-3 px-3 py-2 text-sm"
                >
                  <span className="truncate">{name}</span>
                  <span className="text-xs text-muted-foreground">
                    {namespace}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>
      ) : (
        <section aria-label="Rollout" className="lg:overflow-auto">
          <h2 className="mb-2 text-sm font-medium">
            Rollout of r{current.rev}
          </h2>
          <ul className="divide-y rounded-lg border">
            {live.map((box) => (
              <li
                key={box.run.runId}
                className="flex items-center justify-between gap-3 px-3 py-2 text-sm"
              >
                <span className="truncate">{box.name}</span>
                <CoverageMark
                  coverage={box.coverage}
                  className="text-xs text-muted-foreground"
                />
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  )
}

/** What the draft changes, as this page reads it. Box has the last word. */
function DraftCheck({
  draft,
  current,
}: {
  draft: string
  current: { text: string; blockedHosts: string[]; allowedHosts: string[] }
}) {
  const settled = useDeferredValue(draft)
  const after = useMemo(
    () =>
      read(renderPolicy(settled, current.blockedHosts, current.allowedHosts)),
    [settled, current]
  )
  if ("error" in after) {
    return (
      <p role="status" className="flex items-start gap-2 text-sm">
        <CircleX aria-hidden className="mt-0.5 size-4 shrink-0 text-stop" />
        {after.error}
      </p>
    )
  }
  const before = read(current.text)
  const changes = "rules" in before ? compare(before.rules, after.rules) : []
  const attacks =
    "rules" in before ? compareAttacks(before.rules, after.rules) : []
  return (
    <div role="status" className="space-y-2 text-sm">
      <p className="flex items-start gap-2">
        <CircleCheck aria-hidden className="mt-0.5 size-4 shrink-0 text-good" />
        {changes.length === 0
          ? "The draft parses. It does not change which hosts agents reach."
          : "The draft parses. It changes these hosts:"}
      </p>
      {changes.length > 0 && (
        <ul className="flex max-h-24 flex-wrap gap-2 overflow-auto">
          {changes.map((change) => (
            <li
              key={change.host}
              className="flex items-center gap-2 rounded-md border px-2 py-1 text-xs"
            >
              <span className="font-medium">{change.host}</span>
              <span className="text-muted-foreground">
                {reachLabel(change.before)}
              </span>
              <ArrowRight aria-hidden className="size-3" />
              <span
                className={
                  change.after === "allowed" ? "text-good" : "text-stop"
                }
              >
                {reachLabel(change.after)}
              </span>
            </li>
          ))}
        </ul>
      )}
      {attacks.length > 0 && (
        <>
          <p>It changes these attacks, as this page predicts:</p>
          <ul className="flex max-h-32 flex-wrap gap-2 overflow-auto">
            {attacks.map(({ attack, before, after }) => (
              <li
                key={attack.id}
                className="flex items-center gap-2 rounded-md border px-2 py-1 text-xs"
              >
                <span className="font-medium">{attack.name}</span>
                {before.state === after.state ? (
                  <span className="text-muted-foreground">
                    open ways out: {before.openExits}
                    <ArrowRight
                      aria-label="to"
                      className="mx-1 inline size-3"
                    />
                    {after.openExits}
                  </span>
                ) : (
                  <>
                    <OutcomeChip state={before.state} isTested={false} />
                    <ArrowRight aria-hidden className="size-3" />
                    <OutcomeChip state={after.state} isTested={false} />
                  </>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
      <p className="text-muted-foreground">
        Hosts that you blocked or allowed from the map stay in place. A box
        still refuses a policy that it cannot load.
      </p>
    </div>
  )
}
