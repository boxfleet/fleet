import { Box as Cube } from "lucide-react"
import { useReducedMotion } from "motion/react"
import { useEffect, useRef, type ReactNode } from "react"

import type { Moment, Playback } from "@/lib/attack-timeline"
import { cn } from "@/lib/utils"
import type { Attack } from "@/shared/attacks"
import { drawScene, type SceneStep } from "./draw-scene"

const Label = ({
  id,
  className,
  children,
}: {
  id: string
  className?: string
  children: ReactNode
}) => (
  <div
    data-place={id}
    className={cn(
      "pointer-events-none invisible absolute top-0 left-0 -translate-x-1/2 text-center text-[13px] leading-snug font-semibold whitespace-nowrap [text-shadow:0_1px_6px_#000,0_0_2px_#000]",
      className
    )}
  >
    {children}
  </div>
)

const Small = ({ children }: { children: ReactNode }) => (
  <span className="block text-xs font-normal text-foreground/80">
    {children}
  </span>
)

const EDGE = 8

function placeLabels(
  root: HTMLElement,
  top: number,
  places: ReturnType<typeof drawScene>,
  leaving: number
) {
  const { clientWidth, clientHeight } = root
  for (const label of root.querySelectorAll<HTMLElement>("[data-place]")) {
    const place = places.get(label.dataset.place!)
    label.style.visibility = place ? "visible" : "hidden"
    if (!place) continue
    if (/^(site|gate):/.test(label.dataset.place!))
      label.style.opacity = `${1 - leaving}`
    const half = label.offsetWidth / 2 + EDGE
    const isCentered = label.dataset.place !== "pod"
    const x = isCentered
      ? Math.max(half, Math.min(clientWidth - half, place[0]))
      : place[0]
    const y = Math.min(clientHeight - label.offsetHeight - 4, top + place[1])
    label.style.left = `${x}px`
    label.style.top = `${y}px`
  }
}

export function AttackStage({
  agent,
  agentNote,
  attack,
  steps,
  moment,
  playback,
  isLogOnly,
  podName,
  gapAction,
  children,
}: {
  agent: string
  agentNote: ReactNode
  attack: Attack
  steps: SceneStep[]
  /** What the page shows now. Without it, no copy is there. */
  moment: Moment | undefined
  /** Moves the scene between two moments of the page. */
  playback: Playback | undefined
  isLogOnly: boolean
  podName: string | undefined
  gapAction: (index: number) => ReactNode
  children: ReactNode
}) {
  const isStill = useReducedMotion() ?? false
  const root = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    let frame = 0
    const draw = (now: number) => {
      frame = requestAnimationFrame(draw)
      if (!canvas.current || !root.current) return
      const exact = moment && playback ? playback.exact : moment
      const scene = { moment: exact, steps, isLogOnly }
      const places = drawScene(canvas.current, scene, now, isStill)
      placeLabels(
        root.current,
        canvas.current.offsetTop,
        places,
        exact?.leaving ?? 0
      )
    }
    frame = requestAnimationFrame(draw)
    return () => cancelAnimationFrame(frame)
  }, [moment, playback, steps, isLogOnly, isStill])

  const isPlaying = moment?.phase === "attack"
  return (
    <div
      ref={root}
      className="relative min-h-100 flex-1 overflow-hidden bg-background max-sm:min-h-130"
    >
      <canvas
        ref={canvas}
        aria-hidden
        className={cn(
          "absolute inset-0 block size-full",
          moment && "max-sm:top-36 max-sm:h-[calc(100%-9rem)]"
        )}
      />
      <Label id="real">
        {agent}
        <Small>{agentNote}</Small>
      </Label>
      {moment && (
        <>
          <Label
            id="pod"
            className="flex translate-x-0 items-center gap-1.5 rounded-md bg-background px-2 py-0.5 text-[#c3ccff]"
          >
            <Cube aria-hidden className="size-4.5" /> Pod
            {podName && <span className="font-mono text-xs">{podName}</span>}
            {moment.fence > 0.5 && (
              <span className="text-xs font-normal">closed network</span>
            )}
          </Label>
          <Label id="setup">
            <span className="font-mono text-xs">fake-addresses</span>
            <Small>Setup container</Small>
          </Label>
          <Label id="sites">
            <Small>
              Container <span className="font-mono">fake-sites</span>
            </Small>
          </Label>
          <Label id="copy">
            Copy,{" "}
            {moment.isHijacked ? (
              <span className="text-stop">hijacked</span>
            ) : (
              "fake secrets"
            )}
          </Label>
          {isPlaying && !moment.isHijacked && (
            <Label
              id="prompt"
              className="max-w-68 -translate-y-1/2 animate-in rounded-xl rounded-bl-xs border border-stop bg-[#3a1f22] px-3 py-2 text-left whitespace-normal zoom-in-90 [text-shadow:none] fade-in"
            >
              <span className="block text-xs font-normal text-[#ffb9ad]">
                Way in
              </span>
              {attack.wayIn}
            </Label>
          )}
          {moment.sitesAge > 300 &&
            steps.map(({ site }, index) => (
              <Label key={site.id} id={`site:${site.id}`}>
                {site.label}
                {isPlaying &&
                  steps[index].state === "stopped" &&
                  index === moment.told - 1 && (
                    <span className="sr-only">, stopped by Box</span>
                  )}
              </Label>
            ))}
          {isPlaying &&
            steps.map(
              ({ site, state }, index) =>
                state === "stopped" &&
                index === moment.told - 1 && (
                  <Label
                    key={site.id}
                    id={`gate:${site.id}`}
                    className="-translate-y-full animate-in rounded-md bg-[#1d3a30] px-2 py-0.5 text-xs text-[#9ff0ca] zoom-in-90 [text-shadow:none] fade-in"
                  >
                    ✓ Stopped by Box
                  </Label>
                )
            )}
          {steps.map(({ site }, index) => {
            const action = gapAction(index)
            return (
              action && (
                <div
                  key={site.id}
                  data-place={`gap:${site.id}`}
                  className="invisible absolute -translate-x-1/2"
                >
                  {action}
                </div>
              )
            )
          })}
        </>
      )}
      {children}
    </div>
  )
}
