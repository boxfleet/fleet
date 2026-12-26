import { FlaskConical } from "lucide-react"
import { useState } from "react"

import { Button } from "@/components/ui/button"
import { nameOf } from "@/lib/fleet-model"
import { testPolicy, type FleetView } from "@/lib/fleet-store"
import { cn } from "@/lib/utils"
import type { ChangedCase, Impact } from "@/shared/policy-change"
import { serviceOf } from "@/shared/services"
import { ServiceLogo } from "./marks"

type Result = { draft: string } & ({ impact: Impact } | { error: string })

const CHANGES = [
  {
    change: "newly_denied",
    total: "newlyDenied",
    title: "Newly denied",
    tone: "text-stop",
  },
  {
    change: "newly_permitted",
    total: "newlyPermitted",
    title: "Newly permitted",
    tone: "text-wait",
  },
  {
    change: "unknown",
    total: "unknown",
    title: "Unknown",
    tone: "text-muted-foreground",
  },
] as const

/** Which recorded decisions the draft changes, from the policy engine of Box. */
export function PolicyImpact({
  view,
  draft,
}: {
  view: FleetView
  draft: string
}) {
  const [result, setResult] = useState<Result>()
  const [busy, setBusy] = useState(false)

  async function test() {
    setBusy(true)
    try {
      setResult({ draft, impact: await testPolicy(draft) })
    } catch (error) {
      setResult({ draft, error: (error as Error).message })
    } finally {
      setBusy(false)
    }
  }

  const stale = result !== undefined && result.draft !== draft
  return (
    <section
      aria-label="Impact on recorded traffic"
      className="flex min-h-0 flex-col gap-3 lg:overflow-auto"
    >
      <h2 className="text-sm font-medium">Impact on recorded traffic</h2>
      <Button
        variant="secondary"
        onClick={test}
        disabled={busy || !draft.trim()}
      >
        <FlaskConical aria-hidden />
        {busy ? "Testing…" : result ? "Test again" : "Test the draft"}
      </Button>
      {!result && (
        <p className="text-sm text-muted-foreground">
          The policy engine of Box decides each recorded call again, with the
          draft. No call is repeated.
        </p>
      )}
      {stale && (
        <p role="status" className="text-sm text-wait">
          You changed the draft after this test.
        </p>
      )}
      {result && (
        <div className={cn("space-y-4", stale && "opacity-50")}>
          {"error" in result ? (
            <p role="status" className="text-sm whitespace-pre-wrap">
              {result.error}
            </p>
          ) : (
            <ImpactResult view={view} impact={result.impact} />
          )}
        </div>
      )}
    </section>
  )
}

function ImpactResult({ view, impact }: { view: FleetView; impact: Impact }) {
  const { totals, cases, omitted, boxVersion, rev } = impact
  return (
    <>
      <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border bg-border">
        {CHANGES.map(({ total, title, tone }) => (
          <Total
            key={total}
            title={title}
            count={totals[total]}
            tone={totals[total] > 0 ? tone : undefined}
          />
        ))}
        <Total
          title="Unchanged"
          count={totals.stillPermitted + totals.stillDenied}
        />
      </dl>
      <p className="text-xs text-muted-foreground">
        {totals.evaluated.toLocaleString()} of{" "}
        {totals.decisions.toLocaleString()} decisions compared with r{rev}, by
        the engine of Box {boxVersion}.
      </p>
      {CHANGES.map(({ change, title }) => {
        const changed = cases.filter((found) => found.change === change)
        if (changed.length === 0) return null
        return (
          <div key={change}>
            <h3 className="mb-2 text-sm font-medium">{title}</h3>
            <ul className="divide-y rounded-lg border">
              {changed.map((found) => (
                <Case key={found.caseId} view={view} found={found} rev={rev} />
              ))}
            </ul>
          </div>
        )
      })}
      {omitted > 0 && (
        <p className="text-xs text-muted-foreground">
          {omitted.toLocaleString()} more kinds of call are not shown.
        </p>
      )}
      <p className="text-xs text-muted-foreground">
        This covers recorded connections and HTTP requests only. It does not
        cover files, programs or what an agent does after a denial.
      </p>
    </>
  )
}

function Total({
  title,
  count,
  tone,
}: {
  title: string
  count: number
  tone?: string
}) {
  return (
    <div className="flex flex-col-reverse bg-card px-3 py-2">
      <dt className="text-xs text-muted-foreground">{title}</dt>
      <dd className={cn("text-xl font-semibold tabular-nums", tone)}>
        {count.toLocaleString()}
      </dd>
    </div>
  )
}

function reasonOf(
  { change, candidate, unknownBecause = "" }: ChangedCase,
  rev: number
): string {
  if (change === "unknown")
    return `Unknown: ${unknownBecause.replace("the baseline", `r${rev}`).replace("the candidate", "the draft")}`
  const rules = candidate?.rules.join(", ")
  return rules ? `Rule ${rules}` : "No rule permits it"
}

function Case({
  view,
  found,
  rev,
}: {
  view: FleetView
  found: ChangedCase
  rev: number
}) {
  const { host, port, method, path } = found.input
  return (
    <li className="flex items-start gap-2 px-3 py-2 text-sm">
      <ServiceLogo
        service={serviceOf(host)}
        className="mt-0.5 size-4 shrink-0"
      />
      <span className="min-w-0 flex-1">
        <span className="block font-medium break-all">
          {method
            ? `${method} ${host}${path ?? ""}`
            : `Connect to ${host}:${port}`}
        </span>
        <span className="block text-xs break-words text-muted-foreground">
          {reasonOf(found, rev)}
        </span>
        <span className="block text-xs text-muted-foreground">
          {found.boxes.map((box) => nameOf(view, box)).join(", ")}
        </span>
      </span>
      <span className="text-xs text-muted-foreground tabular-nums">
        {found.count.toLocaleString()}×
      </span>
    </li>
  )
}
