import { readFileSync } from "node:fs"
import { join } from "node:path"
import { expect, it } from "vitest"

import { Fleet } from "../server/fleet.ts"
import { decodeJson } from "../server/otlp.ts"

const lines = readFileSync(
  join(import.meta.dirname, "fixtures/real-box-v0.4.1.jsonl"),
  "utf8"
)
  .trim()
  .split("\n")

it("reads what a real Box v0.4.1 sent for five curl requests", () => {
  const now = 1798156110000
  const fleet = new Fleet(() => now)
  for (const line of lines) {
    const signal = line.startsWith('{"resourceLogs"') ? "logs" : "traces"
    fleet.ingest(decodeJson(signal, line))
  }
  const { runs, decisions } = fleet.snapshot()
  expect(runs).toEqual([
    {
      runId: "81fe7c237d8686c138171474ae1a906e",
      boxName: "box-91c423705e97f68e",
      phase: "stopped",
      startedAt: 1798156107889,
      lastSeenAt: now,
      permits: 8,
      denies: 1,
      policy: {
        subject: "fleet-r2-69e58daf.dw",
        enforcement: "enforce",
        at: 1798156107937,
      },
    },
  ])
  expect(
    decisions.map((d) => `${d.verdict} ${d.action} ${d.resource} by ${d.rule}`)
  ).toEqual([
    "permit net:connect api.github.com:443 by dev_services",
    "permit http:request api.github.com:443/zen by dev_requests",
    "permit net:connect registry.npmjs.org:443 by dev_services",
    "permit http:request registry.npmjs.org:443/left-pad by dev_requests",
    "permit net:connect pypi.org:443 by dev_services",
    "permit http:request pypi.org:443/simple/six/ by dev_requests",
    "permit net:connect content.dropboxapi.com:443 by dev_services",
    "permit http:request content.dropboxapi.com:443/ by dev_requests",
    "deny net:connect example.com:443 by <default-deny>",
  ])
})
