import { describe, expect, it } from "vitest"

import {
  ControlPlane,
  decisionRecord,
  logsRequest,
  tracesRequest,
  type Batch,
} from "../server/box-records.ts"
import { decodeProtobuf, encodeProtobuf } from "../server/otlp.ts"
import main from "./fixtures/box-format-5da8a80.json" with { type: "json" }
import released from "./fixtures/box-format-v0.4.1.json" with { type: "json" }

const box = {
  boxName: "web-checkout",
  runId: "0af7651916cd43dd8448eb211c80319c",
}

function sampleBatch(digest?: string): Batch {
  const plane = new ControlPlane()
  return {
    control: [
      plane.record({ operation: "box_started", subject: "web-checkout" }),
      plane.record({
        operation: "policy_installed",
        subject: "fleet-r1-abababab.dw",
        enforcement: "log_only",
        digest,
      }),
      plane.record({
        operation: "policy_refused",
        outcome: "refused",
        subject: "bad.dw",
        reason: "no",
        detail: "x",
      }),
      plane.record({ operation: "workload_started", subject: "web-checkout" }),
      plane.record({ operation: "box_stopped", subject: "web-checkout" }),
    ],
    policy: [
      decisionRecord({
        action: "http:request",
        resource: "github.com:443/acme",
        verdict: "permit",
        cause: "permitted",
        rule: "dev",
        subject: [
          ["server.address", "github.com"],
          ["server.port", 443],
          ["http.request.method", "GET"],
        ],
      }),
      decisionRecord({
        action: "fs:read",
        resource: "~/project/.env",
        verdict: "deny",
        cause: "forbidden",
        rule: "no_env",
        description: "Secrets",
        enforced: false,
        firstFlip: true,
        wouldDeny: ["no_env"],
        subject: [["file.path", "~/project/.env"]],
      }),
      decisionRecord({
        action: "shell:exec",
        resource: "git status",
        verdict: "deny",
        cause: "no_match",
        rule: "<default-deny>",
        subject: [
          ["process.command", "git"],
          ["process.command_args", ["git", "status"]],
          ["process.working_directory", "~"],
        ],
      }),
    ],
  }
}

describe.each([
  { name: "main", format: main, digest: "sha256:00" },
  { name: "v0.4.1", format: released, digest: undefined },
])("simulated records against Box $name", ({ format, digest }) => {
  const batch = sampleBatch(digest)
  const records = [...batch.policy, ...batch.control]

  it("use only attributes that Box defines", () => {
    const known = new Set([
      ...format.attributes,
      "strands.box.trace.parent_span_id",
    ])
    const used = records.flatMap((r) =>
      (r.attributes as { key: string }[]).map((a) => a.key)
    )
    expect(used.filter((key) => !known.has(key))).toEqual([])
  })

  it("use Box's severities, event name, principal and scopes", () => {
    expect({
      permit: batch.policy[0].severityNumber,
      deny: batch.policy[1].severityNumber,
      control: batch.control[0].severityNumber,
    }).toEqual(format.severity)
    expect(batch.policy.map((r) => r.eventName)).toEqual(
      Array(3).fill(format.eventName)
    )
    const decoded = decodeProtobuf(
      "logs",
      encodeProtobuf("logs", logsRequest(box, batch))
    )
    expect(decoded[0].attributes["strands.box.policy.principal"]).toBe(
      format.principal
    )
    expect(decoded.filter((r) => !format.scopes.includes(r.scope))).toEqual([])
    const operations = decoded.flatMap(
      (r) => (r.attributes["strands.box.control.operation"] as string) ?? []
    )
    expect(
      operations.filter((operation) => !format.operations.includes(operation))
    ).toEqual([])
  })
})

it("knows that only main reports a policy digest", () => {
  expect(main.attributes).toContain("strands.box.control.digest")
  expect(released.attributes).not.toContain("strands.box.control.digest")
})

it("sends each record as a log and as a span with the same ids", () => {
  const batch = sampleBatch()
  const logs = decodeProtobuf(
    "logs",
    encodeProtobuf("logs", logsRequest(box, batch))
  )
  const spans = decodeProtobuf(
    "traces",
    encodeProtobuf("traces", tracesRequest(box, batch))
  )
  const ids = (records: typeof logs) =>
    records.map((r) => `${r.traceId}:${r.spanId}`)
  expect(ids(spans)).toEqual(ids(logs))
  expect(
    spans.some((s) => "strands.box.trace.parent_span_id" in s.attributes)
  ).toBe(false)
})
