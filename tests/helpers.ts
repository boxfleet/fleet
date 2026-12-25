import type { Attributes, OtlpRecord } from "../server/otlp.ts"
import type { Revision } from "../src/shared/types.ts"

let spans = 0

export function boxRecord(
  scope: "strands-box.policy" | "strands-box.control",
  attributes: Attributes,
  overrides: Partial<OtlpRecord> = {}
): OtlpRecord {
  return {
    resource: {
      "service.name": "strands-box",
      "strands.box.name": "web-checkout",
      "strands.box.source": "box",
      "strands.box.run.id": "run-1",
    },
    scope,
    traceId: "0af7651916cd43dd8448eb211c80319c",
    spanId: String(++spans).padStart(16, "0"),
    at: 1_000,
    attributes,
    ...overrides,
  }
}

export const control = (
  operation: string,
  extra: Attributes = {},
  overrides: Partial<OtlpRecord> = {}
) =>
  boxRecord(
    "strands-box.control",
    {
      "strands.box.control.operation": operation,
      "strands.box.control.outcome": "ok",
      ...extra,
    },
    overrides
  )

export const revision = (overrides: Partial<Revision> = {}): Revision => ({
  rev: 2,
  fileName: "fleet-r2-abababab.dw",
  digest: `sha256:${"ab".repeat(32)}`,
  base: "",
  blockedHosts: [],
  allowedHosts: [],
  text: "",
  note: "",
  createdAt: 1_000,
  ...overrides,
})
