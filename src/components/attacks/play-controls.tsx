import { Pause, Play, SkipBack, SkipForward } from "lucide-react"
import { useEffect, useSyncExternalStore } from "react"

import { Button } from "@/components/ui/button"
import type { Playback } from "@/lib/attack-timeline"

export function PlayControls({
  playback,
  hasMany,
  canStep,
}: {
  playback: Playback
  /** More than one attack plays. */
  hasMany: boolean
  /** The attacks started, so there is one to go to. */
  canStep: boolean
}) {
  const isPaused = useSyncExternalStore(playback.subscribe, playback.getPaused)

  useEffect(() => {
    const control = (event: KeyboardEvent) => {
      const isOnControl =
        event.target instanceof Element &&
        event.target.closest(
          "button, a, input, textarea, summary, [role=tab], [role=dialog]"
        )
      if (isOnControl || event.defaultPrevented) return
      if (event.key === " ") playback.toggle()
      else if (event.key === "ArrowRight") playback.next()
      else if (event.key === "ArrowLeft") playback.previous()
      else return
      event.preventDefault()
    }
    window.addEventListener("keydown", control)
    return () => window.removeEventListener("keydown", control)
  }, [playback])

  return (
    <div
      role="group"
      aria-label="Playback"
      className="flex flex-wrap items-center justify-end gap-1.5"
    >
      {hasMany && (
        <Button
          variant="ghost"
          size="icon"
          aria-label="Previous attack"
          title="Previous attack (left arrow)"
          disabled={!canStep}
          onClick={playback.previous}
        >
          <SkipBack aria-hidden />
        </Button>
      )}
      <Button
        variant="secondary"
        className="w-24"
        title={`${isPaused ? "Play" : "Pause"} (space)`}
        onClick={playback.toggle}
      >
        {isPaused ? <Play aria-hidden /> : <Pause aria-hidden />}
        {isPaused ? "Play" : "Pause"}
      </Button>
      {hasMany && (
        <Button
          variant="ghost"
          size="icon"
          aria-label="Next attack"
          title="Next attack (right arrow)"
          disabled={!canStep}
          onClick={playback.next}
        >
          <SkipForward aria-hidden />
        </Button>
      )}
      <Button variant="secondary" onClick={playback.skip}>
        Skip to the result
      </Button>
    </div>
  )
}
