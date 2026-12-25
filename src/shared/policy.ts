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
