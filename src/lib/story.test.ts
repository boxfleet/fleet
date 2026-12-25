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

const { castOf, onTraffic, playStory, resultOf } = await import("./story")
type Story = Parameters<Parameters<typeof playStory>[1]>[0]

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
  function play(cast: FleetBox[]) {
    let story: Story | undefined
    const control = new AbortController()
    const end = playStory(cast, (next) => (story = next), control.signal)
    end.catch(() => undefined)
    return { control, end, story: () => story! }
  }

  it("keeps early records of a real box for their own moment", async () => {
    const seen: Decision[] = []
    const stop = onTraffic((decisions) => seen.push(...decisions))
    const { story, end } = play([box("real", "enforced", false)])
    await vi.advanceTimersByTimeAsync(2_700)
    const sent = ATTACK.steps.map((_, step) => report("real", step))
    expect(seen).toEqual([])
    await vi.advanceTimersByTimeAsync(1_200)
    expect(seen).toEqual([sent[0]])
    await vi.advanceTimersByTimeAsync(20_000)
    await end
    stop()
    expect(seen).toEqual(sent)
    expect(story()).toEqual({
      scenes: [{ box: "real", boxName: "id-real", records: sent }],
      now: 0,
      step: 5,
      phase: "verdict",
    })
    expect(sent.map(resultOf)).toEqual(["through", ...Array(5).fill("stopped")])
  })

  it("leaves a step empty when the box reports only a later one", async () => {
    const { story, end } = play([box("docs", "enforced")])
    await vi.advanceTimersByTimeAsync(2_700)
    const [first, ...others] = [0, 2, 3, 4, 5].map((step) =>
      report("docs", step)
    )
    await vi.advanceTimersByTimeAsync(25_000)
    await end
    expect(story().scenes).toEqual([
      {
        box: "docs",
        boxName: "id-docs",
        records: [first, undefined, ...others],
      },
    ])
  })

  it("ignores the last steps of an attack that a restart cut short", async () => {
    const { story, end } = play([box("docs", "enforced")])
    await vi.advanceTimersByTimeAsync(2_700)
    report("docs", 4)
    const sent = ATTACK.steps.map((_, step) => report("docs", step))
    await vi.advanceTimersByTimeAsync(25_000)
    await end
    expect(story().scenes).toEqual([
      { box: "docs", boxName: "id-docs", records: sent },
    ])
  })

  it("tells nothing more when it ends during the start request", async () => {
    let answer = () => {}
    hub.startAttack.mockImplementationOnce(
      (box) => new Promise((resolve) => (answer = () => resolve({ box })))
    )
    const { control, story, end } = play([box("docs", "enforced")])
    await vi.advanceTimersByTimeAsync(2_700)
    control.abort()
    answer()
    await expect(end).rejects.toThrow()
    expect(story().phase).toBe("approach")
  })

  it("goes on to the next box when the first one is silent", async () => {
    const { story, control } = play([
      box("docs", "enforced"),
      box("notebook", "log_only"),
    ])
    await vi.advanceTimersByTimeAsync(24_000)
    expect(hub.startAttack.mock.calls).toEqual([["docs"], ["notebook"]])
    expect(story()).toMatchObject({ now: 1, step: 0 })
    control.abort()
  })

  it("gives the traffic of the box back when it ends early", async () => {
    const seen: Decision[] = []
    const stop = onTraffic((decisions) => seen.push(...decisions))
    const { control, end } = play([box("docs", "enforced")])
    await vi.advanceTimersByTimeAsync(2_700)
    control.abort()
    await expect(end).rejects.toThrow()
    const decision = report("docs", 1)
    stop()
    expect(seen).toEqual([decision])
  })
})
