import { describe, expect, it } from "vitest"

import type { FleetBox } from "./fleet-model"
import { newTrend, type Trend } from "@/shared/trend"
import type { FleetView } from "./fleet-store"
import { effectOfBlock, flowsOf, type Flow } from "./flows"

const MINUTE = 60_000

describe("the path from a box to an app", () => {
  const now = 30 * MINUTE
  const box = { run: { boxName: "open" }, coverage: "enforced" } as FleetBox
  const calls = (count: number, at = now): Trend => {
    const trend = newTrend(at)
    trend.counts[trend.counts.length - 1] = count
    return trend
  }
  const route = (host: string, permits: Trend, open?: string[]) => ({
    boxName: "open",
    host,
    permits,
    denies: calls(1),
    open,
  })
  const flowOf = (...routes: ReturnType<typeof route>[]) =>
    flowsOf(
      { now, routes: new Map(routes.map((r) => [r.host, r])) } as FleetView,
      [box]
    )
  const before = calls(9, now - 2 * MINUTE)

  it.each([
    {
      name: "closes at the first block, while older calls still count",
      routes: [route("example.com", before)],
      want: { app: "example.com", permits: 9, denies: 1, isOpen: false },
    },
    {
      name: "stays open while one method gets through",
      routes: [route("example.com", before, ["GET"])],
      want: { app: "example.com", permits: 9, denies: 1, isOpen: true },
    },
    {
      name: "closes when the last permitted call is too old to count",
      routes: [route("example.com", calls(9, now - 20 * MINUTE), ["GET"])],
      want: { app: "example.com", permits: 0, denies: 1, isOpen: false },
    },
    {
      name: "stays open while one host of the app gets through",
      routes: [
        route("github.com", before, ["GET"]),
        route("api.github.com", before),
      ],
      want: { app: "github", permits: 18, denies: 2, isOpen: true },
    },
  ])("$name", ({ routes, want }) => {
    expect(flowOf(...routes)).toEqual([{ box, ...want }])
  })
})

describe("the block preview", () => {
  const flow = (name: string, app: string, permits: number, coverage: string) =>
    ({
      box: { name, coverage } as FleetBox,
      app,
      permits,
      denies: 1,
      isOpen: permits > 0,
    }) as Flow

  it("counts only calls that a block would stop", () => {
    const flows = [
      flow("ci", "github", 4, "enforced"),
      flow("docs", "github", 3, "pending"),
      flow("notebook", "github", 9, "log_only"),
      flow("idle", "github", 0, "enforced"),
      flow("ci", "slack", 5, "enforced"),
    ]
    expect(effectOfBlock(flows, "github")).toEqual({
      calls: 7,
      stopped: [flows[0], flows[1]],
      continues: [flows[2]],
    })
  })
})
