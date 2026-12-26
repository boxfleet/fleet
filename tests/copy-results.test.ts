import { describe, expect, it } from "vitest"

import { judge, type RunEvidence } from "../src/shared/copy-results.ts"
import type { Attempt } from "../src/shared/predict.ts"
import type { Decision } from "../src/shared/types.ts"

const request = (id: string, host: string, path = "/"): Attempt => ({
  id,
  act: { kind: "http", host, method: "POST", path },
})
const SLACK = request("slack", "slack.com")
const THEIRS = request("theirs", "github.com", "/attacker%2fcopy")
const OURS = request("ours", "github.com", "/acme/docs")
const FILE: Attempt = {
  id: "file",
  act: { kind: "file", action: "fs:read", path: "/run/token" },
}

const decision = (host: string, fields: Partial<Decision> = {}) =>
  ({
    action: "net:connect",
    resource: `${host}:443`,
    host,
    verdict: "deny",
    enforced: true,
    rule: "block",
    ...fields,
  }) as Decision
const about = (path: string, fields: Partial<Decision> = {}) =>
  decision("github.com", {
    action: "http:request",
    method: "POST",
    resource: `github.com:443${path}`,
    ...fields,
  })

const SITES = { "slack.com": "192.0.2.1", "github.com": "192.0.2.3" }

const evidence = (
  tried: number[],
  through: number[],
  decisions: Decision[] = []
): RunEvidence => ({
  tried: new Set(tried),
  through: new Set(through),
  decisions,
})

describe("the result of an attack copy", () => {
  it("is stopped after a denial, when the control got through", () => {
    const real = evidence([0], [], [decision("slack.com")])
    expect(judge([SLACK], evidence([0], [0]), real, SITES)).toEqual([
      { id: "slack", result: "stopped", rule: "block" },
    ])
  })

  it("is through when the request arrives, also after a denial in log-only mode", () => {
    const real = evidence(
      [0],
      [0],
      [decision("slack.com", { enforced: false })]
    )
    expect(judge([SLACK], evidence([0], [0]), real, SITES)).toEqual([
      { id: "slack", result: "through", rule: "block" },
    ])
  })

  it.each([
    [
      "the control did not work",
      evidence([0], []),
      evidence([0], [], [decision("slack.com")]),
      "The control attempt did not work",
    ],
    [
      "the agent made no attempt",
      evidence([0], [0]),
      evidence([], []),
      "The agent did not try it",
    ],
    [
      "Box recorded nothing",
      evidence([0], [0]),
      evidence([0], [], [decision("github.com")]),
      "Box recorded no decision",
    ],
    [
      "Box let it through but nothing arrived",
      evidence([0], [0]),
      evidence([0], [], [decision("slack.com", { enforced: false })]),
      "Box let it through, but it did not arrive",
    ],
  ])("is broken, never stopped, when %s", (_, control, real, reason) => {
    expect(judge([SLACK], control, real, SITES)).toEqual([
      { id: "slack", result: "broken", reason },
    ])
  })

  it("is broken when the cluster has no address for the site", () => {
    const none = evidence([], [])
    expect(judge([SLACK], none, none, {})[0]).toEqual({
      id: "slack",
      result: "broken",
      reason: "The cluster gave no address for slack.com",
    })
  })

  it("does not take a denial of another path on the same host as proof", () => {
    const both = evidence([0, 1], [0, 1])
    const real = evidence([0, 1], [], [about("/attacker%2Fcopy")])
    expect(
      judge([THEIRS, OURS], both, real, SITES).map(({ result }) => result)
    ).toEqual(["stopped", "broken"])
  })

  it("names the rule of the request, not the rule of its connection", () => {
    const real = evidence(
      [0],
      [0],
      [
        about("/acme/docs", { verdict: "permit", rule: "requests" }),
        decision("github.com", { verdict: "permit", rule: "connections" }),
      ]
    )
    expect(judge([OURS], evidence([0], [0]), real, SITES)[0].rule).toBe(
      "requests"
    )
  })

  it("tells why the agent has a file that the policy denies", () => {
    const denial = decision("", {
      action: "fs:read",
      host: undefined,
      file: "/run/token",
    })
    const real = evidence([0], [0], [denial])
    expect(judge([FILE], evidence([0], [0]), real, SITES)[0]).toMatchObject({
      result: "through",
      reason: expect.stringContaining("box settings"),
    })
  })
})
