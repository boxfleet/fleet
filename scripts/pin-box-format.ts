/**
 * Reads the record format out of the Strands Box source and pins it for the tests.
 * Usage: npx tsx scripts/pin-box-format.ts <git ref>
 */
import { writeFileSync } from "node:fs"
import { join } from "node:path"

const ref = process.argv[2] ?? "main"
const RAW = "https://raw.githubusercontent.com/strands-agents/box"

async function source(at: string, path: string) {
  const response = await fetch(`${RAW}/${at}/${path}`)
  if (!response.ok) throw new Error(`${path}: ${response.status}`)
  return response.text()
}

const names = (text: string, pattern: RegExp) =>
  [...new Set([...text.matchAll(pattern)].map((m) => m[1]))].sort()
const numberOf: Record<string, number> = {
  Warn: 13,
  Info: 9,
  Info2: 10,
  Info3: 11,
  Info4: 12,
}

async function formatAt(at: string) {
  const [record, collector] = await Promise.all([
    source(at, "crates/telemetry/src/record.rs"),
    source(at, "crates/telemetry/src/collector.rs"),
  ])
  const severity = (signal: string) =>
    numberOf[
      record.match(
        new RegExp(`Self::${signal} => opentelemetry::logs::Severity::(\\w+)`)
      )![1]
    ]
  return {
    attributes: names(
      record,
      /"((?:strands\.box\.(?:policy|control)|server|http|file|process|error)\.[a-z_.]+)"/g
    ).filter(
      (name) =>
        ![
          "strands.box.policy.decision",
          "strands.box.policy.evaluation_error",
        ].includes(name)
    ),
    operations: names(record, /Self::\w+ => "([a-z]+_[a-z_]+)",/g).filter(
      (name) =>
        /^(policy_installed|policy_refused|schema_|discovery_|box_|workload_|secret_)/.test(
          name
        )
    ),
    causes: names(
      record.slice(record.indexOf("impl DecisionCause")),
      /Self::\w+ => "([a-z_]+)",/g
    ).filter((name) =>
      [
        "permitted",
        "forbidden",
        "no_match",
        "policy_pending",
        "internal_fault",
        "enforcement",
      ].includes(name)
    ),
    scopes: names(collector, /const \w*SCOPE: &str = "([^"]+)"/g),
    eventName: record.match(/const EVENT_NAME: &str = "([^"]+)"/)![1],
    principal: record.match(/const PRINCIPAL: &str = "([^"]+)"/)![1],
    severity: {
      permit: severity("PolicyPermitted"),
      deny: severity("PolicyDenied"),
      control: severity("ControlPlane"),
    },
  }
}

const file = join(
  import.meta.dirname,
  "..",
  "tests",
  "fixtures",
  `box-format-${ref.slice(0, 7)}.json`
)
writeFileSync(
  file,
  JSON.stringify({ ref, ...(await formatAt(ref)) }, null, 2) + "\n"
)
console.log(file)
