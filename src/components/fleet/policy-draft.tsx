import { TriangleAlert } from "lucide-react"
import { useEffect, useState, type ReactNode } from "react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import { desiredOf, nameOf } from "@/lib/fleet-model"
import { draftFromUse, type FleetView } from "@/lib/fleet-store"
import { cn } from "@/lib/utils"
import {
  periodText,
  requestsOf,
  type Dependency,
  type PolicyDraft,
} from "@/shared/policy-change"
import { serviceOf } from "@/shared/services"
import { ServiceLogo } from "./marks"

const boxText = (view: FleetView, boxes: string[]) =>
  boxes.map((box) => nameOf(view, box)).join(", ")

/** Lets a person choose which recorded destinations a narrower policy keeps. */
export function DraftFromUse({
  view,
  onUse,
  onClose,
}: {
  view: FleetView
  onUse: (base: string) => void
  onClose: () => void
}) {
  const [found, setFound] = useState<PolicyDraft>()
  const [problem, setProblem] = useState<string>()
  const [leaveOut, setLeaveOut] = useState<string[]>([])
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let open = true
    draftFromUse([]).then(
      (draft) => open && setFound(draft),
      (error: Error) => open && setProblem(error.message)
    )
    return () => void (open = false)
  }, [])

  async function use() {
    setBusy(true)
    try {
      const { base, problem } = await draftFromUse(leaveOut)
      if (problem) toast.error(problem)
      else onUse(base)
    } catch (error) {
      toast.error((error as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const report = found?.report
  const inGroup = (review: Dependency["review"]) =>
    report?.dependencies.filter((found) => found.review === review) ?? []
  const allowed = inGroup("allow")
  const current = desiredOf(view)
  const blockedNow = (host: string) =>
    current?.blockedHosts.some(
      (blocked) => host === blocked || host.endsWith(`.${blocked}`)
    )
  const kept = allowed.filter(({ host }) => !leaveOut.includes(host))
  const native = report?.outside.find(
    ({ action }) => action === "egress:native"
  )
  const blocker = problem ?? found?.problem

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="text-sm font-medium">Draft from recorded use</h2>
        <span className="ml-auto flex gap-2">
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            onClick={use}
            disabled={busy || !!blocker || kept.length === 0}
          >
            Create the draft
          </Button>
        </span>
      </div>
      {!report && !problem && (
        <p role="status" className="text-sm text-muted-foreground">
          Reading the recorded decisions…
        </p>
      )}
      {blocker && (
        <p role="status" className="flex items-start gap-2 text-sm">
          <TriangleAlert
            aria-hidden
            className="mt-0.5 size-4 shrink-0 text-wait"
          />
          {blocker}
        </p>
      )}
      {report && (
        <div className="min-h-0 flex-1 space-y-6 overflow-auto pb-4">
          <p className="max-w-prose text-sm text-muted-foreground">
            {report.decisions.toLocaleString()} decisions of{" "}
            {report.boxes.length} {report.boxes.length === 1 ? "box" : "boxes"}{" "}
            over {periodText(report)}. The draft keeps every rule of the policy
            and denies what is not selected here. It denies work that the agents
            did not do in this period.
          </p>
          <Group
            title="Keep in the policy"
            meaning="A hijacked agent leaves the same records, so select only what the agents need."
          >
            {allowed.map((dependency) => (
              <li key={`${dependency.host}:${dependency.port}`}>
                <label className="flex cursor-pointer items-center gap-3 px-3 py-2 hover:bg-accent/50">
                  <input
                    type="checkbox"
                    className="size-4 accent-primary"
                    checked={!leaveOut.includes(dependency.host)}
                    onChange={({ target }) =>
                      setLeaveOut((hosts) =>
                        target.checked
                          ? hosts.filter((host) => host !== dependency.host)
                          : [...hosts, dependency.host]
                      )
                    }
                  />
                  <Target
                    dependency={dependency}
                    boxes={boxText(view, dependency.boxes)}
                    reason={
                      blockedNow(dependency.host)
                        ? `r${current!.rev} blocks this host, so it stays blocked. An earlier policy permitted it.`
                        : undefined
                    }
                  />
                </label>
              </li>
            ))}
          </Group>
          {(
            [
              ["investigate", "Look at these first"],
              ["keep_blocked", "Blocked now"],
            ] as const
          ).map(([review, title]) => (
            <Group key={review} title={title} meaning="Not in the draft.">
              {inGroup(review).map((dependency) => (
                <li
                  key={`${dependency.host}:${dependency.port}`}
                  className="flex items-center gap-3 px-3 py-2"
                >
                  <Target
                    dependency={dependency}
                    boxes={boxText(view, dependency.boxes)}
                    reason={
                      review === "investigate" ? dependency.reason : undefined
                    }
                  />
                </li>
              ))}
            </Group>
          ))}
          <Group
            title="Seen only on the network"
            meaning="Box made no decision about this traffic, so no policy rule covers it."
          >
            {report.traffic.map(({ kind, address, port, binary, count }) => (
              <li
                key={`${kind} ${binary} ${address} ${port}`}
                className="flex justify-between gap-3 px-3 py-2 text-sm"
              >
                <span className="min-w-0 truncate font-mono text-xs">
                  {binary || "unknown program"} → {address}:{port}
                </span>
                <span className="text-muted-foreground tabular-nums">
                  {count}×
                </span>
              </li>
            ))}
          </Group>
          {native && (
            <p className="flex items-start gap-2 text-sm">
              <TriangleAlert
                aria-hidden
                className="mt-0.5 size-4 shrink-0 text-wait"
              />
              Box started a tool with direct network access {native.count}{" "}
              {native.count === 1 ? "time" : "times"}. This draft does not limit
              its traffic.
            </p>
          )}
        </div>
      )}
    </div>
  )
}

function Group({
  title,
  meaning,
  children,
}: {
  title: string
  meaning: string
  children: ReactNode[]
}) {
  if (children.length === 0) return null
  return (
    <section>
      <h3 className="text-sm font-medium">{title}</h3>
      <p className="mb-2 text-xs text-muted-foreground">{meaning}</p>
      <ul className="divide-y rounded-lg border">{children}</ul>
    </section>
  )
}

function Target({
  dependency,
  boxes,
  reason,
}: {
  dependency: Dependency
  boxes: string
  reason?: string
}) {
  const { host, port, methods } = dependency
  const { permitted, denied } = requestsOf(dependency)
  return (
    <>
      <ServiceLogo service={serviceOf(host)} className="size-5 shrink-0" />
      <span className="min-w-0 flex-1 text-sm">
        <span className="font-medium break-all">{host}</span>
        <span className="text-muted-foreground">:{port}</span>
        <span className="block truncate text-xs text-muted-foreground">
          {reason ?? boxes}
        </span>
      </span>
      <span className="flex flex-wrap justify-end gap-1">
        {methods.map(({ method, permitted }) => (
          <span
            key={method}
            title={permitted === 0 ? "Denied" : undefined}
            className={cn(
              "rounded border px-1.5 font-mono text-xs",
              permitted === 0 && "border-stop/50 text-stop line-through"
            )}
          >
            {method || "?"}
          </span>
        ))}
      </span>
      <span className="w-24 text-right text-xs text-muted-foreground tabular-nums">
        {permitted > 0 && <span className="block">{permitted} permitted</span>}
        {denied > 0 && <span className="block">{denied} denied</span>}
      </span>
    </>
  )
}
