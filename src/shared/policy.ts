import { evaluate, parsePolicy, type Rule } from "./dogwood.ts"

const LABEL = "[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?"
const HOST = new RegExp(`^(?=.{1,253}$)${LABEL}(?:\\.${LABEL})+$`)

/** Hosts reach policy text, and an agent chooses the hosts it dials, so only plain names pass. */
export function isBlockableHost(host: string): boolean {
  return HOST.test(host)
}

const slug = (host: string) => host.replace(/[^a-z0-9]/g, "_")

function blockRule(host: string): string {
  return `@id("fleet_block_${slug(host)}")
@description("The security team blocked ${host} for every agent.")
forbid (principal, action == Box::Action::"net:connect", resource)
when { context.input.host == "${host}" || context.input.host like "*.${host}" };`
}

/** Covers the exact host only, because an allowed domain would also open its unknown subdomains. */
function allowRule(host: string): string {
  const permit = (id: string, action: string) => `@id("fleet_allow_${id}")
@description("The security team allowed ${host} for every agent.")
permit (principal, action == Box::Action::"${action}", resource)
when { context.input.host == "${host}" };`
  // Box refuses one rule that reads the input of two action families.
  return [
    permit(slug(host), "net:connect"),
    permit(`${slug(host)}_requests`, "http:request"),
  ].join("\n\n")
}

const PROGRAM = /^~?(?:\/[\w.+@-]+)+$/

/** An agent can choose the name of a file that it builds, so only plain paths reach policy text. */
export const isBlockableProgram = (program: string) => PROGRAM.test(program)

const programRuleId = (program: string) =>
  `fleet_block_program_${program.replace(/[^A-Za-z0-9]/g, "_")}`

export function blockProgram(base: string, program: string): string {
  if (!isBlockableProgram(program))
    throw new Error(`Not a plain path: ${program}`)
  return `${base.trimEnd()}

@id("${programRuleId(program)}")
@description("The security team blocked ${program} for every agent.")
forbid (principal, action == Box::Action::"shell:spawn", resource)
when { context.input.program_path == "${program}" };
`
}

export function unblockProgram(base: string, program: string): string {
  const id = programRuleId(program)
  const rule = parsePolicy(base).find((known) => known.id === id)
  if (!rule) return base
  return `${base.slice(0, rule.from).trimEnd()}\n${base.slice(rule.to)}`
}

/** The rule that stops Box from starting a program, and whether `unblockProgram` can remove it. */
export function programBlock(
  rules: Rule[],
  program: string
): { rule: string; removable: boolean } | undefined {
  const { cause, rule } = evaluate(rules, "shell:spawn", {
    program_path: program,
  })
  return cause === "forbidden"
    ? { rule, removable: rule === programRuleId(program) }
    : undefined
}

export function renderPolicy(
  base: string,
  blockedHosts: string[],
  allowedHosts: string[] = []
): string {
  const invalid = [...blockedHosts, ...allowedHosts].find(
    (host) => !isBlockableHost(host)
  )
  if (invalid !== undefined) throw new Error(`Not a host name: ${invalid}`)
  return (
    [
      base.trimEnd(),
      ...allowedHosts.map(allowRule),
      ...blockedHosts.map(blockRule),
    ].join("\n\n") + "\n"
  )
}
