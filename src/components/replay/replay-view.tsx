import { Box, Map as MapIcon, TriangleAlert } from "lucide-react"
import { AnimatePresence, motion, useReducedMotion } from "motion/react"
import {
  lazy,
  Suspense,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react"

import { SceneBoundary } from "@/components/fleet/scene-boundary"
import { serviceById } from "@/components/fleet/marks"
import { Button } from "@/components/ui/button"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { MANAGE } from "@/lib/base"
import { testable } from "@/lib/cluster-policies"
import { NO_FILTER } from "@/lib/filter"
import { desiredOf, nameOf, type FleetBox } from "@/lib/fleet-model"
import { draftFromUse, replayPolicy, type FleetView } from "@/lib/fleet-store"
import type { Flow } from "@/lib/flows"
import { ReplayPlayer, type Playback } from "@/lib/replay-player"
import { newestOf, replaceTraffic } from "@/lib/story"
import { cn } from "@/lib/utils"
import { parsePolicy } from "@/shared/dogwood"
import { renderPolicy } from "@/shared/policy"
import type { UsedHost } from "@/shared/policy-change"
import {
  callsOf,
  decisionOf,
  spanText,
  unusedDoors,
  type ReplayCall,
} from "@/shared/replay"
import { serviceOf } from "@/shared/services"
import { ReplayDock } from "./replay-dock"
import { ReplayStage, type AppSwitch, type ReplayBox } from "./replay-stage"
import { ReplayVerdict } from "./replay-verdict"

const FleetScene = lazy(() => import("@/components/scene/fleet-scene"))

type Mode = "used" | "draft"

/** No BoxPolicy can have this name, because a Kubernetes name has no capital and no space. */
const FLEET_POLICY = "Fleet policy"

interface Run {
  base: string
  rev: number
  calls: ReplayCall[]
  boxNames: string[]
  untested: string[]
  player: ReplayPlayer
}

const IDLE: Playback = { played: 0, isPlaying: false, isOver: false }
const NO_CALLS: ReplayCall[] = []

function doorsOf(before: string, after: string, calls: ReplayCall[]) {
  try {
    return unusedDoors(parsePolicy(before), parsePolicy(after), calls)
  } catch {
    return []
  }
}

export function ReplayView({
  view,
  boxes,
  draft,
  scene,
  onScene,
  onUse,
  onEdit,
  onBox,
  onApp,
}: {
  view: FleetView
  boxes: FleetBox[]
  /** The policy text that a person edits in the Policy tab. */
  draft: string | undefined
  scene: boolean
  onScene: (scene: boolean) => void
  onUse: (base: string) => void
  onEdit: () => void
  onBox: (runId: string) => void
  onApp: (id: string) => void
}) {
  const [chosenMode, setMode] = useState<Mode>(
    draft === undefined ? "used" : "draft"
  )
  const [chosenPolicy, setPolicy] = useState<string>()
  const others = useMemo(() => testable(view.policies ?? []), [view.policies])
  const other = useMemo(
    () => others.find(({ name }) => name === chosenPolicy),
    [others, chosenPolicy]
  )
  // A draft from the Policy tab is always a draft of the fleet policy.
  const mode = other ? "used" : chosenMode
  const otherName = other?.name
  const [cut, setCut] = useState<string[]>([])
  const [used, setUsed] = useState<UsedHost[]>([])
  const [run, setRun] = useState<Run>()
  const [problem, setProblem] = useState<string>()
  const still = useReducedMotion() ?? false
  const current = desiredOf(view)

  useEffect(() => {
    let isWanted = true
    async function load() {
      let base = draft ?? ""
      if (mode === "used") {
        const answer = await draftFromUse(cut, otherName)
        if (!isWanted) return
        setUsed(answer.report.dependencies)
        if (answer.problem) throw new Error(answer.problem)
        base = answer.base
      }
      const replay = await replayPolicy(base, otherName)
      if (!isWanted) return
      const calls = callsOf(replay)
      setRun({
        base,
        calls,
        rev: replay.rev,
        boxNames: replay.boxes,
        untested: replay.untested ?? [],
        player: new ReplayPlayer(calls),
      })
      setProblem(undefined)
    }
    load().catch((error: Error) => {
      if (!isWanted) return
      setRun(undefined)
      setProblem(error.message)
    })
    return () => void (isWanted = false)
  }, [mode, cut, draft, otherName])

  const player = run?.player
  const calls = run?.calls ?? NO_CALLS
  const playback = useSyncExternalStore(
    player?.subscribe ?? (() => () => {}),
    player?.playback ?? (() => IDLE)
  )
  useEffect(() => player?.run(still), [player, still])

  useEffect(() => {
    if (!player) return
    const control = (event: KeyboardEvent) => {
      const isOnControl =
        event.target instanceof Element &&
        event.target.closest("button, a, input, textarea, [role=dialog]")
      if (event.key !== " " || isOnControl) return
      player.toggle()
      event.preventDefault()
    }
    window.addEventListener("keydown", control)
    return () => window.removeEventListener("keydown", control)
  }, [player])

  const cast = useMemo((): ReplayBox[] => {
    // Beside the Box Operator a test covers only the agents that have the policy.
    const names = new Set([
      ...(run?.boxNames ?? []),
      ...(view.policies
        ? []
        : boxes
            .filter(({ coverage }) => coverage !== "ended")
            .map(({ run }) => run.boxName)),
    ])
    return [...names]
      .map((boxName) => ({
        boxName,
        name: nameOf(view, boxName),
        agent: view.profiles.get(boxName)?.agent ?? ("custom" as const),
      }))
      .sort((a, b) => a.name.localeCompare(b.name))
  }, [run, boxes, view])
  const apps = useMemo(() => {
    const totals = new Map<string, number>()
    for (const { app } of calls) totals.set(app, (totals.get(app) ?? 0) + 1)
    return [...totals]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([app]) => app)
  }, [calls])
  const unused = useMemo(() => {
    if (!run) return []
    if (other) return doorsOf(other.text, run.base, run.calls)
    if (!current) return []
    const { text, blockedHosts, allowedHosts } = current
    return doorsOf(
      text,
      renderPolicy(run.base, blockedHosts, allowedHosts),
      run.calls
    )
  }, [run, current, other])
  const rules = MANAGE.find(({ name }) => name === "Rules")
  const applyOther = async (name: string, text: string) => {
    await navigator.clipboard.writeText(text)
    if (rules)
      window.location.assign(`${rules.href}/${encodeURIComponent(name)}`)
  }

  const isBlocked = (host: string) =>
    !!current?.blockedHosts.some(
      (blocked) => host === blocked || host.endsWith(`.${blocked}`)
    )
  const hostsOf = (app: string) =>
    used
      .filter(
        ({ host, review }) => review === "allow" && serviceOf(host).id === app
      )
      .map(({ host }) => host)
  const flip = (app: string) => {
    const hosts = hostsOf(app)
    player?.seek(0)
    setCut((known) =>
      hosts.some((host) => known.includes(host))
        ? known.filter((host) => !hosts.includes(host))
        : [...known, ...hosts]
    )
  }
  function switchOf(app: string): AppSwitch {
    if (mode === "draft") return { isOn: true }
    const hosts = hostsOf(app)
    if (hosts.length === 0) return { isOn: true }
    if (!other && hosts.every(isBlocked))
      return { isOn: false, note: `Blocked in r${current?.rev}` }
    return {
      isOn: !hosts.some((host) => cut.includes(host)),
      flip: () => flip(app),
    }
  }

  const cutApps = [...new Set(cut.map((host) => serviceOf(host).id))]
  const policyName =
    mode === "draft"
      ? "Your draft"
      : cutApps.length === 0
        ? "Only apps in use"
        : `Without ${cutApps.map((app) => serviceById(app).name).join(", ")}`
  const span =
    calls.length > 0 ? spanText(calls[0].at, calls.at(-1)!.at) : undefined

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <div className="flex flex-wrap items-end gap-x-8 gap-y-3 px-4 pt-4 pb-3 sm:px-6">
        <div className="min-w-72 flex-1">
          <h2 className="text-2xl font-semibold wide">
            What would a new policy break?
          </h2>
          <p className="mt-1 max-w-[75ch] text-sm text-muted-foreground">
            {span
              ? `Your agents made ${calls.length.toLocaleString()} calls in ${span}. Here, the new policy decides each of these calls again. `
              : "The new policy decides the recorded calls of your agents again. "}
            No call is sent, and your agents keep their policy.
          </p>
          {run && run.untested.length > 0 && (
            <p className="mt-1 max-w-[75ch] text-sm text-wait">
              Not tested: {run.untested.join(", ")}. Fleet cannot find this
              policy in the rule file of{" "}
              {run.untested.length === 1 ? "this agent" : "these agents"}.
            </p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-3">
          {others.length > 0 && (
            <Select
              value={other?.name ?? FLEET_POLICY}
              onValueChange={(name) => {
                player?.seek(0)
                setCut([])
                setPolicy(name && name !== FLEET_POLICY ? name : undefined)
              }}
            >
              <SelectTrigger aria-label="Policy to test" className="w-44">
                <SelectValue />
              </SelectTrigger>
              <SelectContent align="start" alignItemWithTrigger={false}>
                <SelectItem value={FLEET_POLICY}>{FLEET_POLICY}</SelectItem>
                {others.map(({ name }) => (
                  <SelectItem key={name} value={name}>
                    {name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          <ToggleGroup
            aria-label="New policy"
            variant="outline"
            spacing={0}
            value={[mode]}
            onValueChange={([value]) => {
              if (!value) return
              player?.seek(0)
              setMode(value as Mode)
            }}
          >
            <ToggleGroupItem value="used">Only apps in use</ToggleGroupItem>
            <ToggleGroupItem
              value="draft"
              disabled={draft === undefined || other !== undefined}
              title={
                other
                  ? "Fleet edits the fleet policy only"
                  : draft === undefined
                    ? "Edit the policy in the Policy tab first"
                    : undefined
              }
            >
              Your draft
            </ToggleGroupItem>
          </ToggleGroup>
          <ToggleGroup
            aria-label="View"
            variant="outline"
            spacing={0}
            value={[scene ? "3d" : "map"]}
            onValueChange={([value]) => value && onScene(value === "3d")}
          >
            <ToggleGroupItem value="map">
              <MapIcon aria-hidden /> Map
            </ToggleGroupItem>
            <ToggleGroupItem value="3d">
              <Box aria-hidden /> 3D
            </ToggleGroupItem>
          </ToggleGroup>
        </div>
      </div>

      <div className="relative flex flex-1 shrink-0 flex-col">
        {scene && player ? (
          <SceneBoundary>
            <Suspense
              fallback={
                <p className="grid flex-1 place-items-center text-muted-foreground">
                  Loading the 3D view
                </p>
              }
            >
              <ReplayScene
                view={view}
                boxes={boxes}
                calls={calls}
                played={playback.played}
                player={player}
                onFlip={(app) => switchOf(app).flip?.()}
                onBox={onBox}
                onApp={onApp}
              />
            </Suspense>
          </SceneBoundary>
        ) : (
          <ReplayStage
            boxes={cast}
            apps={apps}
            calls={calls}
            played={playback.played}
            player={player}
            policyName={policyName}
            switchOf={switchOf}
          />
        )}
        <div className="pointer-events-none absolute inset-0 z-20 grid place-items-center px-4 py-4">
          <AnimatePresence>
            {problem ? (
              <motion.div
                key="problem"
                role="alert"
                initial={{ opacity: 0, y: 12 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0 }}
                className="pointer-events-auto max-w-lg space-y-4 rounded-2xl border bg-popover p-5 shadow-2xl shadow-black/60"
              >
                <p className="flex gap-2.5 text-sm whitespace-pre-wrap">
                  <TriangleAlert
                    aria-hidden
                    className="mt-0.5 size-4 shrink-0 text-wait"
                  />
                  {problem}
                </p>
                <div className="flex justify-end gap-2">
                  {cut.length > 0 && mode === "used" && (
                    <Button variant="ghost" onClick={() => setCut([])}>
                      Allow all apps again
                    </Button>
                  )}
                  <Button onClick={onEdit}>Edit the policy</Button>
                </div>
              </motion.div>
            ) : (
              run &&
              playback.isOver && (
                <ReplayVerdict
                  key="verdict"
                  calls={calls}
                  boxes={cast}
                  unused={unused}
                  rev={other ? undefined : run.rev}
                  canSwitch={mode === "used"}
                  onKeep={(app) =>
                    cutApps.includes(app) ? () => flip(app) : undefined
                  }
                  onAgain={run.player.toggle}
                  onClose={() => run.player.seek(1)}
                  onUse={() =>
                    other ? applyOther(other.name, run.base) : onUse(run.base)
                  }
                  useLabel={
                    other
                      ? rules
                        ? "Copy the policy and open Rules"
                        : "Copy the policy"
                      : mode === "draft"
                        ? "Back to your draft"
                        : "Use this policy"
                  }
                />
              )
            )}
          </AnimatePresence>
        </div>
      </div>
      {player && calls.length > 0 && (
        <div className={cn("sticky bottom-0 z-10 bg-background")}>
          <ReplayDock calls={calls} player={player} playback={playback} />
        </div>
      )}
    </div>
  )
}

/** The same calls in the 3D fleet. Only boxes that still run have a place there. */
function ReplayScene({
  view,
  boxes,
  calls,
  played,
  player,
  onFlip,
  onBox,
  onApp,
}: {
  view: FleetView
  boxes: FleetBox[]
  calls: ReplayCall[]
  played: number
  player: ReplayPlayer
  onFlip: (app: string) => void
  onBox: (runId: string) => void
  onApp: (id: string) => void
}) {
  const [slots, setSlots] = useState<string[]>([])
  const places = useMemo(() => {
    const names = new Set(boxes.map(({ run }) => run.boxName))
    return new Map(
      [...names].flatMap((name) => {
        const box = newestOf(boxes, name)
        return box ? [[name, box] as const] : []
      })
    )
  }, [boxes])
  const runIds = [...places].map(([name, { run }]) => `${name} ${run.runId}`)
  const runKey = runIds.join()

  useEffect(() => {
    const runOf = new Map(
      runKey.split(",").map((pair) => pair.split(" ") as [string, string])
    )
    const traffic = replaceTraffic()
    const stop = player.onCalls((batch) =>
      traffic.show(
        batch.flatMap((call) => {
          const runId = runOf.get(call.boxName)
          return runId ? decisionOf(call, runId) : []
        })
      )
    )
    return () => {
      stop()
      traffic.end()
    }
  }, [player, runKey])

  const flows = useMemo(() => {
    const found = new Map<string, Omit<Flow, "isOpen">>()
    for (const [index, { boxName, app, outcome }] of calls.entries()) {
      const box = places.get(boxName)
      if (!box) continue
      const key = `${boxName} ${app}`
      const flow = found.get(key) ?? { box, app, permits: 0, denies: 0 }
      if (outcome === "blocked") flow.denies++
      else if (outcome === "breaks") {
        // The path stays until the replay shows that the new policy closes it.
        if (index < played) flow.permits = -Infinity
        else flow.permits++
      } else flow.permits++
      found.set(key, flow)
    }
    return [...found.values()].map((flow) => ({
      ...flow,
      isOpen: flow.permits > 0,
    }))
  }, [calls, places, played])

  return (
    <FleetScene
      view={view}
      boxes={boxes}
      flows={flows}
      desired={undefined}
      filter={NO_FILTER}
      story={undefined}
      isCameraFree={false}
      onCameraFree={() => {}}
      slots={slots}
      onSlots={setSlots}
      onFocusBox={() => {}}
      onFocusApp={onFlip}
      onBox={onBox}
      onDestination={onApp}
    />
  )
}
