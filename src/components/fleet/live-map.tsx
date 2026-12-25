import { Ban, Info } from "lucide-react"
import { AnimatePresence, motion, useReducedMotion } from "motion/react"
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react"

import { cn } from "@/lib/utils"
import {
  destinationIdOf,
  destinationsOf,
  LOCAL_ID,
  type FleetBox,
} from "@/lib/fleet-model"
import { accepts, acceptsBox, type Filter } from "@/lib/filter"
import { onDecisions, type FleetView } from "@/lib/fleet-store"
import type { Flow } from "@/lib/flows"
import { TrafficRenderer, type Lane, type Layout } from "@/lib/traffic"
import { placeServices } from "@/shared/slots"
import type { Decision, Revision } from "@/shared/types"
import { AgentLogo, CoverageMark, LOCAL_SERVICE, ServiceLogo } from "./marks"

const MAX_DESTINATIONS = 11
const MAX_BOXES = 14
const TILE_PX = 46
const CALLOUT_MS = 1_900
const MAX_CALLOUTS = 4

interface Callout {
  id: string
  rule: string
  x: number
  y: number
}

interface Props {
  view: FleetView
  boxes: FleetBox[]
  flows: Flow[]
  desired: Revision | undefined
  filter: Filter
  /** The app whose block the map previews. */
  preview: string | undefined
  slots: string[]
  onSlots: (slots: string[]) => void
  onFocusBox: (name: string) => void
  onFocusApp: (id: string) => void
  onBox: (runId: string) => void
  onDestination: (id: string) => void
  onDecision: (decision: Decision) => void
}

/** The caller keeps the slots, so that the order survives a change of tab. */
function useVisibleDestinations(
  view: FleetView,
  slots: string[],
  onSlots: (slots: string[]) => void,
  wanted: string[]
) {
  const all = useMemo(
    () => destinationsOf(view).map((d) => ({ ...d, id: d.service.id })),
    [view]
  )
  const next = placeServices(slots, all, MAX_DESTINATIONS, view.now)
  const nextKey = next.join()
  const isNew = nextKey !== slots.join()
  useEffect(() => {
    if (isNew) onSlots(nextKey ? nextKey.split(",") : [])
  }, [isNew, nextKey, onSlots])

  // A filter borrows the slots of other services, and gives them back when it ends.
  const shown = [...next]
  const isWanted = new Set(wanted)
  for (const id of isWanted) {
    if (shown.includes(id) || !all.some((d) => d.id === id)) continue
    const lent = shown.findLastIndex((other) => !isWanted.has(other))
    if (lent < 0) break
    shown[lent] = id
  }
  return {
    visible: shown.map((id) => all.find((d) => d.id === id)!),
    hidden: all.length - next.length,
  }
}

const TILE_BUTTON =
  "flex min-w-0 flex-1 items-center gap-3 rounded-lg py-1 text-left focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"

const tile = (isFaint: boolean, isSelected: boolean) =>
  cn(
    "pointer-events-auto flex items-center rounded-lg border bg-card transition-[opacity,background-color,border-color] duration-300 hover:bg-accent",
    isFaint && "opacity-30 focus-within:opacity-100 hover:opacity-100",
    isSelected && "border-foreground/60 bg-secondary"
  )

const Details = ({
  label,
  onClick,
}: {
  label: string
  onClick: () => void
}) => (
  <button
    type="button"
    aria-label={label}
    title={label}
    onClick={onClick}
    className="mr-1 grid size-7 shrink-0 place-items-center rounded-md text-muted-foreground/70 hover:bg-background hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none max-sm:hidden"
  >
    <Info aria-hidden className="size-4" />
  </button>
)

function callsText(requests: number, denies: number): string {
  if (denies === requests) return `${denies.toLocaleString()} denied`
  const calls = `${requests.toLocaleString()} ${requests === 1 ? "call" : "calls"}`
  return denies ? `${calls}, ${denies.toLocaleString()} denied` : calls
}

export function LiveMap({
  view,
  boxes,
  flows,
  desired,
  filter,
  preview,
  slots,
  onSlots,
  onFocusBox,
  onFocusApp,
  onBox,
  onDestination,
  onDecision,
}: Props) {
  const stage = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const gate = useRef<HTMLDivElement>(null)
  const renderer = useRef<TrafficRenderer>(null)
  const layout = useRef<Layout>(null)
  const [callouts, setCallouts] = useState<Callout[]>([])
  const still = useReducedMotion() ?? false

  const live = boxes.filter((box) => box.coverage !== "ended")
  const shown =
    live.length <= MAX_BOXES
      ? live
      : [
          ...live.filter((box) => acceptsBox(filter, box)),
          ...live.filter((box) => !acceptsBox(filter, box)),
        ].slice(0, MAX_BOXES)
  const isFocused =
    filter.boxes.length > 0 || filter.apps.length > 0 || !!filter.team
  const matching = flows.filter(
    ({ box, app, denies }) =>
      accepts(filter, { ...box, app, denied: denies > 0 }) &&
      (!preview || app === preview)
  )
  const wanted = isFocused || filter.deniedOnly ? matching : []
  const { visible: destinations, hidden } = useVisibleDestinations(
    view,
    slots,
    onSlots,
    [...filter.apps, ...wanted.map(({ app }) => app)]
  )
  const brightBoxes = new Set(matching.map(({ box }) => box.run.runId))
  const brightApps = new Set(matching.map(({ app }) => app))
  const isFaint = isFocused || filter.deniedOnly || !!preview
  const isBoxFaint = (box: FleetBox) =>
    isFaint &&
    !brightBoxes.has(box.run.runId) &&
    !filter.boxes.includes(box.name)
  const isAppFaint = (id: string) =>
    isFaint && !brightApps.has(id) && !filter.apps.includes(id)
  const tileKey = [
    ...shown.map((b) => b.run.runId),
    "|",
    ...destinations.map((d) => d.id),
  ].join()

  const measure = useCallback(() => {
    if (!stage.current || !gate.current || !renderer.current) return
    const origin = stage.current.getBoundingClientRect()
    const tiles = stage.current.querySelectorAll<HTMLElement>("[data-tile]")
    const edge = (kind: "box" | "destination", side: "left" | "right") =>
      new Map(
        [...tiles]
          .filter((tile) => tile.dataset.tile === kind)
          .map((tile) => {
            const box = tile.getBoundingClientRect()
            return [
              tile.dataset.id!,
              {
                x: box[side] - origin.left,
                y: box.top + box.height / 2 - origin.top,
              },
            ]
          })
      )
    const middle = gate.current.getBoundingClientRect()
    layout.current = {
      width: origin.width,
      height: origin.height,
      gateX: middle.left + middle.width / 2 - origin.left,
      boxes: edge("box", "right"),
      destinations: edge("destination", "left"),
    }
    renderer.current.resize(layout.current)
  }, [])

  useEffect(() => {
    const traffic = new TrafficRenderer(canvas.current!, still)
    renderer.current = traffic
    measure()
    traffic.start()
    const observer = new ResizeObserver(measure)
    observer.observe(stage.current!)
    return () => {
      observer.disconnect()
      traffic.stop()
    }
  }, [measure, still])

  useLayoutEffect(measure, [measure, tileKey])

  useEffect(() => {
    const busiest = Math.max(...flows.map((f) => f.permits + f.denies), 1)
    renderer.current?.setLanes(
      flows.map(({ box, app, permits, denies }): Lane => {
        const matches = accepts(filter, { ...box, app, denied: denies > 0 })
        const isLogOnly = box.coverage === "log_only"
        const look = preview
          ? app === preview && permits > 0 && !isLogOnly
            ? "ghost"
            : "faint"
          : !isFaint
            ? "normal"
            : matches
              ? "focus"
              : "faint"
        return {
          from: box.run.runId,
          to: app,
          volume: (permits + denies) / busiest,
          closed:
            !isLogOnly && (permits === 0 || (filter.deniedOnly && matches)),
          look,
        }
      })
    )
  }, [flows, filter, preview, isFaint])

  const latest = useRef({ filter, preview, boxes })
  useEffect(() => {
    latest.current = { filter, preview, boxes }
  })

  useEffect(() => {
    const timers = new Set<ReturnType<typeof setTimeout>>()
    const after = (ms: number, action: () => void) => {
      const timer = setTimeout(() => {
        timers.delete(timer)
        action()
      }, ms)
      timers.add(timer)
    }
    const stop = onDecisions((decisions) => {
      if (document.hidden) return
      for (const decision of decisions) {
        const to = destinationIdOf(decision)
        if (!to) continue
        const { filter, preview, boxes } = latest.current
        const box = boxes.find(({ run }) => run.runId === decision.runId)
        const faint =
          !box ||
          (preview
            ? to !== preview
            : !accepts(filter, {
                ...box,
                app: to,
                denied: decision.verdict === "deny",
              }))
        const ghost = to === preview && box?.coverage !== "log_only"
        renderer.current?.launch(decision, to, { faint, ghost })
        if (faint || decision.verdict === "permit" || !decision.enforced)
          continue
        after(900, () => {
          const from = layout.current?.boxes.get(decision.runId)
          const end = layout.current?.destinations.get(to)
          if (!from || !end || !layout.current) return
          const callout = {
            id: decision.id,
            rule:
              decision.rule === "<default-deny>"
                ? "no rule permits it"
                : decision.rule,
            x: layout.current.gateX,
            y: from.y * 0.45 + end.y * 0.55,
          }
          setCallouts((current) => [...current, callout].slice(-MAX_CALLOUTS))
          after(CALLOUT_MS, () =>
            setCallouts((current) =>
              current.filter(({ id }) => id !== callout.id)
            )
          )
        })
      }
    })
    return () => {
      stop()
      timers.forEach(clearTimeout)
    }
  }, [])

  function pointIn(event: React.MouseEvent) {
    const origin = event.currentTarget.getBoundingClientRect()
    return { x: event.clientX - origin.left, y: event.clientY - origin.top }
  }

  return (
    <div
      ref={stage}
      className="relative flex-1 shrink-0"
      style={{ minHeight: Math.max(560, shown.length * TILE_PX + 24) }}
    >
      <canvas
        ref={canvas}
        aria-hidden
        className="absolute inset-0 size-full"
        onMouseMove={(event) => {
          event.currentTarget.style.cursor = renderer.current?.at(
            pointIn(event)
          )
            ? "pointer"
            : ""
        }}
        onClick={(event) => {
          const decision = renderer.current?.at(pointIn(event))
          if (decision) onDecision(decision)
        }}
      />

      <div className="pointer-events-none absolute inset-0 grid grid-cols-[116px_1fr_54px] px-4 py-3 sm:grid-cols-[minmax(170px,240px)_1fr_minmax(150px,210px)] sm:px-6">
        <ul className="flex flex-col justify-around gap-1" aria-label="Boxes">
          <AnimatePresence initial={false} mode="popLayout">
            {shown.map((box) => (
              <motion.li
                key={box.run.runId}
                layout={still ? false : "position"}
                onLayoutAnimationComplete={measure}
                initial={{ opacity: 0, x: -16 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: -16 }}
              >
                <div
                  data-tile="box"
                  data-id={box.run.runId}
                  className={tile(
                    isBoxFaint(box),
                    filter.boxes.includes(box.name)
                  )}
                >
                  <button
                    type="button"
                    aria-pressed={filter.boxes.includes(box.name)}
                    onClick={() => onFocusBox(box.name)}
                    className={cn(TILE_BUTTON, "pl-2.5 sm:pl-3")}
                  >
                    <AgentLogo
                      agent={box.agent}
                      className="shrink-0 max-sm:hidden"
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium">
                        {box.name}
                      </span>
                      <CoverageMark
                        coverage={box.coverage}
                        className="text-xs text-muted-foreground"
                      />
                    </span>
                  </button>
                  <Details
                    label={`Details of ${box.name}`}
                    onClick={() => onBox(box.run.runId)}
                  />
                </div>
              </motion.li>
            ))}
          </AnimatePresence>
          {live.length > shown.length && (
            <li className="px-3 text-xs text-muted-foreground">
              {live.length - shown.length} more in Fleet
            </li>
          )}
        </ul>

        <div className="relative">
          <div
            ref={gate}
            className="absolute inset-y-0 left-1/2 w-px bg-pass/35"
          />
          <motion.div
            key={desired?.rev}
            initial={still ? false : { opacity: 0.9, scaleX: 1 }}
            animate={{ opacity: 0, scaleX: 90 }}
            transition={{ duration: 1.4, ease: "easeOut" }}
            className="absolute inset-y-0 left-1/2 w-px bg-wait/40"
          />
          {desired && (
            <p className="absolute top-0 left-1/2 -translate-x-1/2 rounded-md border bg-background px-2.5 py-1 text-xs whitespace-nowrap">
              Policy r{desired.rev}
            </p>
          )}
        </div>

        <ul
          className="grid items-center gap-1"
          style={{ gridTemplateRows: `repeat(${MAX_DESTINATIONS + 1}, 1fr)` }}
          aria-label="Destinations"
        >
          {[
            {
              id: LOCAL_ID,
              service: LOCAL_SERVICE,
              requests: 0,
              denies: 0,
              blocked: false,
            },
            ...destinations,
          ].map(({ id, service, requests, denies, blocked }) => (
            <li
              key={id}
              data-tile="destination"
              data-id={id}
              className={cn(
                tile(isAppFaint(id), filter.apps.includes(id)),
                (blocked || id === preview) && "border-stop/60"
              )}
            >
              <button
                type="button"
                aria-pressed={filter.apps.includes(id)}
                onClick={() => onFocusApp(id)}
                className={cn(TILE_BUTTON, "pl-3")}
              >
                <span className="grid size-7 shrink-0 place-items-center">
                  <ServiceLogo
                    service={service}
                    className={cn("size-6", blocked && "opacity-40 grayscale")}
                  />
                </span>
                <span className="min-w-0 flex-1 max-sm:sr-only">
                  <span className="block truncate text-sm font-medium">
                    {service.name}
                  </span>
                  <span className="flex items-center gap-1.5 text-xs text-muted-foreground tabular-nums">
                    {blocked ? (
                      <>
                        <Ban aria-hidden className="size-3.5 text-stop" />{" "}
                        Blocked
                      </>
                    ) : id === LOCAL_ID ? (
                      "Inside the box"
                    ) : (
                      callsText(requests, denies)
                    )}
                  </span>
                </span>
              </button>
              {id !== LOCAL_ID && (
                <Details
                  label={`Details of ${service.name}`}
                  onClick={() => onDestination(id)}
                />
              )}
            </li>
          ))}
          {hidden > 0 && (
            <li className="px-3 text-xs text-muted-foreground max-sm:sr-only">
              {hidden} more, not shown
            </li>
          )}
        </ul>
      </div>

      <AnimatePresence>
        {callouts.map(({ id, rule, x, y }) => (
          <motion.p
            key={id}
            initial={{ opacity: 0, x: 8 }}
            animate={{ opacity: 1, x: 16 }}
            exit={{ opacity: 0 }}
            style={{ left: x, top: y - 13 }}
            className="pointer-events-none absolute rounded bg-stop px-1.5 py-0.5 font-mono text-xs font-medium text-background max-sm:hidden"
          >
            {rule}
          </motion.p>
        ))}
      </AnimatePresence>
    </div>
  )
}
