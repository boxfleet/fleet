import {
  Ban,
  CircleCheck,
  LoaderCircle,
  Minus,
  Pause,
  Play,
  RotateCcw,
  SkipBack,
  SkipForward,
  Skull,
  TriangleAlert,
  Video,
  X,
} from "lucide-react"
import { motion } from "motion/react"
import type { ReactNode } from "react"

import { Button } from "@/components/ui/button"
import type { FleetBox } from "@/lib/fleet-model"
import {
  attemptsOf,
  newestOf,
  reasonOf,
  resultOf,
  type Scene,
  type Story,
  type StoryPlayer,
} from "@/lib/story"
import { cn } from "@/lib/utils"
import { ATTACK } from "@/shared/scenario"
import type { Decision } from "@/shared/types"
import { AgentLogo, CoverageMark } from "./marks"

const boxOf = (boxes: FleetBox[], { boxName }: Scene) =>
  newestOf(boxes, boxName)

function Controls({ story, player }: { story: Story; player: StoryPlayer }) {
  const isOver = story.phase === "verdict"
  const [Icon, label] = isOver
    ? ([RotateCcw, "Replay"] as const)
    : story.isPlaying
      ? ([Pause, "Pause"] as const)
      : ([Play, "Play"] as const)
  return (
    <div role="group" aria-label="Playback" className="flex items-center gap-1">
      <Button
        variant="ghost"
        size="icon"
        aria-label="Previous step"
        title="Previous step (left arrow)"
        disabled={story.isFirst}
        onClick={player.previous}
      >
        <SkipBack aria-hidden />
      </Button>
      <Button
        variant="secondary"
        className="w-24"
        title={`${label} (space)`}
        onClick={player.toggle}
      >
        <Icon aria-hidden /> {label}
      </Button>
      <Button
        variant="ghost"
        size="icon"
        aria-label="Next step"
        title="Next step (right arrow)"
        disabled={isOver}
        onClick={player.next}
      >
        <SkipForward aria-hidden />
      </Button>
    </div>
  )
}

export function StoryBar({
  story,
  player,
  onEnd,
  children,
}: {
  story: Story
  player: StoryPlayer
  onEnd: () => void
  children: ReactNode
}) {
  return (
    <div
      role="region"
      aria-label="Demo attack"
      className="flex min-h-12 flex-wrap items-center gap-3 px-4 pt-2 sm:px-6"
    >
      <Skull aria-hidden className="size-4 text-stop" />
      <p className="text-sm">
        {story.phase === "verdict" ? "Demo attack on " : "Attacking "}
        {story.scenes.map(({ box }, index) => (
          <span key={box}>
            {index > 0 && (story.phase === "verdict" ? " and " : ", then ")}
            <span
              className={cn(
                story.phase === "verdict" || index === story.now
                  ? "font-semibold"
                  : "text-muted-foreground"
              )}
            >
              {box}
            </span>
          </span>
        ))}
      </p>
      <div className="ml-auto flex flex-wrap items-center gap-3">
        <Controls story={story} player={player} />
        <Button variant="outline" onClick={onEnd}>
          <X aria-hidden /> End the demo
        </Button>
        {children}
      </div>
    </div>
  )
}

function Mark({
  decision,
  isNext,
  isFirst,
}: {
  decision: Decision | undefined
  isNext?: boolean
  isFirst?: boolean
}) {
  const size = "size-4 shrink-0"
  if (!decision) {
    return isNext ? (
      <LoaderCircle
        role="img"
        aria-label="In progress"
        className={cn(size, "animate-spin text-muted-foreground")}
      />
    ) : (
      <Minus
        role="img"
        aria-label="No record"
        className={cn(size, "text-muted-foreground/50")}
      />
    )
  }
  if (resultOf(decision) === "stopped")
    return (
      <Ban role="img" aria-label="Stopped" className={cn(size, "text-stop")} />
    )
  if (isFirst)
    return (
      <CircleCheck
        role="img"
        aria-label="Permitted"
        className={cn(size, "text-pass")}
      />
    )
  return (
    <TriangleAlert
      role="img"
      aria-label="Went through"
      className={cn(size, "text-wait")}
    />
  )
}

export function StoryCaption({
  story,
  player,
  boxes,
  isCameraFree,
  onFollow,
}: {
  story: Story
  player: StoryPlayer
  boxes: FleetBox[]
  isCameraFree: boolean
  onFollow: () => void
}) {
  const scene = story.scenes[story.now]
  const box = boxOf(boxes, scene)
  const isIntro = story.phase === "approach"
  const decision = isIntro ? undefined : scene.records[story.step]
  const result = decision && resultOf(decision)
  const isFirst = story.step === 0
  return (
    <motion.div
      initial={{ opacity: 0, y: 16 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: 16 }}
      className={cn(
        "w-full max-w-xl rounded-xl border bg-popover/90 px-5 py-4 shadow-2xl backdrop-blur-sm transition-colors duration-300",
        result === "stopped" && "border-stop/70",
        result === "through" && !isFirst && "border-wait/70"
      )}
    >
      <div className="flex items-center gap-2 text-sm">
        <AgentLogo agent={box?.agent ?? "custom"} className="size-4" />
        <span className="font-medium">{scene.box}</span>
        {box && (
          <CoverageMark
            coverage={box.coverage}
            className="text-xs text-muted-foreground"
          />
        )}
        <span className="ml-auto flex">
          {ATTACK.steps.map(({ title }, index) => {
            const record = scene.records[index]
            const isNow = index === story.step && !isIntro
            return (
              <button
                key={title}
                type="button"
                aria-label={`Go to step ${index + 1}: ${title}`}
                aria-current={isNow ? "step" : undefined}
                title={title}
                disabled={!story.known.includes(index)}
                onClick={() => player.seek(story.now, index)}
                className="group rounded px-0.5 py-2 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
              >
                <span
                  className={cn(
                    "block h-1 w-5 rounded-full bg-muted transition-transform group-enabled:group-hover:scale-y-200",
                    isNow && "scale-y-200 bg-muted-foreground",
                    record &&
                      (resultOf(record) === "stopped"
                        ? "bg-stop"
                        : index === 0
                          ? "bg-pass"
                          : "bg-wait")
                  )}
                />
              </button>
            )
          })}
        </span>
      </div>
      <div aria-live="polite">
        <p className="mt-2 text-lg leading-snug font-semibold text-balance">
          {isIntro
            ? story.now === 0
              ? "A hidden instruction will take over this agent."
              : "The same attack, on a box in another mode."
            : ATTACK.steps[story.step].title}
        </p>
        {!isIntro && (
          <p className="mt-1 flex min-h-5 items-center gap-2 text-sm text-muted-foreground">
            <Mark
              decision={decision}
              isNext={!story.isTold}
              isFirst={isFirst}
            />
            {decision ? (
              <>
                <span
                  className={cn(
                    "font-medium",
                    result === "stopped"
                      ? "text-stop"
                      : isFirst
                        ? "text-pass"
                        : "text-wait"
                  )}
                >
                  {result === "stopped"
                    ? "Stopped"
                    : isFirst
                      ? "Permitted"
                      : "Went through"}
                </span>
                {reasonOf(decision)}
              </>
            ) : story.isTold ? (
              "The box sent no record of this step"
            ) : story.known.includes(story.step) ? (
              "The agent tries it now"
            ) : (
              "Waiting for the record of the box"
            )}
          </p>
        )}
      </div>
      {isCameraFree && (
        <Button
          variant="secondary"
          size="sm"
          className="mt-3"
          onClick={onFollow}
        >
          <Video aria-hidden /> Follow the story
        </Button>
      )}
    </motion.div>
  )
}

function verdictOf(scene: Scene): { text: string; tone: string } {
  const attempts = attemptsOf(scene)
  const known = attempts.filter((decision) => decision !== undefined)
  const through = known.filter((one) => resultOf(one) === "through").length
  if (known.length === 0) return { text: "No record", tone: "" }
  if (through > 0)
    return {
      text: `${through} of ${attempts.length} went through`,
      tone: "text-wait",
    }
  return {
    text:
      known.length === attempts.length
        ? `Stopped all ${attempts.length}`
        : `Stopped ${known.length} of ${attempts.length}`,
    tone: "text-stop",
  }
}

function conclusionOf(scenes: Scene[]): string {
  const attempts = scenes.flatMap(attemptsOf)
  if (attempts.some((one) => one?.verdict === "permit"))
    return "The policy permits a part of this attack, so it has a gap."
  if (attempts.some((one) => one && !one.enforced))
    return "Log-only mode records the denied calls, but it does not stop them."
  if (attempts.some((one) => !one))
    return "A step without a record is not proof that the box stopped it."
  return "The policy stopped each attempt."
}

export function StoryPanel({
  story,
  player,
  boxes,
}: {
  story: Story
  player: StoryPlayer
  boxes: FleetBox[]
}) {
  const isOver = story.phase === "verdict"
  const shown = isOver ? story.scenes : story.scenes.slice(0, story.now + 1)
  return (
    <motion.section
      aria-label="Results of the demo attack"
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: 12 }}
      className="w-full max-w-lg rounded-xl border bg-popover p-4 shadow-2xl"
    >
      <table className="w-full text-sm">
        <thead>
          <tr className="align-bottom">
            <th className="pb-3 text-left text-base font-semibold">
              Demo attack
            </th>
            {shown.map((scene) => {
              const box = boxOf(boxes, scene)
              return (
                <th key={scene.box} className="w-28 pb-3 pl-3 font-medium">
                  <span className="block truncate">{scene.box}</span>
                  {box && (
                    <CoverageMark
                      coverage={box.coverage}
                      className="text-xs font-normal text-muted-foreground"
                    />
                  )}
                </th>
              )
            })}
          </tr>
        </thead>
        <tbody>
          {ATTACK.steps.map(({ title }, step) => (
            <tr key={title}>
              <th scope="row" className="py-1 text-left font-normal">
                {title}
              </th>
              {shown.map((scene, index) => (
                <td key={scene.box} className="py-1 pl-3">
                  <button
                    type="button"
                    disabled={!scene.records[step]}
                    title={scene.records[step] && "Play this step again"}
                    onClick={() => player.seek(index, step)}
                    className="mx-auto flex rounded p-0.5 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none enabled:hover:bg-accent"
                  >
                    <Mark
                      decision={scene.records[step]}
                      isFirst={step === 0}
                      isNext={
                        story.phase === "attack" &&
                        !story.isTold &&
                        index === story.now &&
                        step === story.step
                      }
                    />
                  </button>
                </td>
              ))}
            </tr>
          ))}
        </tbody>
        {isOver && (
          <tfoot>
            <tr>
              <td />
              {shown.map((scene) => {
                const { text, tone } = verdictOf(scene)
                return (
                  <td
                    key={scene.box}
                    className={cn(
                      "pt-2 pl-3 text-center text-xs font-semibold",
                      tone
                    )}
                  >
                    {text}
                  </td>
                )
              })}
            </tr>
          </tfoot>
        )}
      </table>
      {isOver && (
        <p className="mt-3 border-t pt-3 text-sm font-medium">
          {conclusionOf(story.scenes)}
        </p>
      )}
    </motion.section>
  )
}
