import { describe, expect, it, vi } from "vitest"

import { ReplayPlayer } from "../src/lib/replay-player.ts"
import { parsePolicy } from "../src/shared/dogwood.ts"
import type { CallKind, PolicyReplay } from "../src/shared/policy-change.ts"
import {
  callsOf,
  changesOf,
  spanText,
  tallyOf,
  unusedDoors,
} from "../src/shared/replay.ts"

const kind = (
  host: string,
  before: CallKind["before"],
  after: CallKind["after"],
  more: Partial<CallKind> = {}
): CallKind => ({ host, port: 443, before, after, ...more })

const REPLAY: PolicyReplay = {
  boxVersion: "0.4.1",
  rev: 2,
  boxes: ["docs", "triage"],
  kinds: [
    kind("github.com", "permit", "permit", { method: "GET" }),
    kind("content.dropboxapi.com", "permit", "deny", {
      method: "POST",
      rule: "observed_connections",
    }),
    kind("dropbox.com", "permit", "deny", { method: "GET" }),
    kind("npmjs.org", "deny", "deny"),
    kind("pypi.org", "deny", "permit"),
    kind("slack.com", "permit", "unknown", { unsure: "an earlier policy" }),
  ],
  calls: [
    [1000, 0, 0],
    [1100, 0, 1],
    [1200, 1, 1],
    [1300, 0, 2],
    [1400, 0, 3],
    [1500, 1, 4],
    [901_500, 1, 5],
  ],
}

describe("a replay of recorded calls", () => {
  const calls = callsOf(REPLAY)

  it("counts each call by what the new policy does with it", () => {
    expect(tallyOf(calls)).toEqual({
      works: 1,
      breaks: 3,
      blocked: 1,
      opens: 1,
      unsure: 1,
    })
  })

  it("groups the hosts of one app into one loss for each agent", () => {
    expect(changesOf(calls, "breaks")).toEqual([
      {
        boxName: "docs",
        app: "dropbox",
        calls: 2,
        methods: ["POST", "GET"],
        rules: ["observed_connections"],
      },
      {
        boxName: "triage",
        app: "dropbox",
        calls: 1,
        methods: ["POST"],
        rules: ["observed_connections"],
      },
    ])
  })

  it("plays a quiet quarter of an hour as a short pause", () => {
    const quiet = [0, 1, 2, 3].map((index): [number, number, number] => [
      index === 3 ? 900_000 : index,
      0,
      0,
    ])
    const busy = Array.from(
      { length: 100 },
      (_, index): [number, number, number] => [900_001 + index * 1000, 0, 0]
    )
    const moments = callsOf({ ...REPLAY, calls: [...quiet, ...busy] }).map(
      ({ moment }) => moment
    )
    expect(moments[0]).toBe(0)
    expect(moments.at(-1)).toBe(1)
    expect(moments[3] - moments[2]).toBeLessThan(0.35)
  })

  it("plays one call, or calls of the same moment", () => {
    const at = (...times: number[]) =>
      callsOf({ ...REPLAY, calls: times.map((time) => [time, 0, 0]) }).map(
        ({ moment }) => moment
      )
    expect([at(), at(5), at(5, 5)]).toEqual([[], [0], [0, 0]])
  })
})

it("names the hosts that a policy closes and that no agent called", () => {
  const allow = (...hosts: string[]) =>
    parsePolicy(
      ["net:connect", "http:request"]
        .map(
          (action) => `@id("${action}")
permit (principal, action == Box::Action::"${action}", resource)
when { ${hosts.map((host) => `context.input.host == "${host}"`).join(" || ")} };`
        )
        .join("\n")
    )
  const open = allow("github.com", "pypi.org", "huggingface.co")
  const closed = allow("github.com")
  const calls = callsOf({
    ...REPLAY,
    kinds: [kind("pypi.org", "permit", "deny")],
    calls: [[1, 0, 0]],
  })
  expect(unusedDoors(open, closed, calls)).toEqual(["huggingface.co"])
  expect(unusedDoors(closed, closed, calls)).toEqual([])
})

it("says how much time the calls cover", () => {
  const spans = [0, 40, 141, 3600, 7200].map((s) => spanText(0, s * 1000))
  expect(spans).toEqual([
    "1 second",
    "40 seconds",
    "2 minutes",
    "60 minutes",
    "2 hours",
  ])
})

describe("the player", () => {
  function play(still = false) {
    const frames: FrameRequestCallback[] = []
    let now = 0
    vi.stubGlobal("performance", { now: () => now })
    vi.stubGlobal("requestAnimationFrame", (frame: FrameRequestCallback) =>
      frames.push(frame)
    )
    vi.stubGlobal("cancelAnimationFrame", () => {})
    const player = new ReplayPlayer(callsOf(REPLAY))
    const launched: number[] = []
    player.onCalls((calls) => launched.push(...calls.map(({ at }) => at)))
    player.run(still)
    const pass = (ms: number) => {
      for (let passed = 0; passed < ms; passed += 100) {
        now += 100
        frames.shift()?.(now)
      }
    }
    return { player, launched, pass }
  }
  const times = REPLAY.calls.map(([at]) => at)

  it("plays every call once, in order, and then stops", () => {
    const { player, launched, pass } = play()
    pass(20_000)
    expect(launched).toEqual(times)
    expect(player.playback()).toEqual({
      played: 7,
      isPlaying: false,
      isOver: true,
    })
  })

  it("plays again from the start", () => {
    const { player, launched, pass } = play()
    pass(20_000)
    player.toggle()
    pass(20_000)
    expect(launched).toEqual([...times, ...times])
  })

  it("moves without playing the calls in between, and starts again from the end", () => {
    const { player, launched, pass } = play()
    player.seek(1)
    pass(5_000)
    expect(launched).toEqual([])
    expect(player.playback()).toEqual({
      played: 7,
      isPlaying: false,
      isOver: false,
    })
    player.toggle()
    pass(20_000)
    expect(launched).toEqual(times)
  })

  it("holds still while it is paused", () => {
    const { player, pass } = play()
    pass(500)
    player.toggle()
    const paused = player.playback()
    pass(5_000)
    expect(player.playback()).toBe(paused)
  })

  it("goes to the result when a person wants less motion", () => {
    const { player, pass } = play(true)
    pass(200)
    expect(player.playback().isOver).toBe(true)
  })
})
