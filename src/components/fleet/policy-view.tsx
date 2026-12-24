import { useState } from "react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/textarea"
import { ageOf, type FleetBox } from "@/lib/fleet-model"
import { publishPolicy, type FleetView } from "@/lib/fleet-store"
import { cn } from "@/lib/utils"
import { CoverageMark } from "./marks"

export function PolicyView({
  view,
  boxes,
}: {
  view: FleetView
  boxes: FleetBox[]
}) {
  const [selectedRev, setSelectedRev] = useState<number>()
  const [draft, setDraft] = useState<string>()
  const [busy, setBusy] = useState(false)
  const current = view.revisions.at(-1)
  const shown = view.revisions.find(({ rev }) => rev === selectedRev) ?? current
  if (!current || !shown) return null
  const live = boxes.filter((box) => box.coverage !== "ended")

  async function publish() {
    setBusy(true)
    try {
      const revision = await publishPolicy(draft!, "Edit policy")
      toast(`Policy r${revision.rev} published.`)
      setDraft(undefined)
      setSelectedRev(undefined)
    } catch (error) {
      toast.error((error as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="grid min-h-0 flex-1 gap-6 overflow-auto px-4 py-4 sm:px-6 lg:grid-cols-[220px_1fr_260px]">
      <section aria-label="Revisions">
        <h2 className="mb-2 text-sm font-medium">Revisions</h2>
        <ul className="space-y-1">
          {[...view.revisions].reverse().map((revision) => (
            <li key={revision.rev}>
              <button
                type="button"
                aria-pressed={revision.rev === shown.rev}
                disabled={draft !== undefined}
                onClick={() => setSelectedRev(revision.rev)}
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

      <section aria-label="Policy text" className="flex min-w-0 flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="font-mono text-sm">
            {draft === undefined ? shown.fileName : "Draft of the base policy"}
          </h2>
          {draft === undefined ? (
            <Button variant="secondary" onClick={() => setDraft(shown.base)}>
              {shown.rev === current.rev ? "Edit" : `Start from r${shown.rev}`}
            </Button>
          ) : (
            <span className="flex gap-2">
              <Button variant="ghost" onClick={() => setDraft(undefined)}>
                Discard
              </Button>
              <Button onClick={publish} disabled={busy || !draft.trim()}>
                Publish to all boxes
              </Button>
            </span>
          )}
        </div>
        {draft === undefined ? (
          <pre className="flex-1 overflow-auto rounded-lg border bg-card p-4 font-mono text-xs leading-relaxed">
            {shown.text}
          </pre>
        ) : (
          <>
            <Textarea
              aria-label="Policy text"
              value={draft}
              spellCheck={false}
              onChange={(event) => setDraft(event.target.value)}
              className="min-h-96 flex-1 resize-none font-mono text-xs leading-relaxed md:text-xs"
            />
            <p className="text-sm text-muted-foreground">
              The hub does not check the policy. A box refuses a policy that it
              cannot load. Current host blocks stay in place.
            </p>
          </>
        )}
      </section>

      <section aria-label="Rollout">
        <h2 className="mb-2 text-sm font-medium">Rollout of r{current.rev}</h2>
        <ul className="divide-y rounded-lg border">
          {live.map((box) => (
            <li
              key={box.run.runId}
              className="flex items-center justify-between gap-3 px-3 py-2 text-sm"
            >
              <span className="truncate">{box.run.boxName}</span>
              <CoverageMark
                coverage={box.coverage}
                className="text-xs text-muted-foreground"
              />
            </li>
          ))}
        </ul>
      </section>
    </div>
  )
}
