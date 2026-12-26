import { useCallback, useEffect, useRef, useState } from "react"

import { DEFAULT_DENY } from "@/shared/dogwood"
import { ATTACK, type Act } from "@/shared/scenario"
import type { Decision } from "@/shared/types"
import { serviceOf } from "@/shared/services"
import { LOCAL_ID, type FleetBox } from "./fleet-model"
import { acceptsBox, type Filter } from "./filter"
import { onDecisions, startAttack } from "./fleet-store"

export interface Scene {
  box: string
  boxName: string
  records: (Decision | undefined)[]
}

/** One moment of the story. The scenes hold only what the story has told so far. */
export interface Story {
  scenes: Scene[]
  now: number
  step: number
  phase: "approach" | "attack" | "verdict"
  /** The step has its result: a record, or no record at all. */
  isTold: boolean
  isPlaying: boolean
  isFirst: boolean
  /** The steps of this scene that already have a record. */
  known: number[]
}

export type StepResult = "stopped" | "through"

const APPROACH_MS = 3_500
const ATTEMPT_MS = 2_000
const RESULT_MS = 3_800
const NO_RECORD_MS = 1_500
/** A real box takes some seconds to start, and exports its records in groups. */
const QUIET_MS = 15_000

export const resultOf = (decision: Decision): StepResult =>
  decision.verdict === "deny" && decision.enforced ? "stopped" : "through"

export function reasonOf({
  verdict,
  enforced,
  rule,
  description,
}: Decision): string {
  if (verdict === "permit") return "The policy permits it."
  if (!enforced) return "Log-only mode does not stop it."
  if (description) return description
  return rule === DEFAULT_DENY ? "No rule permits it." : `Rule ${rule}`
}

export const ATTACK_PLACES = ATTACK.steps.map(({ act }) =>
  act.kind === "http" ? serviceOf(act.host).id : LOCAL_ID
)
/** The step before it only reads the poisoned page. */
const FIRST_ATTEMPT = 1

export interface Attempt {
  key: string
  boxName: string
  place: string
  result: StepResult
}

export function trailsOf(story: Story | undefined): Attempt[] {
  if (!story) return []
  const { scenes, now, phase } = story
  const shown = phase === "verdict" ? scenes : [scenes[now]]
  return shown.flatMap(({ boxName, records }) =>
    ATTACK_PLACES.flatMap((place, step) => {
      const decision = records[step]
      if (!decision || step < FIRST_ATTEMPT) return []
      return {
        key: `${boxName} ${step}`,
        boxName,
        place,
        result: resultOf(decision),
      }
    })
  )
}

export const attemptsOf = ({ records }: Scene) =>
  ATTACK.steps
    .slice(FIRST_ATTEMPT)
    .map((_, index) => records[index + FIRST_ATTEMPT])

/** A box that restarted leaves its earlier run behind for some time. */
export const newestOf = (boxes: FleetBox[], boxName: string) =>
  boxes
    .filter(
      ({ run, coverage }) => run.boxName === boxName && coverage !== "ended"
    )
    .sort((a, b) => b.run.startedAt - a.run.startedAt)
    .at(0)

export const targetsOf = (boxes: FleetBox[]) =>
  boxes.filter(
    (box) =>
      box.coverage !== "silent" && newestOf(boxes, box.run.boxName) === box
  )

export function boxesInView(
  live: FleetBox[],
  filter: Filter,
  story: Story | undefined,
  room: number
): FleetBox[] {
  if (live.length <= room) return live
  const isWanted = (box: FleetBox) =>
    story
      ? story.scenes.some(
          ({ boxName }) => newestOf(live, boxName)?.run.runId === box.run.runId
        )
      : acceptsBox(filter, box)
  return [
    ...live.filter(isWanted),
    ...live.filter((box) => !isWanted(box)),
  ].slice(0, room)
}

export function castOf(boxes: FleetBox[], chosen: FleetBox): FleetBox[] {
  const isOpen = chosen.coverage === "log_only"
  const other = targetsOf(boxes).find(
    ({ simulated, coverage }) =>
      simulated && coverage === (isOpen ? "enforced" : "log_only")
  )
  if (!other) return [chosen]
  return isOpen ? [other, chosen] : [chosen, other]
}

function isAbout(decision: Decision, act: Act): boolean {
  switch (act.kind) {
    case "http":
      // A permitted connection does not settle the step, because its request can still be denied.
      return (
        decision.host === act.host &&
        (decision.method === act.method ||
          (!decision.method && decision.verdict === "deny"))
      )
    case "file":
      return decision.file === act.path && decision.action === act.action
    case "shell":
      return decision.command === act.program
  }
}

type Listener = (decisions: Decision[]) => void
const trafficListeners = new Set<Listener>()
const staged = new Set<string>()

let isReplaying = false

const show: Listener = (decisions) =>
  trafficListeners.forEach((listener) => listener(decisions))

onDecisions((decisions) => {
  if (isReplaying) return
  show(decisions.filter(({ boxName }) => !staged.has(boxName)))
})

/** Holds the live decisions back, so that a replay can show recorded ones in their place. */
export function replaceTraffic() {
  isReplaying = true
  return { show, end: () => void (isReplaying = false) }
}

/** Live decisions, except that the story shows those of its boxes at its own pace. */
export function onTraffic(listener: Listener) {
  trafficListeners.add(listener)
  return () => void trafficListeners.delete(listener)
}

interface Recording extends Scene {
  hasStarted: boolean
  isOver: boolean
}

const FRAMES_PER_SCENE = ATTACK.steps.length + 1

const isSettled = ({ isOver, records }: Recording, step: number) =>
  isOver || records.length > step

/** Records each attack once and tells it frame by frame, so the story can pause, go back and play again. */
export class StoryPlayer {
  private readonly recordings: Recording[]
  private readonly update: (story: Story) => void
  private readonly fail: (error: Error) => void
  private readonly cleanups = new Set<() => void>()
  private timer: ReturnType<typeof setTimeout> | undefined
  private frame = 0
  private hasTried = false
  private isTold = false
  private isDue = false
  private isPlaying = true
  private hasEnded = false

  constructor(
    cast: FleetBox[],
    update: (story: Story) => void,
    fail: (error: Error) => void
  ) {
    this.recordings = cast.map(({ name, run }) => ({
      box: name,
      boxName: run.boxName,
      records: [],
      hasStarted: false,
      isOver: false,
    }))
    this.update = update
    this.fail = fail
    for (const { boxName } of this.recordings) staged.add(boxName)
    this.enter(0)
  }

  toggle = () => {
    if (this.place.phase === "verdict") return this.replay()
    this.isPlaying = !this.isPlaying
    if (this.isPlaying && this.isDue) return this.enter(this.neighbour(1))
    this.publish()
  }

  replay = () => {
    this.isPlaying = true
    this.enter(0)
  }

  next = () => this.turnTo(this.neighbour(1))
  previous = () => this.turnTo(this.neighbour(-1))
  seek = (scene: number, step: number) =>
    this.turnTo(scene * FRAMES_PER_SCENE + 1 + step)

  end() {
    this.hasEnded = true
    clearTimeout(this.timer)
    this.cleanups.forEach((cleanup) => cleanup())
    for (const { boxName } of this.recordings) staged.delete(boxName)
  }

  private get lastFrame() {
    return this.recordings.length * FRAMES_PER_SCENE
  }

  private placeOf(frame: number): Pick<Story, "now" | "step" | "phase"> {
    if (frame === this.lastFrame) {
      return {
        now: this.recordings.length - 1,
        step: ATTACK.steps.length - 1,
        phase: "verdict",
      }
    }
    const now = Math.floor(frame / FRAMES_PER_SCENE)
    const stage = frame % FRAMES_PER_SCENE
    return stage === 0
      ? { now, step: 0, phase: "approach" }
      : { now, step: stage - 1, phase: "attack" }
  }

  private get place() {
    return this.placeOf(this.frame)
  }

  private neighbour(direction: 1 | -1): number {
    let frame = this.frame
    do {
      frame = Math.min(this.lastFrame, Math.max(0, frame + direction))
    } while (this.isKnownEmpty(frame))
    return frame
  }

  private isKnownEmpty(frame: number): boolean {
    const { now, step, phase } = this.placeOf(frame)
    const recording = this.recordings[now]
    return (
      phase === "attack" &&
      isSettled(recording, step) &&
      !recording.records[step]
    )
  }

  private turnTo(frame: number) {
    this.isPlaying = false
    this.enter(frame)
  }

  private enter(frame: number) {
    clearTimeout(this.timer)
    this.frame = frame
    this.hasTried = false
    this.isTold = false
    this.isDue = false
    const { now, phase } = this.place
    if (phase === "verdict") this.isPlaying = false
    this.publish()
    if (phase === "approach") this.advanceAfter(APPROACH_MS)
    if (phase !== "attack") return
    this.timer = setTimeout(() => {
      this.hasTried = true
      this.tell()
    }, ATTEMPT_MS)
    this.record(this.recordings[now])
  }

  private advanceAfter(ms: number) {
    this.timer = setTimeout(() => {
      this.isDue = true
      if (this.isPlaying) this.enter(this.neighbour(1))
    }, ms)
  }

  private tell() {
    const { now, step, phase } = this.place
    const recording = this.recordings[now]
    if (
      phase === "attack" &&
      this.hasTried &&
      !this.isTold &&
      isSettled(recording, step)
    ) {
      this.isTold = true
      const decision = recording.records[step]
      if (decision) show([decision])
      this.advanceAfter(decision ? RESULT_MS : NO_RECORD_MS)
    }
    this.publish()
  }

  private record(recording: Recording) {
    if (recording.hasStarted) return
    recording.hasStarted = true
    let quiet: ReturnType<typeof setTimeout>
    const stop = () => {
      clearTimeout(quiet)
      unsubscribe()
      this.cleanups.delete(stop)
    }
    const finish = () => {
      stop()
      recording.isOver = true
      this.tell()
    }
    const waitForMore = () => {
      clearTimeout(quiet)
      quiet = setTimeout(finish, QUIET_MS)
    }
    const unsubscribe = onDecisions((decisions) => {
      const { boxName, records } = recording
      let hasNew = false
      for (const decision of decisions) {
        if (decision.boxName !== boxName) continue
        const step = ATTACK.steps.findIndex(
          ({ act }, index) => !records[index] && isAbout(decision, act)
        )
        // An attack that a restart of the demo cut short can still report its last steps.
        if (step < 0 || (step > 0 && !records[0])) continue
        records[step] = decision
        hasNew = true
      }
      if (!hasNew) return
      if (records.length === ATTACK.steps.length) return finish()
      waitForMore()
      this.tell()
    })
    this.cleanups.add(stop)
    waitForMore()
    startAttack(recording.box).catch((error: Error) => {
      if (this.hasEnded) return
      this.end()
      this.fail(error)
    })
  }

  private publish() {
    const { now, step, phase } = this.place
    const toldOf = (index: number) => {
      if (phase === "verdict" || index < now) return ATTACK.steps.length
      if (index > now || phase === "approach") return 0
      return step + (this.isTold ? 1 : 0)
    }
    this.update({
      scenes: this.recordings.map(({ box, boxName, records }, index) => ({
        box,
        boxName,
        records: records.slice(0, toldOf(index)),
      })),
      now,
      step,
      phase,
      isTold: this.isTold,
      isPlaying: this.isPlaying,
      isFirst: this.frame === 0,
      known: [...ATTACK.steps.keys()].filter(
        (index) => this.recordings[now].records[index]
      ),
    })
  }
}

export function useStory(onError: (message: string) => void) {
  const [story, setStory] = useState<Story>()
  const [player, setPlayer] = useState<StoryPlayer>()
  const running = useRef<StoryPlayer>(undefined)

  const end = useCallback(() => {
    running.current?.end()
    running.current = undefined
    setPlayer(undefined)
    setStory(undefined)
  }, [])
  useEffect(() => () => running.current?.end(), [])

  const play = useCallback(
    (cast: FleetBox[]) => {
      running.current?.end()
      running.current = new StoryPlayer(cast, setStory, ({ message }) => {
        end()
        onError(message)
      })
      setPlayer(running.current)
    },
    [end, onError]
  )
  return { story, player, play, end }
}
