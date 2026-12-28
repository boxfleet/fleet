import type { CopyRun, CopyStage } from "@/shared/types"
import type { OutcomeState } from "./attack-outcomes"

const CLONE_MS = 3_400
const FENCE_MS = 1_900
export const INTRO_MS = CLONE_MS + FENCE_MS

interface Pace {
  /** To read the name and the story. */
  lead: number
  prompt: number
  hijack: number
  /** The way from the agent to the layer, and from the layer to the site. */
  inside: number
  travel: number
  /** Between two steps. */
  rest: number
  /** To read the result before the next attack. */
  hold: number
}

/** The first attack teaches how to read the scene, so it is slower than the others. */
const FIRST: Pace = {
  lead: 1_400,
  prompt: 1_400,
  hijack: 500,
  inside: 600,
  travel: 1_000,
  rest: 1_100,
  hold: 2_200,
}
const NEXT: Pace = {
  lead: 700,
  prompt: 900,
  hijack: 300,
  inside: 500,
  travel: 900,
  rest: 700,
  hold: 1_300,
}
const LEAVE_MS = 300
/** After this time, "previous" starts the same attack again. */
const RESTART_AFTER_MS = 1_500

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
  /** An index into the played attacks. */
  attack: number
  /** How many steps have a result. */
  told: number
  step?: { index: number; age: number; inside: number; travel: number }
  /** How long the sites of this attack are there. */
  sitesAge: number
  /** How far the sites are gone, to make room for the next attack. */
  leaving: number
}

const part = (clock: number, length: number) =>
  Math.min(1, Math.max(0, clock / length))

const paceOf = (index: number) => (index === 0 ? FIRST : NEXT)

const moveMs = (state: OutcomeState, { inside, travel }: Pace) =>
  inside + (state === "through" ? travel : 0)

const lengthOf = ({ steps }: PlayedAttack, pace: Pace) =>
  steps.reduce(
    (sum, state) => sum + moveMs(state, pace),
    pace.lead +
      pace.prompt +
      pace.hijack +
      pace.rest * Math.max(0, steps.length - 1) +
      pace.hold
  )

/** When an attack starts. The index after the last attack gives the end of the play. */
export const startOf = (attacks: PlayedAttack[], index: number) =>
  attacks
    .slice(0, index)
    .reduce((sum, attack, at) => sum + lengthOf(attack, paceOf(at)), INTRO_MS)

export const totalOf = (attacks: PlayedAttack[]) =>
  startOf(attacks, attacks.length)

export const END: Moment = {
  phase: "done",
  clone: 1,
  fence: 1,
  prompt: 1,
  isHijacked: true,
  attack: -1,
  told: Infinity,
  sitesAge: Infinity,
  leaving: 0,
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
    leaving: 0,
  }
  if (clock < INTRO_MS || attacks.length === 0) return intro

  const index = attacks.findIndex((_, at) => clock < startOf(attacks, at + 1))
  if (index < 0) return END

  const pace = paceOf(index)
  const age = clock - startOf(attacks, index)
  const isLast = index === attacks.length - 1
  const left = startOf(attacks, index + 1) - clock
  const prompt = part(age - pace.lead, pace.prompt)
  const attack: Moment = {
    ...intro,
    phase: "attack",
    prompt,
    isHijacked: prompt > 0.85,
    attack: index,
    sitesAge: age,
    leaving: isLast ? 0 : 1 - part(left, LEAVE_MS),
  }
  let stepAge = age - pace.lead - pace.prompt - pace.hijack
  for (const [step, state] of attacks[index].steps.entries()) {
    if (stepAge < 0) break
    attack.step = {
      index: step,
      age: stepAge,
      inside: pace.inside,
      travel: pace.travel,
    }
    if (stepAge >= moveMs(state, pace)) attack.told = step + 1
    stepAge -= moveMs(state, pace) + pace.rest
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

const AWAY_MS = 1_000

const isStill = () => matchMedia("(prefers-reduced-motion: reduce)").matches

/** The clock of the play. It waits at `limit` until the cluster reports the next stage. */
export class Playback {
  private limit = 0
  private attacks: PlayedAttack[] = []
  private clock: number
  private shown: Moment
  private isSkipping = isStill()
  private isPaused = false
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
    this.isPaused = false
    this.tell()
  }

  toggle = () => {
    this.isPaused = !this.isPaused
    this.tell()
  }

  next = () => {
    const { attack } = this.shown
    if (attack < 0) return
    if (attack === this.attacks.length - 1) this.skip()
    else this.start(attack + 1)
  }

  previous = () => {
    const { attack } = this.shown
    if (attack < 0) return
    const age = this.clock - startOf(this.attacks, attack)
    this.start(age > RESTART_AFTER_MS ? attack : Math.max(0, attack - 1))
  }

  private start(attack: number) {
    this.clock = startOf(this.attacks, attack)
    this.shown = momentAt(this.clock, this.attacks)
    this.isPaused = false
    this.tell()
  }

  private tell() {
    this.listeners.forEach((listener) => listener())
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
  getPaused = () => this.isPaused

  private tick = (now: number) => {
    this.frame = requestAnimationFrame(this.tick)
    const gap = now - (this.last ?? now)
    // A browser draws no frame for a tab that nobody sees, so a long gap is time the play missed.
    const passed = this.isPaused ? 0 : gap > AWAY_MS ? gap : Math.min(100, gap)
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
    this.tell()
  }
}
