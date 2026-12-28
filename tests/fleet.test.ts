import { describe, expect, it } from "vitest"

import { Fleet } from "../server/fleet.ts"
import { decodeJson } from "../server/otlp.ts"
import {
  coverageOf,
  evidenceOf,
  SILENT_AFTER_MS,
} from "../src/shared/coverage.ts"
import { boxRecord, control, revision } from "./helpers.ts"

const desired = revision()
const installed = (extra: Record<string, string>) =>
  control("policy_installed", {
    "strands.box.control.enforcement": "enforce",
    ...extra,
  })
const byDigest = installed({
  "strands.box.control.subject": "policy.dw",
  "strands.box.control.digest": desired.digest,
})
const byName = installed({ "strands.box.control.subject": desired.fileName })

function fleetOf(...records: ReturnType<typeof boxRecord>[]) {
  let now = 2_000
  const fleet = new Fleet(() => now)
  fleet.publish(desired)
  fleet.ingest(records)
  return {
    fleet,
    run: () => fleet.snapshot().runs[0],
    advance: (ms: number) => (now += ms),
    now: () => now,
  }
}

describe("coverage", () => {
  const cases = [
    {
      name: "a matching digest",
      records: [byDigest],
      coverage: "enforced",
      evidence: "digest",
    },
    {
      name: "a matching file name without a digest",
      records: [byName],
      coverage: "enforced",
      evidence: "file_name",
    },
    {
      name: "one of several digests",
      records: [
        installed({
          "strands.box.control.digest": `sha256:00, ${desired.digest}`,
        }),
      ],
      coverage: "enforced",
      evidence: "digest",
    },
    {
      name: "a matching name with another digest",
      records: [
        installed({
          "strands.box.control.subject": desired.fileName,
          "strands.box.control.digest": "sha256:00",
        }),
      ],
      coverage: "pending",
      evidence: undefined,
    },
    {
      name: "no policy record",
      records: [control("box_started")],
      coverage: "pending",
      evidence: undefined,
    },
    {
      name: "a log-only box",
      records: [
        control("policy_installed", {
          "strands.box.control.enforcement": "log_only",
          "strands.box.control.digest": desired.digest,
        }),
      ],
      coverage: "log_only",
      evidence: "digest",
    },
    {
      name: "a refused policy",
      records: [
        control("policy_refused", {
          "strands.box.control.outcome": "refused",
          "strands.box.control.reason": "bad",
        }),
      ],
      coverage: "refused",
      evidence: undefined,
    },
    {
      name: "a stopped box",
      records: [byDigest, control("box_stopped")],
      coverage: "ended",
      evidence: "digest",
    },
  ]
  it.each(cases)(
    "is $coverage for $name",
    ({ records, coverage, evidence }) => {
      const { run, now } = fleetOf(...records)
      expect(coverageOf(run(), desired, now())).toBe(coverage)
      expect(evidenceOf(run(), desired)).toBe(evidence)
    }
  )

  it("is enforced for a file with more policies, by the parts of its report", () => {
    const { run, now } = fleetOf(
      installed({ "strands.box.control.digest": "sha256:file" })
    )
    const withParts = (...parts: string[]) => ({
      ...run(),
      policy: { ...run().policy!, parts },
    })
    const guarded = withParts(desired.digest, "sha256:guard")
    expect(coverageOf(guarded, desired, now())).toBe("enforced")
    expect(coverageOf(withParts("sha256:old"), desired, now())).toBe("pending")

    const ownGuard = {
      ...desired,
      digest: "sha256:two",
      parts: [desired.digest, "sha256:mine"],
    }
    expect(evidenceOf(guarded, ownGuard)).toBeUndefined()
    expect(
      evidenceOf(
        withParts(desired.digest, "sha256:mine", "sha256:guard"),
        ownGuard
      )
    ).toBe("digest")
  })

  it("becomes silent when a box stops reporting", () => {
    const { run, advance, now } = fleetOf(byDigest)
    advance(SILENT_AFTER_MS + 1)
    expect(coverageOf(run(), desired, now())).toBe("silent")
  })
})

describe("ingest", () => {
  const decision = (extra = {}, overrides = {}) =>
    boxRecord(
      "strands-box.policy",
      {
        "strands.box.policy.action": "http:request",
        "strands.box.policy.resource": "github.com:443/acme",
        "strands.box.policy.verdict": "permit",
        "strands.box.policy.cause": "permitted",
        "strands.box.policy.rule": "dev",
        "server.address": "github.com",
        "server.port": 443,
        "http.request.method": "GET",
        ...extra,
      },
      overrides
    )

  it("counts a decision once when it arrives as a log and as a span", () => {
    const record = decision()
    const { fleet, run } = fleetOf(record, { ...record })
    expect(run().permits).toBe(1)
    expect(fleet.snapshot().decisions).toHaveLength(1)
  })

  it("ignores records that the agent relayed", () => {
    const record = decision()
    const { fleet } = fleetOf({
      ...record,
      resource: { ...record.resource, "strands.box.source": "agent" },
    })
    expect(fleet.snapshot().runs).toEqual([])
  })

  it("counts one HTTP call once, although Box decides its connection and its request", () => {
    const { fleet } = fleetOf(
      decision({
        "strands.box.policy.action": "net:connect",
        "http.request.method": null,
      }),
      decision()
    )
    expect(fleet.snapshot().hosts).toEqual([
      { host: "github.com", permits: 1, denies: 0, lastSeenAt: 2_000 },
    ])
  })

  it("keeps two runs of one box apart", () => {
    const other = decision()
    const { fleet } = fleetOf(decision(), {
      ...other,
      resource: { ...other.resource, "strands.box.run.id": "run-2" },
    })
    expect(fleet.snapshot().runs.map((r) => r.runId)).toEqual([
      "run-1",
      "run-2",
    ])
  })

  it("marks a denial that log-only mode let through", () => {
    const { fleet } = fleetOf(
      decision({
        "strands.box.policy.verdict": "deny",
        "strands.box.policy.enforced": false,
        "strands.box.policy.would_deny.ids": ["no_x"],
      })
    )
    expect(fleet.snapshot().decisions[0]).toMatchObject({
      verdict: "deny",
      enforced: false,
      wouldDeny: ["no_x"],
    })
  })
})

it("reads a line of Box's file target", () => {
  const line = JSON.stringify({
    resourceLogs: [
      {
        resource: {
          attributes: [
            { key: "strands.box.source", value: { stringValue: "box" } },
          ],
        },
        scopeLogs: [
          {
            scope: { name: "strands-box.policy" },
            logRecords: [
              {
                timeUnixNano: "1766610000123456789",
                traceId: "0AF7651916CD43DD8448EB211C80319C",
                spanId: "b7ad6b7169203331",
                attributes: [
                  { key: "server.port", value: { intValue: "443" } },
                  {
                    key: "strands.box.policy.enforced",
                    value: { boolValue: false },
                  },
                  {
                    key: "strands.box.policy.determining.ids",
                    value: { arrayValue: { values: [{ stringValue: "a" }] } },
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
  })
  expect(decodeJson("logs", line)).toEqual([
    {
      resource: { "strands.box.source": "box" },
      scope: "strands-box.policy",
      at: 1766610000123,
      traceId: "0af7651916cd43dd8448eb211c80319c",
      spanId: "b7ad6b7169203331",
      attributes: {
        "server.port": 443,
        "strands.box.policy.enforced": false,
        "strands.box.policy.determining.ids": ["a"],
      },
    },
  ])
})
