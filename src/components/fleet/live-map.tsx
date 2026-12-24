import { Ban } from "lucide-react"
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
import { onDecisions, type FleetView } from "@/lib/fleet-store"
import { TrafficRenderer, type Layout } from "@/lib/traffic"
import { placeServices } from "@/shared/slots"
import type { Decision, Revision } from "@/shared/types"
import { AgentLogo, CoverageMark, LOCAL_SERVICE, ServiceLogo } from "./marks"

const MAX_DESTINATIONS = 11
const MAX_BOXES = 14
const TILE_PX = 49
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
  desired: Revision | undefined
  onBox: (runId: string) => void
  onDestination: (id: string) => void
  onDecision: (decision: Decision) => void
}

function useVisibleDestinations(view: FleetView) {
  const [slots, setSlots] = useState<string[]>([])
  const all = useMemo(
    () => destinationsOf(view).map((d) => ({ ...d, id: d.service.id })),
    [view]
  )
  const next = placeServices(slots, all, MAX_DESTINATIONS, view.now)
  if (next.join() !== slots.join()) setSlots(next)
  return {
    visible: next.map((id) => all.find((d) => d.id === id)!),
    hidden: all.length - next.length,
  }
}

export function LiveMap({
  view,
  boxes,
  desired,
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
  const shown = live.slice(0, MAX_BOXES)
  const { visible: destinations, hidden } = useVisibleDestinations(view)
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
        renderer.current?.launch(decision, to)
        if (decision.verdict === "permit" || !decision.enforced) continue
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
      style={{ minHeight: Math.max(600, shown.length * TILE_PX + 24) }}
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
                <button
                  data-tile="box"
                  data-id={box.run.runId}
                  type="button"
                  onClick={() => onBox(box.run.runId)}
                  className="pointer-events-auto flex w-full items-center gap-3 rounded-lg border bg-card px-2.5 py-1.5 text-left transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none sm:px-3"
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
            <li key={id}>
              <button
                data-tile="destination"
                data-id={id}
                type="button"
                disabled={id === LOCAL_ID}
                onClick={() => onDestination(id)}
                className={cn(
                  "pointer-events-auto flex w-full items-center gap-3 rounded-lg border bg-card px-3 py-1.5 text-left transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none enabled:hover:bg-accent",
                  blocked && "border-stop/60"
                )}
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
                      `${requests} ${requests === 1 ? "call" : "calls"}${denies ? `, ${denies} denied` : ""}`
                    )}
                  </span>
                </span>
              </button>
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
