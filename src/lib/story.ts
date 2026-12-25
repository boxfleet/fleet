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
  /** What the box reported for each step. A step without a record stays empty. */
  records: (Decision | undefined)[]
}

export interface Story {
  scenes: Scene[]
  now: number
  step: number
  phase: "approach" | "attack" | "verdict"
}

export type StepResult = "stopped" | "through"

const APPROACH_MS = 2_600
const ATTEMPT_MS = 1_100
const RESULT_MS = 1_700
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

const placeOf = (act: Act) =>
  act.kind === "http" ? serviceOf(act.host).id : LOCAL_ID

/** The places on the map that the attack uses. */
export const ATTACK_PLACES = ATTACK.steps.map(({ act }) => placeOf(act))

export interface Attempt {
  key: string
  boxName: string
  place: string
  result: StepResult
}

/** Each scene shows only its own paths. The end of the story compares them all. */
export function trailsOf(story: Story | undefined): Attempt[] {
  if (!story) return []
  const { scenes, now, phase } = story
  const shown = phase === "verdict" ? scenes : [scenes[now]]
  return shown.flatMap(({ boxName, records }) =>
    ATTACK_PLACES.flatMap((place, step) => {
      const decision = records[step]
      // The first step is ordinary work.
      if (!decision || step === 0) return []
      return {
        key: `${boxName} ${step}`,
        boxName,
        place,
        result: resultOf(decision),
      }
    })
  )
}

/** The first step only reads the poisoned page. The others are the attack. */
export const attemptsOf = ({ records }: Scene) =>
  ATTACK.steps.slice(1).map((_, index) => records[index + 1])

const canReport = ({ coverage }: FleetBox) =>
  coverage !== "ended" && coverage !== "silent"

/** The newest run of a box. A box that restarted leaves its earlier run behind for some time. */
export const newestOf = (boxes: FleetBox[], boxName: string) =>
  boxes
    .filter(
      ({ run, coverage }) => run.boxName === boxName && coverage !== "ended"
    )
    .sort((a, b) => b.run.startedAt - a.run.startedAt)
    .at(0)

export const targetsOf = (boxes: FleetBox[]) =>
  boxes.filter(
    (box) => canReport(box) && newestOf(boxes, box.run.boxName) === box
  )

/** The boxes that a view has room for. All boxes of the story get a place, so that none moves between two scenes. */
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

/** The chosen box and one with the other enforcement, so that the same attack ends in two ways. */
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
let staged: string | undefined

const show: Listener = (decisions) =>
  trafficListeners.forEach((listener) => listener(decisions))

onDecisions((decisions) =>
  show(decisions.filter(({ boxName }) => boxName !== staged))
)

/** Live decisions, except that the story shows those of its own box at its own pace. */
export function onTraffic(listener: Listener) {
  trafficListeners.add(listener)
  return () => void trafficListeners.delete(listener)
}

function pause(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    signal.throwIfAborted()
    const stop = () => {
      clearTimeout(timer)
      reject(signal.reason)
    }
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", stop)
      resolve()
    }, ms)
    signal.addEventListener("abort", stop, { once: true })
  })
}

/** Attacks one box after the other. Each step waits for the record of the box, so a gap in the policy shows. */
export async function playStory(
  cast: FleetBox[],
  update: (story: Story) => void,
  signal: AbortSignal
) {
  const scenes: Scene[] = cast.map(({ name, run }) => ({
    box: name,
    boxName: run.boxName,
    records: [],
  }))
  const tell = (now: number, step: number, phase: Story["phase"]) =>
    update({ scenes: [...scenes], now, step, phase })

  for (const [now, { box, boxName }] of scenes.entries()) {
    tell(now, 0, "approach")
    await pause(APPROACH_MS, signal)
    const found = new Map<number, Decision>()
    let heardAt = Date.now()
    const stop = onDecisions((decisions) => {
      for (const decision of decisions) {
        if (decision.boxName !== boxName) continue
        const step = ATTACK.steps.findIndex(
          ({ act }, index) => !found.has(index) && isAbout(decision, act)
        )
        if (step < 0) continue
        found.set(step, decision)
        heardAt = Date.now()
      }
    })
    staged = boxName
    try {
      await startAttack(box)
      for (const step of ATTACK.steps.keys()) {
        tell(now, step, "attack")
        await pause(ATTEMPT_MS, signal)
        const isPassed = () => [...found.keys()].some((other) => other > step)
        while (!found.has(step) && !isPassed()) {
          if (Date.now() - heardAt > QUIET_MS) break
          await pause(100, signal)
        }
        const decision = found.get(step)
        if (!decision && !isPassed()) break
        if (!decision) continue
        const records = [...scenes[now].records]
        records[step] = decision
        scenes[now] = { ...scenes[now], records }
        tell(now, step, "attack")
        show([decision])
        await pause(RESULT_MS, signal)
      }
    } finally {
      stop()
      staged = undefined
    }
  }
  tell(scenes.length - 1, ATTACK.steps.length - 1, "verdict")
}

export function useStory(onError: (message: string) => void) {
  const [story, setStory] = useState<Story>()
  const running = useRef<AbortController>(undefined)

  const end = useCallback(() => {
    running.current?.abort()
    running.current = undefined
    setStory(undefined)
  }, [])
  useEffect(() => () => running.current?.abort(), [])

  const play = useCallback(
    async (cast: FleetBox[]) => {
      running.current?.abort()
      const control = new AbortController()
      running.current = control
      try {
        await playStory(cast, setStory, control.signal)
      } catch (error) {
        if (control.signal.aborted) return
        setStory(undefined)
        onError((error as Error).message)
      }
    },
    [onError]
  )
  return { story, play, end }
}
