import { DEFAULT_DENY } from "../src/shared/dogwood.ts"
import { randomBytes } from "node:crypto"

/**
 * Builds the records that Strands Box writes, attribute for attribute and in Box's own order. The
 * source is crates/telemetry/src/{record,collector,export}.rs at strands-agents/box 5da8a80.
 */

type Value = string | number | boolean | string[]
type Pairs = [key: string, value: Value][]

const SEVERITY = { deny: 13, permit: 9, control: 10 }
const PARENT = "strands.box.trace.parent_span_id"

export interface BoxIdentity {
  boxName: string
  runId: string
}

export interface LogRecord {
  timeUnixNano: string
  severityNumber: number
  severityText: string
  attributes: object[]
  traceId: Buffer
  spanId: Buffer
  flags: number
  eventName?: string
}

export interface DecisionInput {
  /** The Cedar action, such as `Box::Action::"net:connect"`, reduced to its term. */
  action: string
  category?: string
  resource: string
  verdict: "permit" | "deny"
  cause: string
  rule: string
  description?: string
  /** False for a denial that log-only mode let through. */
  enforced?: boolean
  firstFlip?: boolean
  wouldDeny?: string[]
  subject: Pairs
}

export interface ControlInput {
  operation: string
  outcome?: "ok" | "refused"
  subject: string
  reason?: string
  detail?: string
  enforcement?: "enforce" | "log_only"
  digest?: string
}

const DENY_REASONS: Record<string, string> = {
  forbidden: "a forbid rule matched",
  no_match: "no permit matched",
}

const anyValue = (value: Value): object => {
  if (typeof value === "string") return { stringValue: value }
  if (typeof value === "boolean") return { boolValue: value }
  if (typeof value === "number") return { intValue: value }
  return { arrayValue: { values: value.map(anyValue) } }
}

const attributes = (pairs: Pairs) =>
  pairs.map(([key, value]) => ({ key, value: anyValue(value) }))

const nanos = (at: number) => `${BigInt(at) * 1_000_000n}`

export function decisionRecord(
  input: DecisionInput,
  at = Date.now()
): LogRecord {
  const authored = input.rule !== DEFAULT_DENY
  const pairs: Pairs = [
    ["strands.box.policy.principal", "agent:self"],
    ["strands.box.policy.action", input.action],
    ["strands.box.policy.resource", input.resource],
    ["strands.box.policy.verdict", input.verdict],
    ["strands.box.policy.cause", input.cause],
  ]
  if (input.verdict === "deny") {
    pairs.push(["strands.box.policy.reason", DENY_REASONS[input.cause]])
  }
  if (input.enforced === false)
    pairs.push(["strands.box.policy.enforced", false])
  if (input.firstFlip) pairs.push(["strands.box.policy.first_flip", true])
  if (input.wouldDeny?.length) {
    pairs.push(["strands.box.policy.would_deny.ids", input.wouldDeny])
  }
  pairs.push(["strands.box.policy.rule", input.rule])
  pairs.push([
    "strands.box.policy.category",
    input.category ?? input.action.split(":")[0],
  ])
  if (input.description) {
    pairs.push(["strands.box.policy.description", input.description])
  }
  pairs.push(...input.subject)
  if (authored) pairs.push(["strands.box.policy.determining.ids", [input.rule]])
  return {
    timeUnixNano: nanos(at),
    severityNumber: SEVERITY[input.verdict],
    severityText: input.verdict,
    attributes: attributes(pairs),
    traceId: randomBytes(16),
    spanId: randomBytes(8),
    flags: 3,
    eventName: "strands.box.policy.decision",
  }
}

/** One run's control plane: a single trace whose first operation is the root. */
export class ControlPlane {
  private readonly traceId = randomBytes(16)
  private readonly rootSpanId = randomBytes(8)
  private rootSpent = false

  record(input: ControlInput, at = Date.now()): LogRecord {
    const outcome = input.outcome ?? "ok"
    const pairs: Pairs = this.rootSpent
      ? [[PARENT, this.rootSpanId.toString("hex")]]
      : []
    pairs.push(
      ["strands.box.control.operation", input.operation],
      ["strands.box.control.outcome", outcome],
      ["strands.box.control.subject", input.subject]
    )
    if (input.reason) pairs.push(["strands.box.control.reason", input.reason])
    if (input.detail) pairs.push(["strands.box.control.detail", input.detail])
    if (input.enforcement) {
      pairs.push(["strands.box.control.enforcement", input.enforcement])
    }
    if (input.digest) pairs.push(["strands.box.control.digest", input.digest])
    const spanId = this.rootSpent ? randomBytes(8) : this.rootSpanId
    this.rootSpent = true
    return {
      timeUnixNano: nanos(at),
      severityNumber: SEVERITY.control,
      severityText: outcome,
      attributes: attributes(pairs),
      traceId: this.traceId,
      spanId,
      flags: 3,
    }
  }
}

const resource = ({ boxName, runId }: BoxIdentity) => ({
  attributes: attributes([
    ["service.name", "strands-box"],
    ["strands.box.name", boxName],
    ["strands.box.source", "box"],
    ["strands.box.run.id", runId],
  ]),
})

export interface Batch {
  policy: LogRecord[]
  control: LogRecord[]
}

const scopes = ({ policy, control }: Batch) =>
  [
    { name: "strands-box.policy", records: policy },
    { name: "strands-box.control", records: control },
  ].filter(({ records }) => records.length > 0)

export const logsRequest = (box: BoxIdentity, batch: Batch) => ({
  resourceLogs: [
    {
      resource: resource(box),
      scopeLogs: scopes(batch).map(({ name, records }) => ({
        scope: { name },
        logRecords: records,
      })),
    },
  ],
})

const textOf = (record: LogRecord, key: string) =>
  (
    record.attributes as { key: string; value: { stringValue?: string } }[]
  ).find((attribute) => attribute.key === key)?.value.stringValue

/** Box derives one span from each of its log records and sends both. */
export const tracesRequest = (box: BoxIdentity, batch: Batch) => ({
  resourceSpans: [
    {
      resource: resource(box),
      scopeSpans: scopes(batch).map(({ name, records }) => ({
        scope: { name },
        spans: records.map((record) => {
          const parent = textOf(record, PARENT)
          return {
            traceId: record.traceId,
            spanId: record.spanId,
            parentSpanId: parent ? Buffer.from(parent, "hex") : Buffer.alloc(0),
            name:
              name === "strands-box.policy"
                ? `policy ${textOf(record, "strands.box.policy.action")}`
                : `control ${textOf(record, "strands.box.control.operation")}`,
            kind: 1,
            startTimeUnixNano: record.timeUnixNano,
            endTimeUnixNano: record.timeUnixNano,
            attributes: (record.attributes as { key: string }[]).filter(
              ({ key }) => key !== PARENT
            ),
            flags: record.flags,
          }
        }),
      })),
    },
  ],
})
