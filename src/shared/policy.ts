const LABEL = "[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?"
const HOST = new RegExp(`^(?=.{1,253}$)${LABEL}(?:\\.${LABEL})+$`)

/** Hosts reach policy text, and an agent chooses the hosts it dials, so only plain names pass. */
export function isBlockableHost(host: string): boolean {
  return HOST.test(host)
}

export function blockRuleId(host: string): string {
  return `fleet_block_${host.replace(/[^a-z0-9]/g, "_")}`
}

function blockRule(host: string): string {
  return `@id("${blockRuleId(host)}")
@description("The security team blocked ${host} for every agent.")
forbid (principal, action == Box::Action::"net:connect", resource)
when { context.input.host == "${host}" || context.input.host like "*.${host}" };`
}

export function renderPolicy(base: string, blockedHosts: string[]): string {
  const invalid = blockedHosts.find((host) => !isBlockableHost(host))
  if (invalid !== undefined) throw new Error(`Not a host name: ${invalid}`)
  return [base.trimEnd(), ...blockedHosts.map(blockRule)].join("\n\n") + "\n"
}
