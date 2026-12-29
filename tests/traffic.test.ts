import { describe, expect, it } from "vitest"

import { Fleet } from "../server/fleet.ts"
import { DEFAULT_DENY } from "../src/shared/dogwood.ts"
import { totalAt } from "../src/shared/trend.ts"
import { boxRecord } from "./helpers.ts"

const MINUTE = 60_000

const decision = (
  verdict: "permit" | "deny",
  host: string,
  { method, enforced = true }: { method?: string; enforced?: boolean } = {}
) =>
  boxRecord("strands-box.policy", {
    "strands.box.policy.action": method ? "http:request" : "net:connect",
    "strands.box.policy.verdict": verdict,
    "strands.box.policy.rule": verdict === "deny" ? DEFAULT_DENY : "services",
    "strands.box.policy.enforced": enforced,
    "server.address": host,
    ...(method && { "http.request.method": method }),
  })

function fleetAt(start: number) {
  let now = start
  const fleet = new Fleet(() => now)
  return { fleet, advance: (ms: number) => (now += ms) }
}

describe("the traffic counts of the hub", () => {
  it("counts one call for a connection and its request", () => {
    const { fleet } = fleetAt(MINUTE)
    fleet.ingest([
      decision("permit", "github.com"),
      decision("permit", "github.com", { method: "GET" }),
      decision("deny", "evil.example"),
    ])
    const { now, routes, ruleHits } = fleet.snapshot()
    expect(
      routes.map(({ host, permits, denies }) => ({
        host,
        permits: totalAt(permits, now),
        denies: totalAt(denies, now),
      }))
    ).toEqual([
      { host: "github.com", permits: 1, denies: 0 },
      { host: "evil.example", permits: 0, denies: 1 },
    ])
    expect(ruleHits).toContainEqual({ rule: "services", hits: 2 })
  })

  const get = { method: "GET" }
  const post = { method: "POST" }
  const site = "example.com"
  it.each([
    {
      name: "a request that is denied after a permitted one",
      records: [decision("permit", site, get), decision("deny", site, get)],
      open: undefined,
    },
    {
      name: "a request that is permitted again",
      records: [decision("deny", site, get), decision("permit", site, get)],
      open: ["GET"],
    },
    {
      name: "one denied method beside a permitted one",
      records: [decision("permit", site, get), decision("deny", site, post)],
      open: ["GET"],
    },
    {
      name: "a denied connection, which stops each method",
      records: [
        decision("permit", site, get),
        decision("permit", site, post),
        decision("deny", site),
      ],
      open: undefined,
    },
    {
      name: "a denial that log-only mode lets through",
      records: [decision("deny", site, { ...get, enforced: false })],
      open: ["GET"],
    },
    {
      name: "a denied file beside a permitted one",
      records: [decision("permit", ""), decision("deny", "")],
      open: [""],
    },
    {
      name: "more methods than the hub keeps",
      records: Array.from({ length: 20 }, (_, i) =>
        decision("permit", site, { method: `M${i}` })
      ),
      open: Array.from({ length: 16 }, (_, i) => `M${i + 4}`),
    },
  ])("knows what still gets through: $name", ({ records, open }) => {
    const { fleet } = fleetAt(MINUTE)
    fleet.ingest(records)
    expect(fleet.snapshot().routes.map((route) => route.open)).toEqual([open])
  })

  it("puts repeats of a denial in one row and forgets old ones in its trend", () => {
    const { fleet, advance } = fleetAt(MINUTE)
    fleet.ingest([decision("deny", "evil.example")])
    advance(20 * MINUTE)
    fleet.ingest([decision("deny", "evil.example")])
    const { now, denials } = fleet.snapshot()
    expect(denials).toHaveLength(1)
    expect(denials[0].count).toBe(2)
    expect(totalAt(denials[0].trend, now)).toBe(1)
  })

  it("shows a call that log-only mode lets through as one row", () => {
    const { fleet } = fleetAt(MINUTE)
    const options = { enforced: false }
    fleet.ingest([
      decision("deny", "api.telegram.org", options),
      decision("deny", "api.telegram.org", { ...options, method: "POST" }),
    ])
    expect(fleet.snapshot().denials).toHaveLength(1)
  })
})
