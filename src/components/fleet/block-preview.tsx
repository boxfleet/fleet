import { Ban } from "lucide-react"
import { useMemo, useState } from "react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import { effectOfBlock, type Flow } from "@/lib/flows"
import { blockHosts } from "@/lib/fleet-store"
import { comparePaths, predict } from "@/shared/attack-paths"
import { parsePolicy } from "@/shared/dogwood"
import { renderPolicy } from "@/shared/policy"
import { TREND_MINUTES } from "@/shared/trend"
import type { Revision } from "@/shared/types"
import { serviceById, ServiceLogo } from "./marks"

const boxCount = (count: number) => `${count} ${count === 1 ? "box" : "boxes"}`

/** The attack paths that the block closes, as this page reads the policy. */
function closedBy(desired: Revision, domains: string[]): string[] {
  const { text, base, blockedHosts, allowedHosts } = desired
  try {
    const next = renderPolicy(base, [...blockedHosts, ...domains], allowedHosts)
    return comparePaths(predict(parsePolicy(text)), predict(parsePolicy(next)))
      .filter(({ before }) => before === "open")
      .map(({ path }) => path.title)
  } catch {
    return []
  }
}

/** Takes the place of the filters while the map shows what a block would stop. */
export function BlockPreview({
  app,
  flows,
  desired,
  onClose,
}: {
  app: string
  flows: Flow[]
  desired: Revision | undefined
  onClose: () => void
}) {
  const [busy, setBusy] = useState(false)
  const service = serviceById(app)
  const closes = useMemo(
    () => (desired ? closedBy(desired, serviceById(app).domains) : []),
    [desired, app]
  )
  const { calls, stopped, continues } = effectOfBlock(flows, app)

  async function block() {
    setBusy(true)
    try {
      const { rev } = await blockHosts(service.domains)
      toast(`Policy r${rev} published. ${service.name} is blocked.`)
      onClose()
    } catch (error) {
      toast.error((error as Error).message)
      setBusy(false)
    }
  }

  return (
    <div
      role="region"
      aria-label={`Preview: block ${service.name}`}
      className="mx-4 mt-2 flex min-h-10 flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border border-stop/60 bg-stop/10 px-3 py-2 sm:mx-6"
    >
      <ServiceLogo service={service} className="size-6 shrink-0" />
      <p className="min-w-60 flex-1 text-sm">
        {calls > 0 ? (
          <>
            <span className="font-semibold">
              A block would have stopped {calls.toLocaleString()}{" "}
              {calls === 1 ? "call" : "calls"} from {boxCount(stopped.length)}
            </span>{" "}
            in the last {TREND_MINUTES} minutes:{" "}
            {stopped.map(({ box }) => box.name).join(", ")}.
          </>
        ) : (
          <span className="font-semibold">
            No box that enforces its policy reached {service.name} in the last{" "}
            {TREND_MINUTES} minutes.
          </span>
        )}
        {closes.length > 0 && (
          <> Predicted attack paths that it closes: {closes.join(", ")}.</>
        )}
        {continues.length > 0 && (
          <span className="text-muted-foreground">
            {" "}
            Log-only mode lets the calls from{" "}
            {continues.map(({ box }) => box.name).join(", ")} continue.
          </span>
        )}
      </p>
      <span className="flex gap-2">
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button onClick={block} disabled={busy}>
          <Ban aria-hidden /> Block {service.name}
        </Button>
      </span>
    </div>
  )
}
