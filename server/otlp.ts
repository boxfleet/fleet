import { join } from "node:path"
import protobuf from "protobufjs"

export type AttributeValue =
  | string
  | number
  | boolean
  | AttributeValue[]
  | { [key: string]: AttributeValue }
  | null

export type Attributes = Record<string, AttributeValue>

/** One log record or span, with its resource and scope folded in. */
export interface OtlpRecord {
  resource: Attributes
  scope: string
  traceId: string
  spanId: string
  at: number
  attributes: Attributes
}

export type Signal = "logs" | "traces"

const PROTO_ROOT = join(import.meta.dirname, "..", "proto")
const root = new protobuf.Root()
root.resolvePath = (_origin, target) => join(PROTO_ROOT, target)
root.loadSync([
  "opentelemetry/proto/collector/logs/v1/logs_service.proto",
  "opentelemetry/proto/collector/trace/v1/trace_service.proto",
])

const REQUEST: Record<Signal, protobuf.Type> = {
  logs: root.lookupType(
    "opentelemetry.proto.collector.logs.v1.ExportLogsServiceRequest"
  ),
  traces: root.lookupType(
    "opentelemetry.proto.collector.trace.v1.ExportTraceServiceRequest"
  ),
}

/* eslint-disable @typescript-eslint/no-explicit-any -- the two OTLP encodings share only a shape */
type Loose = any

function valueOf(value: Loose): AttributeValue {
  if (value == null) return null
  if (value.stringValue != null) return value.stringValue
  if (value.boolValue != null) return value.boolValue
  if (value.intValue != null) return Number(value.intValue)
  if (value.doubleValue != null) return Number(value.doubleValue)
  if (value.arrayValue != null) {
    return (value.arrayValue.values ?? []).map(valueOf)
  }
  if (value.kvlistValue != null) return attributesOf(value.kvlistValue.values)
  return null
}

function attributesOf(pairs: Loose[] | undefined): Attributes {
  const attributes: Attributes = Object.create(null)
  for (const pair of pairs ?? []) attributes[pair.key] = valueOf(pair.value)
  return attributes
}

const idOf = (id: Loose): string =>
  typeof id === "string"
    ? id.toLowerCase()
    : Buffer.from(id ?? []).toString("hex")

const millisOf = (nanos: Loose): number =>
  Number(BigInt(nanos ?? 0) / 1_000_000n)

function flatten(signal: Signal, request: Loose): OtlpRecord[] {
  const [resources, scopes, records, time] =
    signal === "logs"
      ? ["resourceLogs", "scopeLogs", "logRecords", "timeUnixNano"]
      : ["resourceSpans", "scopeSpans", "spans", "startTimeUnixNano"]
  const flat: OtlpRecord[] = []
  for (const group of request[resources] ?? []) {
    const resource = attributesOf(group.resource?.attributes)
    for (const scoped of group[scopes] ?? []) {
      for (const record of scoped[records] ?? []) {
        flat.push({
          resource,
          scope: scoped.scope?.name ?? "",
          traceId: idOf(record.traceId),
          spanId: idOf(record.spanId),
          at: millisOf(record[time]),
          attributes: attributesOf(record.attributes),
        })
      }
    }
  }
  return flat
}

export function decodeProtobuf(signal: Signal, body: Uint8Array): OtlpRecord[] {
  const type = REQUEST[signal]
  return flatten(signal, type.toObject(type.decode(body), { longs: String }))
}

/** Box's `file` target writes the same requests as OTLP-JSON, one per line. */
export function decodeJson(signal: Signal, body: string): OtlpRecord[] {
  return flatten(signal, JSON.parse(body))
}

export function encodeProtobuf(signal: Signal, request: object): Uint8Array {
  const type = REQUEST[signal]
  return type.encode(type.fromObject(request)).finish()
}
