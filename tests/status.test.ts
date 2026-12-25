import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, expect, it, vi } from "vitest"

import {
  ControlPlane,
  logsRequest,
  type ControlInput,
} from "../server/box-records.ts"
import { Fleet } from "../server/fleet.ts"
import { decodeProtobuf, encodeProtobuf } from "../server/otlp.ts"
import { StatusStore } from "../server/status-store.ts"

const START = 1_798_156_000_000
let directory: string
let now: number
const clock = () => now

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "strands-fleet-"))
  now = START
  vi.useFakeTimers({ now: START, toFake: ["Date"] })
})
afterEach(() => {
  vi.useRealTimers()
  rmSync(directory, { recursive: true })
})

const waitFor = (ms: number) => {
  now += ms
  vi.setSystemTime(now)
}

function report(
  fleet: Fleet,
  boxName: string,
  runId: string,
  ...inputs: ControlInput[]
) {
  const plane = new ControlPlane()
  const control = inputs.map((input) => plane.record(input))
  const request = logsRequest({ boxName, runId }, { policy: [], control })
  fleet.ingest(decodeProtobuf("logs", encodeProtobuf("logs", request)))
}

const started: ControlInput = { operation: "box_started", subject: "box" }
const working: ControlInput = { operation: "workload_started", subject: "box" }
const installed: ControlInput = {
  operation: "policy_installed",
  subject: "fleet-r1-00000000.dw",
  enforcement: "enforce",
}
const stopped: ControlInput = { operation: "box_stopped", subject: "box" }

function restart(fleet: Fleet): Fleet {
  new StatusStore(directory).save(fleet.status())
  const next = new Fleet(clock)
  next.restore(new StatusStore(directory).load())
  return next
}

it("keeps a running real box and its name over a hub restart", () => {
  const fleet = new Fleet(clock)
  const profile = {
    boxName: "box-a",
    name: "checkout",
    group: "Payments",
    agent: "codex",
    simulated: false,
  } as const
  fleet.register(profile)
  fleet.register({ ...profile, boxName: "box-sim", simulated: true })
  report(fleet, "box-a", "real", started, installed, working)
  report(fleet, "box-sim", "sim", started, installed, working)
  report(fleet, "box-b", "ended", started, installed, working, stopped)

  const { runs, profiles } = restart(fleet).snapshot()

  expect(profiles).toEqual([profile])
  expect(runs).toEqual([
    {
      runId: "real",
      boxName: "box-a",
      phase: "running",
      startedAt: START,
      lastSeenAt: START,
      permits: 0,
      denies: 0,
      policy: {
        subject: "fleet-r1-00000000.dw",
        enforcement: "enforce",
        at: START,
      },
    },
  ])
})

it("drops a run that ended while the hub was down after its box runs again", () => {
  const before = new Fleet(clock)
  report(before, "box-a", "old", started, installed, working)
  report(before, "box-b", "lost", started, installed, working)
  const fleet = restart(before)

  waitFor(5_000)
  report(fleet, "box-a", "new", started, installed, working)
  fleet.takeDelta()
  expect(fleet.snapshot().runs.map((run) => run.runId)).toEqual([
    "old",
    "lost",
    "new",
  ])

  waitFor(90_000)
  expect(fleet.takeDelta()?.removedRuns).toEqual(["old"])
  expect(fleet.snapshot().runs.map((run) => run.runId)).toEqual(["lost", "new"])

  waitFor(24 * 60 * 60_000)
  expect(fleet.takeDelta()?.removedRuns).toEqual(["lost", "new"])
})

it("starts empty when the status file is damaged", () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => undefined)
  writeFileSync(join(directory, "status.json"), "{")
  const store = new StatusStore(directory)
  expect(store.load()).toEqual({ runs: [], profiles: [] })
  expect(error).toHaveBeenCalledOnce()

  store.save({ runs: [], profiles: [] })
  expect(readFileSync(join(directory, "status.json"), "utf8")).toBe(
    '{"runs":[],"profiles":[]}'
  )
  error.mockRestore()
})
