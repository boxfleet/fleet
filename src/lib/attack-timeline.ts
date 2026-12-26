import type { CopyRun, CopyStage } from "@/shared/types"
import type { OutcomeState } from "./attack-outcomes"

const CLONE_MS = 3_400
const FENCE_MS = 1_900
export const INTRO_MS = CLONE_MS + FENCE_MS

const PROMPT_MS = 800
const PAUSE_MS = 200
/** The way from the agent to the layer, and from the layer to the site. */
export const INSIDE_MS = 360
export const TRAVEL_MS = 780

/** Long enough to read the story of one attack, and short enough to watch all of them. */
const PACES = {
  full: { lead: 1_100, rest: 950 },
  brief: { lead: 250, rest: 520 },
}
const MAX_FULL_ATTACKS = 3

export interface PlayedAttack {
  id: string
  steps: OutcomeState[]
}

/** One moment of the play. The numbers from 0 to 1 are how far a part is. */
export interface Moment {
  phase: "clone" | "fence" | "attack" | "done"
  clone: number
  fence: number
  prompt: number
  isHijacked: boolean
  /** The place of the attack in the list. */
  attack: number
  /** How many steps have a result. */
  told: number
  step?: { index: number; age: number }
  /** How long the sites of this attack are there. */
  sitesAge: number
}

const part = (clock: number, length: number) =>
  Math.min(1, Math.max(0, clock / length))

const paceOf = (attacks: PlayedAttack[]) =>
  attacks.length > MAX_FULL_ATTACKS ? PACES.brief : PACES.full

const moveMs = (state: OutcomeState) =>
  INSIDE_MS + (state === "through" ? TRAVEL_MS : 0)

const lengthOf = ({ steps }: PlayedAttack, { lead, rest }: typeof PACES.full) =>
  steps.reduce(
    (sum, state) => sum + moveMs(state) + rest,
    lead + PROMPT_MS + PAUSE_MS
  )

export const totalOf = (attacks: PlayedAttack[]) =>
  attacks.reduce(
    (sum, attack) => sum + lengthOf(attack, paceOf(attacks)),
    INTRO_MS
  )

export const END: Moment = {
  phase: "done",
  clone: 1,
  fence: 1,
  prompt: 1,
  isHijacked: true,
  attack: -1,
  told: Infinity,
  sitesAge: Infinity,
}

export function momentAt(clock: number, attacks: PlayedAttack[]): Moment {
  const intro: Moment = {
    phase: clock < CLONE_MS ? "clone" : "fence",
    clone: part(clock, CLONE_MS),
    fence: part(clock - CLONE_MS, FENCE_MS),
    prompt: 0,
    isHijacked: false,
    attack: -1,
    told: 0,
    sitesAge: 0,
  }
  if (clock < INTRO_MS || attacks.length === 0) return intro

  const pace = paceOf(attacks)
  let age = clock - INTRO_MS
  let index = 0
  while (index < attacks.length && age >= lengthOf(attacks[index], pace))
    age -= lengthOf(attacks[index++], pace)
  if (index === attacks.length) return END

  const prompt = part(age - pace.lead, PROMPT_MS)
  const attack: Moment = {
    ...intro,
    phase: "attack",
    prompt,
    isHijacked: prompt > 0.85,
    attack: index,
    sitesAge: age,
  }
  let stepAge = age - pace.lead - PROMPT_MS - PAUSE_MS
  for (const [step, state] of attacks[index].steps.entries()) {
    if (stepAge < 0) break
    attack.step = { index: step, age: stepAge }
    if (stepAge >= moveMs(state)) attack.told = step + 1
    stepAge -= moveMs(state) + pace.rest
  }
  return attack
}

/** How far the pod may be drawn at each stage, so that the scene never shows what did not happen yet. */
const DRAWN: Record<CopyStage, number> = {
  looking_up: 0,
  job_created: 0.26 * CLONE_MS,
  setting_up: 0.47 * CLONE_MS,
  sites_running: 0.7 * CLONE_MS,
  attacking: INTRO_MS - 1,
}

export function limitOf({ state, stage }: Pick<CopyRun, "state" | "stage">) {
  if (state === "done") return Infinity
  return state === "running" && stage ? DRAWN[stage] : 0
}

const isSame = (a: Moment, b: Moment) =>
  a.phase === b.phase &&
  a.attack === b.attack &&
  a.told === b.told &&
  a.step?.index === b.step?.index &&
  a.isHijacked === b.isHijacked &&
  a.prompt > 0 === b.prompt > 0 &&
  // The list of containers follows the clone in steps.
  Math.floor(a.clone * 50) === Math.floor(b.clone * 50) &&
  a.fence > 0.85 === b.fence > 0.85

const isStill = () => matchMedia("(prefers-reduced-motion: reduce)").matches

/** The clock of the play. It waits at `limit` until the cluster reports the next stage. */
export class Playback {
  private limit = 0
  private attacks: PlayedAttack[] = []
  private clock: number
  private shown: Moment
  private isSkipping = isStill()
  private last?: number
  private frame = 0
  private readonly listeners = new Set<() => void>()

  /** A replay starts after the pod and its layer are there. */
  constructor({ isReplay = false } = {}) {
    this.clock = isReplay ? INTRO_MS : 0
    this.shown = momentAt(this.clock, [])
  }

  /** What to play, and how far the clock may go now. */
  follow(attacks: PlayedAttack[], limit: number) {
    this.attacks = attacks
    this.limit = limit
  }

  skip = () => {
    this.isSkipping = true
  }

  /** Every detail of this moment, for the scene. */
  get exact(): Moment {
    return this.shown.phase === "done"
      ? END
      : momentAt(this.clock, this.attacks)
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    if (this.listeners.size === 1) {
      this.last = undefined
      this.frame = requestAnimationFrame(this.tick)
    }
    return () => {
      this.listeners.delete(listener)
      if (this.listeners.size === 0) cancelAnimationFrame(this.frame)
    }
  }

  /** Changes only when the page has something new to say. */
  getMoment = () => this.shown

  private tick = (now: number) => {
    this.frame = requestAnimationFrame(this.tick)
    const passed = Math.min(100, now - (this.last ?? now))
    this.last = now
    this.clock = Math.min(
      this.isSkipping ? Infinity : this.clock + passed,
      Math.max(this.clock, this.limit)
    )
    const next =
      this.clock >= totalOf(this.attacks) && this.attacks.length > 0
        ? END
        : momentAt(this.clock, this.attacks)
    if (isSame(next, this.shown)) return
    this.shown = next
    this.listeners.forEach((listener) => listener())
  }
}
