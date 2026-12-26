import { ShieldCheck } from "lucide-react"
import { AnimatePresence, motion, useReducedMotion } from "motion/react"
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react"

import { AgentLogo, serviceById, ServiceLogo } from "@/components/fleet/marks"
import type { ReplayPlayer } from "@/lib/replay-player"
import { TrafficRenderer, type Lane, type Layout } from "@/lib/traffic"
import { cn } from "@/lib/utils"
import { decisionOf, tallyOf, type ReplayCall } from "@/shared/replay"
import type { AgentKind } from "@/shared/types"

const MAX_TILES = 11
const TILE_PX = 58
const MOST_DOTS = 500
const NEWS_MS = 2_200

export interface ReplayBox {
  boxName: string
  name: string
  agent: AgentKind
}

export interface AppSwitch {
  isOn: boolean
  /** Absent when this replay cannot change the app. */
  flip?: () => void
  note?: string
}

interface News {
  key: string
  box: string
  app: string
  y: number
}

const pairOf = ({ boxName, app }: ReplayCall) => `${boxName} ${app}`

/** The agents, the new policy and the apps, with each recorded call on its way between them. */
export function ReplayStage({
  boxes,
  apps,
  calls,
  played,
  player,
  policyName,
  switchOf,
}: {
  boxes: ReplayBox[]
  apps: string[]
  calls: ReplayCall[]
  played: number
  player: ReplayPlayer | undefined
  policyName: string
  switchOf: (app: string) => AppSwitch
}) {
  const stage = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const gate = useRef<HTMLDivElement>(null)
  const renderer = useRef<TrafficRenderer>(null)
  const layout = useRef<Layout>(null)
  const [news, setNews] = useState<News[]>([])
  const still = useReducedMotion() ?? false

  const shownBoxes = boxes.slice(0, MAX_TILES)
  const shownApps = apps.slice(0, MAX_TILES)
  const soFar = calls.slice(0, played)
  const tileKey = [
    ...shownBoxes.map((b) => b.boxName),
    "|",
    ...shownApps,
  ].join()

  const measure = useCallback(() => {
    if (!stage.current || !gate.current || !renderer.current) return
    const origin = stage.current.getBoundingClientRect()
    const edge = (kind: "box" | "app", side: "left" | "right") =>
      new Map(
        [
          ...stage.current!.querySelectorAll<HTMLElement>(
            `[data-tile=${kind}]`
          ),
        ].map((tile) => {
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
      destinations: edge("app", "left"),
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
    const totals = new Map<string, number>()
    for (const call of calls)
      totals.set(pairOf(call), (totals.get(pairOf(call)) ?? 0) + 1)
    const busiest = Math.max(1, ...totals.values())
    const broken = new Set<string>()
    const open = new Set<string>()
    for (const call of calls)
      if (call.outcome !== "blocked") open.add(pairOf(call))
    for (const call of calls.slice(0, played))
      if (call.outcome === "breaks") broken.add(pairOf(call))
    renderer.current?.setLanes(
      [...totals].map(([pair, total]): Lane => {
        const [from, to] = pair.split(" ")
        return {
          from,
          to,
          volume: total / busiest,
          closed: !open.has(pair),
          look: broken.has(pair) ? "ghost" : "normal",
        }
      })
    )
  }, [calls, played])

  useEffect(() => {
    if (!player) return
    const timers = new Set<ReturnType<typeof setTimeout>>()
    const told = new Set<string>()
    const stride = Math.max(1, Math.ceil(calls.length / MOST_DOTS))
    let count = 0
    const stop = player.onCalls((batch) => {
      for (const call of batch) {
        const isNews = call.outcome === "breaks" || call.outcome === "opens"
        if (count++ % stride !== 0 && !isNews) continue
        renderer.current?.launch(decisionOf(call, call.boxName), call.app, {
          faint: call.outcome === "blocked",
          ghost: false,
        })
        const key = pairOf(call)
        if (call.outcome !== "breaks" || told.has(key)) continue
        told.add(key)
        const appear = setTimeout(() => {
          const from = layout.current?.boxes.get(call.boxName)
          const to = layout.current?.destinations.get(call.app)
          if (!from || !to) return
          const item = {
            key,
            box: call.boxName,
            app: call.app,
            y: from.y * 0.45 + to.y * 0.55,
          }
          setNews((current) => [
            ...current.filter((other) => other.key !== key),
            item,
          ])
          timers.add(
            setTimeout(
              () =>
                setNews((current) => current.filter((other) => other !== item)),
              NEWS_MS
            )
          )
        }, 900)
        timers.add(appear)
      }
    })
    return () => {
      stop()
      timers.forEach(clearTimeout)
      setNews([])
    }
  }, [player, calls])

  const nameOf = (boxName: string) =>
    boxes.find((box) => box.boxName === boxName)?.name ?? boxName

  return (
    <div
      ref={stage}
      className="relative flex-1 shrink-0"
      style={{
        minHeight:
          Math.max(shownBoxes.length, shownApps.length, 6) * TILE_PX + 40,
      }}
    >
      <canvas ref={canvas} aria-hidden className="absolute inset-0 size-full" />
      <div className="absolute inset-0 grid grid-cols-[130px_1fr_130px] px-4 pb-3 sm:grid-cols-[minmax(170px,240px)_1fr_minmax(190px,250px)] sm:px-6">
        <div className="flex min-h-0 flex-col">
          <h3 className="h-7 text-xs text-muted-foreground">Your agents</h3>
          <ul className="flex flex-1 flex-col justify-around gap-1">
            {shownBoxes.map(({ boxName, name, agent }, index) => {
              const tally = tallyOf(
                soFar.filter((call) => call.boxName === boxName)
              )
              return (
                <motion.li
                  key={boxName}
                  data-tile="box"
                  data-id={boxName}
                  initial={still ? false : { opacity: 0, x: -24 }}
                  animate={{ opacity: 1, x: 0 }}
                  transition={{ delay: index * 0.05 }}
                  onAnimationComplete={measure}
                  className={cn(
                    "flex items-center gap-3 rounded-lg border bg-card px-3 py-2 transition-colors duration-500",
                    tally.breaks > 0 && "border-stop/70 bg-stop/10"
                  )}
                >
                  <AgentLogo agent={agent} className="shrink-0 max-sm:hidden" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium">
                      {name}
                    </span>
                    {calls.length > 0 && <Count tally={tally} />}
                  </span>
                </motion.li>
              )
            })}
          </ul>
        </div>

        <div className="relative">
          <motion.div
            ref={gate}
            key={policyName}
            initial={still ? false : { scaleY: 0 }}
            animate={{ scaleY: 1 }}
            transition={{ duration: 0.7, ease: [0.2, 0.8, 0.2, 1] }}
            className="absolute inset-y-0 left-1/2 w-px origin-top bg-pass shadow-[0_0_18px_2px] shadow-pass/40"
          />
          <motion.div
            key={`wave ${policyName}`}
            initial={still ? false : { opacity: 0.5, scaleX: 1 }}
            animate={{ opacity: 0, scaleX: 160 }}
            transition={{ duration: 1.3, ease: "easeOut" }}
            className="absolute inset-y-0 left-1/2 w-px bg-pass/40"
          />
          <p className="absolute top-0 left-1/2 flex w-max max-w-[90%] -translate-x-1/2 items-center gap-2 rounded-lg border border-pass/50 bg-background px-3 py-1.5 text-sm max-sm:hidden">
            <ShieldCheck aria-hidden className="size-4 shrink-0 text-pass" />
            <span className="truncate font-medium">{policyName}</span>
          </p>
        </div>

        <div className="flex min-h-0 flex-col">
          <h3 className="h-7 truncate text-xs text-muted-foreground">
            {shownApps.some((app) => switchOf(app).flip)
              ? "Apps. Switch one off to block it."
              : "Apps"}
          </h3>
          <ul className="flex flex-1 flex-col justify-around gap-1">
            {shownApps.map((app, index) => {
              const tally = tallyOf(soFar.filter((call) => call.app === app))
              return (
                <motion.li
                  key={app}
                  data-tile="app"
                  data-id={app}
                  initial={still ? false : { opacity: 0, x: 24 }}
                  animate={{ opacity: 1, x: 0 }}
                  transition={{ delay: index * 0.05 }}
                  onAnimationComplete={measure}
                >
                  <AppTile app={app} tally={tally} control={switchOf(app)} />
                </motion.li>
              )
            })}
            {apps.length > shownApps.length && (
              <li className="px-3 text-xs text-muted-foreground">
                {apps.length - shownApps.length} more, not shown
              </li>
            )}
          </ul>
        </div>
      </div>

      <AnimatePresence>
        {news.map(({ key, box, app, y }) => (
          <motion.p
            key={key}
            initial={{ opacity: 0, scale: 0.8, x: "-50%" }}
            animate={{ opacity: 1, scale: 1, x: "-50%" }}
            exit={{ opacity: 0, y: -10, x: "-50%" }}
            style={{ top: y + 16 }}
            className="pointer-events-none absolute left-1/2 rounded-md bg-stop px-2.5 py-1 text-sm font-semibold whitespace-nowrap text-background max-sm:hidden"
          >
            {nameOf(box)} loses {serviceById(app).name}
          </motion.p>
        ))}
      </AnimatePresence>
    </div>
  )
}

function Count({ tally }: { tally: ReturnType<typeof tallyOf> }) {
  const goes = tally.works + tally.opens
  return (
    <span className="flex gap-2 text-xs text-muted-foreground tabular-nums">
      {tally.breaks > 0 && (
        <span className="font-semibold text-stop">
          {tally.breaks.toLocaleString()} stopped
        </span>
      )}
      {(goes > 0 || tally.breaks + tally.blocked + tally.unsure === 0) && (
        <span>{goes.toLocaleString()} through</span>
      )}
      {goes + tally.breaks === 0 && tally.unsure > 0 && (
        <span className="text-wait">
          {tally.unsure.toLocaleString()} not certain
        </span>
      )}
      {goes + tally.breaks + tally.unsure === 0 && tally.blocked > 0 && (
        <span>{tally.blocked.toLocaleString()} denied before</span>
      )}
    </span>
  )
}

function AppTile({
  app,
  tally,
  control: { isOn, flip, note },
}: {
  app: string
  tally: ReturnType<typeof tallyOf>
  control: AppSwitch
}) {
  const service = serviceById(app)
  const content = (
    <>
      <ServiceLogo
        service={service}
        className={cn(
          "size-6 shrink-0 transition duration-500",
          !isOn && "opacity-40 grayscale"
        )}
      />
      <span className="min-w-0 flex-1 text-left">
        <span className="block truncate text-sm font-medium">
          {service.name}
        </span>
        {note ? (
          <span className="block truncate text-xs text-muted-foreground">
            {note}
          </span>
        ) : (
          <Count tally={tally} />
        )}
      </span>
    </>
  )
  const look = cn(
    "flex w-full items-center gap-3 rounded-lg border bg-card px-3 py-2 transition-colors duration-500",
    (!isOn || tally.breaks > 0) && "border-stop/70 bg-stop/10"
  )
  if (!flip) return <div className={look}>{content}</div>
  return (
    <button
      type="button"
      role="switch"
      aria-checked={isOn}
      aria-label={`Allow ${service.name}`}
      title={isOn ? `Block ${service.name}` : `Allow ${service.name}`}
      onClick={flip}
      className={cn(
        look,
        "hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
      )}
    >
      {content}
      <span
        aria-hidden
        className={cn(
          "flex h-5 w-9 shrink-0 items-center rounded-full p-0.5 transition-colors max-sm:hidden",
          isOn ? "justify-end bg-good" : "justify-start bg-stop"
        )}
      >
        <motion.span layout className="size-4 rounded-full bg-background" />
      </span>
    </button>
  )
}
