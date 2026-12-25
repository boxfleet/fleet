import { EyeOff, History, Radar } from "lucide-react"
import type { ReactNode } from "react"

import { bytesText, isSilent, isWatching, targetOf } from "@/shared/observed"
import { Button } from "@/components/ui/button"
import { isCurrent, programStateOf, type ProgramState } from "@/lib/evidence"
import { ageOf, desiredOf, nameOf, type FleetBox } from "@/lib/fleet-model"
import type { FleetView } from "@/lib/fleet-store"
import { cn } from "@/lib/utils"
import { serviceOf } from "@/shared/services"
import type { Finding, FindingKind, Sensor } from "@/shared/types"
import { KINDS } from "./finding-kinds"
import { ProgramBlock } from "./program-block"

export function ObservedView({
  view,
  boxes,
  onBox,
  onApp,
}: {
  view: FleetView
  boxes: FleetBox[]
  onBox: (runId: string) => void
  onApp: (id: string) => void
}) {
  const sensors = [...view.sensors.values()]
  const findings = [...view.findings.values()]
  if (sensors.length === 0) return <NoSensor />
  const current = findings.filter((finding) => isCurrent(finding, view, boxes))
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
      {current.length === 0 && (
        <p className="py-16 text-center text-muted-foreground">
          {!sensors.some((sensor) => isWatching(sensor, view.now))
            ? "No sensor works, so nothing is checked now."
            : matched === 0
              ? "No box is matched to a pod yet, so no decision is checked."
              : "The sensors see no traffic that differs from what these boxes report."}
        </p>
      )}
      {(Object.keys(KINDS) as FindingKind[]).map((kind) => {
        const { title, meaning, icon: Icon, tone } = KINDS[kind]
        return (
          <Findings
            key={kind}
            title={title}
            meaning={meaning}
            icon={<Icon aria-hidden className={cn("size-4", tone)} />}
            findings={current.filter((finding) => finding.kind === kind)}
            {...{ view, boxes, onBox, onApp }}
          />
        )
      })}
      <Findings
        title="Earlier"
        meaning="These boxes ended, loaded the block, or sent nothing like this for some time."
        icon={<History aria-hidden className="size-4 text-muted-foreground" />}
        findings={findings.filter((finding) => !current.includes(finding))}
        isEarlier
        {...{ view, boxes, onBox, onApp }}
      />
      <p className="text-xs text-muted-foreground">
        A sensor sees TCP connections, not their content. It misses about the
        first 50 ms of a new pod. A box that it has not matched is not checked
        against its decisions.
      </p>
    </div>
  )
}

function noteOf(
  state: ProgramState,
  { declared }: Finding,
  isEarlier: boolean | undefined
): string | undefined {
  if (state.kind === "blocked") {
    if (isEarlier) return "Blocked in the policy."
    return state.loaded
      ? "The box loaded the block, but the program still connects."
      : "Blocked in the policy. Restart the box to load it."
  }
  if (isEarlier) return undefined
  if (state.kind === "not_started_by_box")
    return "Box did not report that it started this program, so a policy may not stop it."
  return declared
    ? "Box started this tool, and its settings let it connect directly."
    : undefined
}

function Findings({
  title,
  meaning,
  icon,
  findings,
  isEarlier,
  view,
  boxes,
  onBox,
  onApp,
}: {
  title: string
  meaning: string
  icon: ReactNode
  findings: Finding[]
  isEarlier?: boolean
  view: FleetView
  boxes: FleetBox[]
  onBox: (runId: string) => void
  onApp: (id: string) => void
}) {
  if (findings.length === 0) return null
  const base = desiredOf(view)?.base ?? ""
  return (
    <section aria-label={title}>
      <h2 className="flex items-center gap-2 text-base font-semibold">
        {icon}
        {title}
      </h2>
      <p className="mb-3 text-sm text-muted-foreground">{meaning}</p>
      <ul className="divide-y rounded-lg border bg-card">
        {[...findings]
          .sort((a, b) => b.lastAt - a.lastAt)
          .map((finding) => {
            const { boxName, network } = finding
            const box = boxes.find(({ run }) => run.boxName === boxName)
            const name = boxName ? nameOf(view, boxName) : "Unknown box"
            const program =
              finding.kind === "direct"
                ? programStateOf(finding, view, boxes)
                : undefined
            const note = program && noteOf(program, finding, isEarlier)
            return (
              <li
                key={finding.id}
                className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-6 gap-y-1 px-4 py-2.5 md:grid-cols-[minmax(0,5fr)_minmax(0,4fr)_56px_72px_64px_136px]"
              >
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium">
                    {targetOf(finding)}
                  </p>
                  <p className="truncate font-mono text-xs text-muted-foreground">
                    {finding.binary}
                  </p>
                  {isEarlier && (
                    <p className="text-xs text-muted-foreground">
                      {KINDS[finding.kind].title}
                    </p>
                  )}
                  {note && (
                    <p className="text-xs text-muted-foreground">{note}</p>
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
                <div className="contents max-md:*:order-last md:*:justify-self-end">
                  {program?.kind === "open" && !isEarlier && (
                    <ProgramBlock
                      program={program.program}
                      base={base}
                      isBlocked={false}
                    />
                  )}
                  {program?.kind === "blocked" && program.removable && (
                    <ProgramBlock
                      program={program.program}
                      base={base}
                      isBlocked
                    />
                  )}
                  {finding.kind === "blocked_host" &&
                    finding.host &&
                    !isEarlier && (
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={() => onApp(serviceOf(finding.host!).id)}
                      >
                        Show the block
                      </Button>
                    )}
                </div>
              </li>
            )
          })}
      </ul>
    </section>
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
