import {
  EyeOff,
  FileQuestion,
  Radar,
  Route,
  ShieldAlert,
  Unplug,
  type LucideIcon,
} from "lucide-react"

import { bytesText, isSilent, isWatching, targetOf } from "@/shared/observed"
import { ageOf, nameOf, type FleetBox } from "@/lib/fleet-model"
import type { FleetView } from "@/lib/fleet-store"
import { cn } from "@/lib/utils"
import type { FindingKind, Sensor } from "@/shared/types"

const KINDS: Record<
  FindingKind,
  { title: string; meaning: string; icon: LucideIcon; tone: string }
> = {
  after_denial: {
    title: "Sent after a denial",
    meaning: "Box denied these requests, but the sensor saw data leave.",
    icon: ShieldAlert,
    tone: "text-stop",
  },
  direct: {
    title: "Outside Box",
    meaning:
      "A process other than Box made these connections, so no policy checked them.",
    icon: Route,
    tone: "text-stop",
  },
  blocked_host: {
    title: "Still open to a blocked host",
    meaning:
      "The newest policy blocks these hosts, but the box still permits them. A box loads a policy only when it starts.",
    icon: Unplug,
    tone: "text-wait",
  },
  unrecorded: {
    title: "No decision",
    meaning:
      "Box sent this data, but the hub has no decision that explains it. The box can have no working telemetry, or this can be traffic of Box itself, such as telemetry to another collector.",
    icon: FileQuestion,
    tone: "text-wait",
  },
}

export function ObservedView({
  view,
  boxes,
  onBox,
}: {
  view: FleetView
  boxes: FleetBox[]
  onBox: (runId: string) => void
}) {
  const sensors = [...view.sensors.values()]
  const findings = [...view.findings.values()]
  if (sensors.length === 0) return <NoSensor />
  const live = boxes.filter(({ coverage }) => coverage !== "ended")
  const matched = live.filter(({ run }) => run.network).length
  return (
    <div className="flex-1 space-y-8 overflow-auto px-4 pt-4 pb-8 sm:px-6">
      <Sensors
        sensors={sensors}
        now={view.now}
        matched={matched}
        boxes={live.length}
      />
      {findings.length === 0 && (
        <p className="py-16 text-center text-muted-foreground">
          {!sensors.some((sensor) => isWatching(sensor, view.now))
            ? "No sensor works, so nothing is checked now."
            : matched === 0
              ? "No box is matched to a pod yet, so no decision is checked."
              : "The sensors saw no traffic that differs from what these boxes report."}
        </p>
      )}
      {(Object.keys(KINDS) as FindingKind[]).map((kind) => {
        const rows = findings
          .filter((finding) => finding.kind === kind)
          .sort((a, b) => b.lastAt - a.lastAt)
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
              {rows.map((finding) => {
                const { boxName, network } = finding
                const box = boxes.find(({ run }) => run.boxName === boxName)
                const name = boxName ? nameOf(view, boxName) : "Unknown box"
                return (
                  <li
                    key={finding.id}
                    className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-6 gap-y-1 px-4 py-2.5 md:grid-cols-[minmax(0,5fr)_minmax(0,4fr)_56px_80px_72px]"
                  >
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium">
                        {targetOf(finding)}
                      </p>
                      <p className="truncate font-mono text-xs text-muted-foreground">
                        {finding.binary}
                      </p>
                      {finding.declared && (
                        <p className="text-xs text-muted-foreground">
                          Box reported a tool that runs outside its gateway.
                        </p>
                      )}
                    </div>
                    <div className="min-w-0 max-md:order-last max-md:col-span-2">
                      {box ? (
                        <button
                          type="button"
                          onClick={() => onBox(box.run.runId)}
                          className="block max-w-full truncate rounded text-sm underline-offset-4 hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                        >
                          {name}
                        </button>
                      ) : (
                        <p className="truncate text-sm">{name}</p>
                      )}
                      <p className="truncate text-xs text-muted-foreground">
                        {network.namespace}/{network.pod}
                      </p>
                    </div>
                    <span className="text-right text-sm font-medium tabular-nums">
                      {finding.count}×
                    </span>
                    <span className="text-right text-sm tabular-nums max-md:hidden">
                      {bytesText(finding.bytesSent)}
                    </span>
                    <span className="text-right text-xs text-muted-foreground tabular-nums max-md:hidden">
                      {ageOf(finding.lastAt, view.now)}
                    </span>
                  </li>
                )
              })}
            </ul>
          </section>
        )
      })}
      <p className="text-xs text-muted-foreground">
        A sensor sees TCP connections, not their content. It misses about the
        first 50 ms of a new pod. A box that it has not matched is not checked
        against its decisions.
      </p>
    </div>
  )
}

function Sensors({
  sensors,
  now,
  matched,
  boxes,
}: {
  sensors: Sensor[]
  now: number
  matched: number
  boxes: number
}) {
  const faulty = sensors.filter((sensor) => !isWatching(sensor, now))
  return (
    <section aria-label="Sensors" className="space-y-2">
      <p className="flex flex-wrap items-center gap-x-2 text-sm tabular-nums">
        <Radar aria-hidden className="size-4 text-muted-foreground" />
        <span>
          {sensors.length - faulty.length} of {sensors.length}{" "}
          {sensors.length === 1 ? "sensor works" : "sensors work"}.
        </span>
        <span className="text-muted-foreground">
          They match {matched} of {boxes} {boxes === 1 ? "box" : "boxes"} to a
          pod.
        </span>
      </p>
      {faulty.length > 0 && (
        <ul className="divide-y rounded-lg border bg-card">
          {faulty.map((sensor) => (
            <li key={sensor.node} className="px-4 py-2.5 text-sm">
              <span className="font-medium">{sensor.node}</span>
              <span className="block text-wait">
                {isSilent(sensor, now)
                  ? `No report since ${ageOf(sensor.lastSeenAt, now)}. Traffic on this node is not checked.`
                  : sensor.problems.join(" ") || "The sensor reports a fault."}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

const NoSensor = () => (
  <div className="grid flex-1 place-items-center px-6">
    <div className="max-w-md space-y-3 text-center">
      <EyeOff aria-hidden className="mx-auto size-6 text-muted-foreground" />
      <h2 className="text-lg font-semibold">No sensor reports to this hub</h2>
      <p className="text-sm text-muted-foreground">
        The hub knows only what Box says about itself. Box Sensor watches the
        network of each node, so the hub can compare the two.
      </p>
    </div>
  </div>
)
