import { Pause, Play, RotateCcw } from "lucide-react"
import { useEffect, useMemo, useRef } from "react"

import type { Playback, ReplayPlayer } from "@/lib/replay-player"
import { cn } from "@/lib/utils"
import { tallyOf, type Outcome, type ReplayCall } from "@/shared/replay"

const BARS = 96
/** From the bottom of a bar to its top. */
const STACK: { outcome: Outcome; fill: string }[] = [
  { outcome: "blocked", fill: "fill-muted-foreground/40" },
  { outcome: "works", fill: "fill-pass" },
  { outcome: "unsure", fill: "fill-wait" },
  { outcome: "opens", fill: "fill-good" },
  { outcome: "breaks", fill: "fill-stop" },
]

const clock = (at: number) =>
  new Date(at).toLocaleTimeString([], { hour12: false })

/** The recorded calls over time. The replay fills them in, and a drag moves it. */
export function ReplayDock({
  calls,
  player,
  playback: { played, isPlaying, isOver },
}: {
  calls: ReplayCall[]
  player: ReplayPlayer
  playback: Playback
}) {
  const track = useRef<HTMLDivElement>(null)
  const range = useRef<HTMLInputElement>(null)
  useEffect(
    () =>
      player.onFrame((share) => {
        track.current?.style.setProperty("--share", `${share * 100}%`)
        if (range.current) range.current.value = String(share)
      }),
    [player]
  )
  const tally = tallyOf(calls.slice(0, played))
  const bars = useMemo(() => <Bars calls={calls} />, [calls])
  const [Icon, label] = isOver
    ? ([RotateCcw, "Play again"] as const)
    : isPlaying
      ? ([Pause, "Pause"] as const)
      : ([Play, "Play"] as const)
  const now = calls[Math.max(0, played - 1)]?.at

  return (
    <div className="flex flex-wrap items-center gap-x-6 gap-y-3 border-t bg-card/60 px-4 py-3 sm:px-6">
      <button
        type="button"
        aria-label={label}
        title={`${label} (space)`}
        onClick={player.toggle}
        className="grid size-12 shrink-0 place-items-center rounded-full bg-primary text-primary-foreground transition-transform hover:scale-105 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
      >
        <Icon aria-hidden className="size-5" />
      </button>
      <div className="min-w-60 flex-1">
        <div ref={track} className="relative h-12">
          <div className="absolute inset-0 opacity-20">{bars}</div>
          <div
            className="absolute inset-0"
            style={{ clipPath: "inset(0 calc(100% - var(--share, 0%)) 0 0)" }}
          >
            {bars}
          </div>
          <div
            className="absolute inset-y-0 w-0.5 -translate-x-1/2 bg-foreground"
            style={{ left: "var(--share, 0%)" }}
          />
          <input
            ref={range}
            type="range"
            min={0}
            max={1}
            step={0.001}
            defaultValue={0}
            aria-label="Position in the recorded calls"
            onChange={({ target }) => player.seek(Number(target.value))}
            className="absolute inset-0 size-full cursor-ew-resize opacity-0"
          />
        </div>
        <p className="mt-1 flex justify-between text-xs text-muted-foreground tabular-nums">
          <span>{calls.length > 0 && clock(calls[0].at)}</span>
          <span className="text-foreground">{now && clock(now)}</span>
          <span>{calls.length > 0 && clock(calls.at(-1)!.at)}</span>
        </p>
      </div>
      <dl className="flex gap-6">
        <Total title="Still work" count={tally.works} tone="text-pass" />
        <Total title="Would stop" count={tally.breaks} tone="text-stop" />
        {calls.some(({ outcome }) => outcome === "opens") && (
          <Total title="Newly allowed" count={tally.opens} tone="text-good" />
        )}
        {calls.some(({ outcome }) => outcome === "unsure") && (
          <Total title="Not certain" count={tally.unsure} tone="text-wait" />
        )}
        <Total title="Denied before" count={tally.blocked} />
      </dl>
    </div>
  )
}

function Total({
  title,
  count,
  tone = "text-muted-foreground",
}: {
  title: string
  count: number
  tone?: string
}) {
  return (
    <div className="flex flex-col-reverse">
      <dt className="text-xs whitespace-nowrap text-muted-foreground">
        {title}
      </dt>
      <dd
        className={cn(
          "text-3xl leading-none font-semibold wide tabular-nums",
          count > 0 ? tone : "text-muted-foreground/60"
        )}
      >
        {count.toLocaleString()}
      </dd>
    </div>
  )
}

function Bars({ calls }: { calls: ReplayCall[] }) {
  const bars = Array.from({ length: BARS }, () => [] as ReplayCall[])
  for (const call of calls)
    bars[Math.min(BARS - 1, Math.floor(call.moment * BARS))].push(call)
  const tallest = Math.max(1, ...bars.map((bar) => bar.length))
  return (
    <svg
      aria-hidden
      viewBox={`0 0 ${BARS} ${tallest}`}
      preserveAspectRatio="none"
      className="size-full"
    >
      {bars.flatMap((bar, x) => {
        const tally = tallyOf(bar)
        let top = tallest
        return STACK.flatMap(({ outcome, fill }) => {
          const height = tally[outcome]
          if (height === 0) return []
          top -= height
          return (
            <rect
              key={`${x} ${outcome}`}
              x={x + 0.15}
              y={top}
              width={0.7}
              height={height}
              className={fill}
            />
          )
        })
      })}
    </svg>
  )
}
