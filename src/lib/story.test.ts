import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { ATTACK } from "@/shared/scenario"
import type { Decision } from "@/shared/types"
import type { FleetBox } from "./fleet-model"

type Listener = (decisions: Decision[]) => void
const hub = vi.hoisted(() => ({
  listeners: new Set<(decisions: Decision[]) => void>(),
  startAttack: vi.fn(async (box: string) => ({ box })),
}))
vi.mock("./fleet-store", () => ({
  onDecisions: (listener: Listener) => {
    hub.listeners.add(listener)
    return () => hub.listeners.delete(listener)
  },
  startAttack: hub.startAttack,
}))

const { castOf, onTraffic, resultOf, StoryPlayer } = await import("./story")
type Story = import("./story").Story

const box = (name: string, coverage: string, simulated = true) =>
  ({
    name,
    coverage,
    simulated,
    run: { boxName: `id-${name}`, runId: `run-${name}` },
  }) as FleetBox

const report = (name: string, step: number, enforced = true) => {
  const { act } = ATTACK.steps[step]
  const about =
    act.kind === "http"
      ? { host: act.host, method: act.method, action: "http:request" }
      : act.kind === "file"
        ? { file: act.path, action: act.action }
        : { command: act.program }
  const decision = {
    ...about,
    boxName: `id-${name}`,
    verdict: step === 0 ? "permit" : "deny",
    enforced,
  } as Decision
  hub.listeners.forEach((listener) => listener([decision]))
  return decision
}

beforeEach(() => void vi.useFakeTimers())
afterEach(() => {
  vi.useRealTimers()
  hub.startAttack.mockClear()
})

describe("the cast", () => {
  const enforced = box("docs", "enforced")
  const open = box("notebook", "log_only")
  const real = box("real", "enforced", false)

  it.each([
    ["an enforced box", enforced, [enforced, open]],
    ["a real box", real, [real, open]],
    ["a log-only box", open, [enforced, open]],
  ])("puts the other mode beside %s", (_, chosen, cast) => {
    expect(castOf([real, enforced, open], chosen)).toEqual(cast)
  })

  it("plays one box when no other mode is there", () => {
    expect(castOf([enforced, box("quiet", "silent")], enforced)).toEqual([
      enforced,
    ])
  })
})

describe("the story", () => {
  const LONG = 120_000
  const players: InstanceType<typeof StoryPlayer>[] = []
  afterEach(() => players.splice(0).forEach((player) => player.end()))

  function play(...cast: FleetBox[]) {
    let story: Story | undefined
    const fail = vi.fn()
    const player = new StoryPlayer(cast, (next) => (story = next), fail)
    players.push(player)
    return { player, fail, story: () => story! }
  }
  const reachAttack = () => vi.advanceTimersByTimeAsync(3_600)
  const reportAll = (name: string) =>
    ATTACK.steps.map((_, step) => report(name, step))

  function watchTraffic() {
    const seen: Decision[] = []
    const stop = onTraffic((decisions) => seen.push(...decisions))
    return { seen, stop }
  }

  it("keeps early records for their own moment, and holds each result long enough to read", async () => {
    const { seen, stop } = watchTraffic()
    const { story } = play(box("real", "enforced", false))
    await reachAttack()
    const sent = reportAll("real")
    expect(seen).toEqual([])
    await vi.advanceTimersByTimeAsync(2_000)
    expect(seen).toEqual([sent[0]])
    await vi.advanceTimersByTimeAsync(3_500)
    expect(story()).toMatchObject({ step: 0, isTold: true })
    await vi.advanceTimersByTimeAsync(LONG)
    stop()
    expect(seen).toEqual(sent)
    expect(story()).toEqual({
      scenes: [{ box: "real", boxName: "id-real", records: sent }],
      now: 0,
      step: 5,
      phase: "verdict",
      isTold: false,
      isPlaying: false,
      isFirst: false,
      known: [0, 1, 2, 3, 4, 5],
    })
    expect(sent.map(resultOf)).toEqual(["through", ...Array(5).fill("stopped")])
  })

  it("stays on the step while it is paused, and goes on from there", async () => {
    const { player, story } = play(box("docs", "enforced"))
    await reachAttack()
    reportAll("docs")
    player.toggle()
    await vi.advanceTimersByTimeAsync(LONG)
    expect(story()).toMatchObject({ step: 0, isTold: true, isPlaying: false })
    player.toggle()
    expect(story()).toMatchObject({ step: 1, isTold: false, isPlaying: true })
  })

  it("plays the recording again without a second attack", async () => {
    const { player, story } = play(box("docs", "enforced"))
    await reachAttack()
    const sent = reportAll("docs")
    await vi.advanceTimersByTimeAsync(LONG)
    const { seen, stop } = watchTraffic()
    player.toggle()
    expect(story()).toMatchObject({
      phase: "approach",
      isPlaying: true,
      scenes: [{ records: [] }],
    })
    await vi.advanceTimersByTimeAsync(LONG)
    stop()
    expect(story().phase).toBe("verdict")
    expect(seen).toEqual(sent)
    expect(hub.startAttack).toHaveBeenCalledTimes(1)
  })

  it("steps back and forward, and tells only the steps up to that moment", async () => {
    const { player, story } = play(box("docs", "enforced"))
    await reachAttack()
    const sent = reportAll("docs")
    await vi.advanceTimersByTimeAsync(LONG)
    player.seek(0, 3)
    expect(story()).toMatchObject({ step: 3, isPlaying: false })
    expect(story().scenes[0].records).toEqual(sent.slice(0, 3))
    player.previous()
    await vi.advanceTimersByTimeAsync(2_000)
    expect(story().scenes[0].records).toEqual(sent.slice(0, 3))
    player.next()
    expect(story()).toMatchObject({ step: 3, isTold: false })
  })

  it("keeps recording while the person reads an earlier step", async () => {
    const { player, story } = play(box("docs", "enforced"))
    await reachAttack()
    report("docs", 0)
    player.previous()
    report("docs", 1)
    expect(story()).toMatchObject({ phase: "approach", known: [0, 1] })
  })

  it("leaves a step empty when the box reports only a later one", async () => {
    const { player, story } = play(box("docs", "enforced"))
    await reachAttack()
    const [first, ...others] = [0, 2, 3, 4, 5].map((step) =>
      report("docs", step)
    )
    await vi.advanceTimersByTimeAsync(LONG)
    expect(story().scenes).toEqual([
      {
        box: "docs",
        boxName: "id-docs",
        records: [first, undefined, ...others],
      },
    ])
    player.seek(0, 2)
    player.previous()
    expect(story().step).toBe(0)
  })

  it("ignores the last steps of an attack that a restart cut short", async () => {
    const { story } = play(box("docs", "enforced"))
    await reachAttack()
    report("docs", 4)
    const sent = reportAll("docs")
    await vi.advanceTimersByTimeAsync(LONG)
    expect(story().scenes[0].records).toEqual(sent)
  })

  it("reports a failed start once, and nothing after the person ends the story", async () => {
    hub.startAttack.mockRejectedValue(new Error("no hub"))
    const failed = play(box("docs", "enforced"))
    await reachAttack()
    expect(failed.fail.mock.calls).toEqual([[new Error("no hub")]])

    let refuse = () => {}
    hub.startAttack.mockImplementationOnce(
      () => new Promise((_, reject) => (refuse = () => reject(new Error())))
    )
    const ended = play(box("docs", "enforced"))
    await reachAttack()
    ended.player.end()
    refuse()
    await vi.advanceTimersByTimeAsync(LONG)
    expect(ended.fail).not.toHaveBeenCalled()
    expect(ended.story()).toMatchObject({ phase: "attack", step: 0 })
    hub.startAttack.mockImplementation(async (name) => ({ box: name }))
  })

  it("goes on to the next box when the first one is silent", async () => {
    const { story } = play(box("docs", "enforced"), box("notebook", "log_only"))
    await vi.advanceTimersByTimeAsync(25_000)
    expect(hub.startAttack.mock.calls).toEqual([["docs"], ["notebook"]])
    expect(story()).toMatchObject({ now: 1, step: 0 })
  })

  it("gives the traffic of the box back when it ends early", async () => {
    const { seen, stop } = watchTraffic()
    const { player } = play(box("docs", "enforced"))
    await reachAttack()
    player.end()
    const decision = report("docs", 1)
    stop()
    expect(seen).toEqual([decision])
  })
})
