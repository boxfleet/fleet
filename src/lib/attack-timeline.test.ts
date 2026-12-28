import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import {
  INTRO_MS,
  limitOf,
  momentAt,
  Playback,
  startOf,
  totalOf,
  type PlayedAttack,
} from "./attack-timeline"

const ATTACKS: PlayedAttack[] = [
  { id: "first", steps: ["through"] },
  { id: "second", steps: ["stopped", "through"] },
]

describe("the play of a copy", () => {
  it("starts the pod, closes Box, then tells each step in order", () => {
    const told: string[] = []
    for (let clock = 0; clock < totalOf(ATTACKS) + 20; clock += 20) {
      const { phase, attack, told: count } = momentAt(clock, ATTACKS)
      const text = phase === "attack" ? `${attack}:${count}` : phase
      if (told.at(-1) !== text) told.push(text)
    }
    expect(told).toEqual([
      ...["clone", "fence", "0:0", "0:1"],
      ...["1:0", "1:1", "1:2", "done"],
    ])
  })

  it("holds each result, and clears the scene before the next attack", () => {
    const second = startOf(ATTACKS, 1)
    expect(momentAt(second - 2_100, ATTACKS)).toMatchObject({
      attack: 0,
      told: 1,
      leaving: 0,
    })
    expect(momentAt(second - 30, ATTACKS).leaving).toBeCloseTo(0.9)
    expect(momentAt(second, ATTACKS)).toMatchObject({ attack: 1, leaving: 0 })
    expect(momentAt(totalOf(ATTACKS) - 30, ATTACKS)).toMatchObject({
      told: 2,
      leaving: 0,
    })
  })

  it("does not show more of the pod than the cluster reported", () => {
    const at = (stage: "job_created" | "setting_up" | "attacking") =>
      momentAt(limitOf({ state: "running", stage }), ATTACKS)
    expect(at("job_created").clone).toBeLessThan(0.28)
    expect(at("setting_up").clone).toBeLessThan(0.5)
    expect(at("attacking").phase).toBe("fence")
    expect(limitOf({ state: "queued" })).toBe(0)
  })
})

describe("the clock", () => {
  let now = 0
  let frame: FrameRequestCallback | undefined
  const run = (ms: number) => {
    for (const end = now + ms; now < end;) frame?.((now += 50))
  }
  const useMotion = (matches: boolean) =>
    vi.stubGlobal("matchMedia", () => ({ matches }))

  beforeEach(() => {
    now = 0
    vi.stubGlobal("requestAnimationFrame", (next: FrameRequestCallback) => {
      frame = next
      return 1
    })
    vi.stubGlobal("cancelAnimationFrame", () => (frame = undefined))
    useMotion(false)
  })
  afterEach(() => vi.unstubAllGlobals())

  it("waits for the cluster, then plays to the end", () => {
    const playback = new Playback()
    playback.subscribe(() => {})
    playback.follow([], limitOf({ state: "running", stage: "job_created" }))
    run(60_000)
    expect(playback.getMoment().phase).toBe("clone")
    playback.follow(ATTACKS, Infinity)
    run(totalOf(ATTACKS) + 200)
    expect(playback.getMoment().phase).toBe("done")
  })

  it("plays on while nobody sees the tab", () => {
    const playback = new Playback()
    playback.subscribe(() => {})
    playback.follow(ATTACKS, Infinity)
    run(100)
    frame?.((now += totalOf(ATTACKS)))
    expect(playback.getMoment().phase).toBe("done")
  })

  it("does not pass the cluster while nobody sees the tab", () => {
    const playback = new Playback()
    playback.subscribe(() => {})
    playback.follow([], limitOf({ state: "running", stage: "job_created" }))
    run(100)
    frame?.((now += 60_000))
    expect(playback.getMoment().phase).toBe("clone")
  })

  it("skips to the result, but not before there is one", () => {
    const playback = new Playback()
    playback.subscribe(() => {})
    playback.follow([], limitOf({ state: "running", stage: "attacking" }))
    playback.skip()
    run(200)
    expect(playback.getMoment().phase).toBe("fence")
    playback.follow(ATTACKS, Infinity)
    run(100)
    expect(playback.getMoment().phase).toBe("done")
  })

  it("does not move for a person who prefers less motion", () => {
    useMotion(true)
    const playback = new Playback({ isReplay: true })
    playback.subscribe(() => {})
    playback.follow(ATTACKS, Infinity)
    run(100)
    expect(playback.getMoment().phase).toBe("done")
  })

  it("stops when paused, and moves from attack to attack", () => {
    const playback = new Playback({ isReplay: true })
    playback.subscribe(() => {})
    playback.next()
    expect(playback.getMoment().phase).toBe("fence")
    playback.follow(ATTACKS, Infinity)
    run(200)
    playback.toggle()
    run(60_000)
    expect(playback.getMoment()).toMatchObject({ attack: 0, told: 0 })

    playback.next()
    expect(playback.getPaused()).toBe(false)
    expect(playback.getMoment().attack).toBe(1)
    run(1_000)
    playback.previous()
    expect(playback.getMoment().attack).toBe(0)
    run(3_000)
    playback.previous()
    expect(playback.exact).toMatchObject({ attack: 0, sitesAge: 0 })

    playback.next()
    playback.next()
    run(100)
    expect(playback.getMoment().phase).toBe("done")
  })

  it("replays an attack without a new pod", () => {
    const playback = new Playback({ isReplay: true })
    expect(playback.getMoment()).toMatchObject({ clone: 1, fence: 1 })
    expect(INTRO_MS).toBeGreaterThan(0)
  })
})
