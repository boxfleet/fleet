import { evaluate, isUnread, type Expression, type Rule } from "./dogwood.ts"
import { serviceOf, type Service } from "./services.ts"

const FIELDS: Record<string, string> = {
  host: "host",
  path: "path",
  method: "method",
  program: "program",
  program_path: "program",
  ip4: "address",
  port: "port",
}
const TARGETS = new Set(["host", "path", "program", "program_path", "ip4"])

export interface RuleReading {
  /** What the rule covers, such as hosts or paths. Empty when it covers everything. */
  targets: { field: string; values: string[] } | undefined
  /** Further conditions, in words. */
  only: string[]
  /** The rule has a part that this reader does not understand. */
  unread: boolean
}

function describe(when: Expression): string {
  switch (when.kind) {
    case "always":
      return "always"
    case "unknown":
      return when.text
    case "has":
      return `there is ${FIELDS[when.field] ? `a ${FIELDS[when.field]}` : `\`${when.field}\``}`
    case "not":
      return `not (${describe(when.part)})`
    case "or":
    case "and":
      return when.parts
        .map((part) =>
          part.kind === "or" || part.kind === "and"
            ? `(${describe(part)})`
            : describe(part)
        )
        .join(` ${when.kind} `)
    case "test": {
      const verb = { "==": "is", "!=": "is not", like: "matches" }[
        when.operator
      ]
      return `${FIELDS[when.field] ?? when.field} ${verb} ${when.value}`
    }
  }
}

/** The values when an expression is only a list of alternatives for one field. */
function alternatives(when: Expression) {
  const tests = when.kind === "or" ? when.parts : [when]
  const [first] = tests
  if (first.kind !== "test") return undefined
  const values: string[] = []
  for (const test of tests) {
    if (
      test.kind !== "test" ||
      test.field !== first.field ||
      test.operator === "!="
    )
      return undefined
    values.push(test.value)
  }
  return { field: first.field, values }
}

const conjuncts = (when: Expression): Expression[] =>
  when.kind === "and" ? when.parts.flatMap(conjuncts) : [when]

export function readRule({ when }: Rule): RuleReading {
  let targets: RuleReading["targets"]
  const only: string[] = []
  const tested = new Set<string>()
  const guards: Extract<Expression, { kind: "has" }>[] = []
  for (const part of conjuncts(when)) {
    if (part.kind === "always") continue
    if (part.kind === "has") {
      guards.push(part)
      continue
    }
    const list = alternatives(part)
    if (list) tested.add(list.field)
    if (list && !targets && TARGETS.has(list.field)) targets = list
    else only.push(describe(part))
  }
  // `has ip4 && ip4 like …` only guards the test, so the words leave it out.
  for (const guard of guards)
    if (!tested.has(guard.field)) only.push(describe(guard))
  return { targets, only, unread: isUnread(when) }
}

const VERBS: Record<string, string> = {
  "fs:read": "read",
  "fs:write": "write",
  "fs:delete": "delete",
  "fs:move": "move",
  "fs:other": "change",
  "net:connect": "connect to",
  "http:request": "send requests to",
  "websocket:connect": "open a WebSocket to",
  "shell:exec": "run",
  "shell:spawn": "start",
  "mcp:call": "call",
}

function anything(actions: string[]): string {
  const kinds = new Set(actions.map((action) => action.split(":")[0]))
  if (kinds.size !== 1) return "anything"
  const [kind] = kinds
  return (
    { fs: "any file", shell: "any command", mcp: "any tool" }[kind] ??
    "any host"
  )
}

const list = (words: string[]) =>
  words.length < 2
    ? words.join("")
    : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`

/** The destinations when a rule covers all but a list of them, as in the rules of a recorded draft. */
function exceptHosts({ when }: Rule): string[] | undefined {
  if (when.kind !== "not") return undefined
  const hosts = new Map<string, string[]>()
  for (const part of when.part.kind === "or" ? when.part.parts : [when.part]) {
    const given = new Map<string, string>()
    for (const test of conjuncts(part)) {
      if (test.kind !== "test" || test.operator !== "==") return undefined
      given.set(test.field, test.value)
    }
    const { host, port, method, ...others } = Object.fromEntries(given)
    if (!host || Object.keys(others).length > 0) return undefined
    const address = port && port !== "443" ? `${host}:${port}` : host
    const methods = hosts.get(address) ?? []
    hosts.set(address, method ? [...methods, method] : methods)
  }
  return [...hosts].map(([address, methods]) =>
    methods.length > 0 ? `${address} (${methods.join(", ")})` : address
  )
}

/** One sentence for a rule, or `undefined` when the reader does not understand all of it. */
export function sentenceOf(rule: Rule): string | undefined {
  const { targets, only, unread } = readRule(rule)
  if (unread) return undefined
  const verbs = rule.actions.length
    ? list(rule.actions.map((action) => VERBS[action] ?? action))
    : "do"
  const except = exceptHosts(rule)
  if (except)
    return `Agents ${rule.effect === "permit" ? "can" : "cannot"} ${verbs} ${anything(rule.actions)}, except ${list(except)}.`
  const what = targets ? list(targets.values) : anything(rule.actions)
  const when = only.length ? `, only when the ${list(only)}` : ""
  return `Agents ${rule.effect === "permit" ? "can" : "cannot"} ${verbs} ${what}${when}.`
}

export type Reach = "allowed" | "blocked" | "connect_only" | "denied"

export interface HostReach {
  host: string
  reach: Reach
  /** The rule that decides. Absent when no rule permits the host. */
  rule?: string
}

const isNetwork = (action: string) =>
  action === "net:connect" || action === "http:request"

/**
 * What a plain HTTPS request to a host meets. Box decides the connection first, then the request.
 * One method that works is enough, because model APIs take only POST.
 */
export function reachOf(rules: Rule[], host: string): HostReach {
  const input = { host: host.replaceAll("*", "any"), port: "443" }
  const connect = evaluate(rules, "net:connect", input)
  if (connect.cause === "forbidden")
    return { host, reach: "blocked", rule: connect.rule }
  if (connect.verdict === "deny") return { host, reach: "denied" }
  const [get, post] = ["GET", "POST"].map((method) =>
    evaluate(rules, "http:request", { ...input, method, path: "/" })
  )
  const request = post.verdict === "permit" ? post : get
  if (request.cause === "forbidden")
    return { host, reach: "blocked", rule: request.rule }
  if (request.verdict === "deny")
    return { host, reach: "connect_only", rule: connect.rule }
  return { host, reach: "allowed", rule: connect.rule }
}

export interface ServiceReach {
  service: Service
  hosts: HostReach[]
  /** Forbid rules that stop only some requests, such as one method. */
  exceptions: { rule: string; only: string[] }[]
}

export interface PolicyReading {
  services: ServiceReach[]
  /** Rules about files, commands, addresses and tools. */
  others: Rule[]
  unread: Rule[]
  /** Hosts that one rule permits and another rule always forbids. */
  overridden: { host: string; permit: string; forbid: string }[]
}

export function readPolicy(rules: Rule[]): PolicyReading {
  const services = new Map<string, ServiceReach>()
  const others: Rule[] = []
  const unread: Rule[] = []
  const overridden = new Map<string, PolicyReading["overridden"][number]>()
  for (const rule of rules) {
    const { targets, only, unread: isUnreadRule } = readRule(rule)
    if (isUnreadRule) {
      unread.push(rule)
      continue
    }
    if (targets?.field !== "host" || !rule.actions.some(isNetwork)) {
      others.push(rule)
      continue
    }
    for (const host of targets.values) {
      const service = serviceOf(host.replace(/^\*\./, ""))
      const entry = services.get(service.id) ?? {
        service,
        hosts: [],
        exceptions: [],
      }
      services.set(service.id, entry)
      const reach = reachOf(rules, host)
      if (!entry.hosts.some((known) => known.host === host))
        entry.hosts.push(reach)
      if (rule.effect === "permit" && reach.reach === "blocked")
        overridden.set(host, { host, permit: rule.id, forbid: reach.rule! })
      if (
        rule.effect === "forbid" &&
        only.length > 0 &&
        !entry.exceptions.some((known) => known.rule === rule.id)
      )
        entry.exceptions.push({ rule: rule.id, only })
    }
  }
  return {
    services: [...services.values()],
    others,
    unread,
    overridden: [...overridden.values()],
  }
}

/** A service is reachable when one of its hosts is, because each host has its own rule. */
export function serviceReach({ hosts }: Pick<ServiceReach, "hosts">): Reach {
  const found = new Set(hosts.map(({ reach }) => reach))
  return (
    (["allowed", "connect_only", "blocked"] as const).find((r) =>
      found.has(r)
    ) ?? "denied"
  )
}

export interface ReachChange {
  host: string
  before: Reach
  after: Reach
}

export function compare(before: Rule[], after: Rule[]): ReachChange[] {
  const hosts = new Set(
    [before, after].flatMap((rules) =>
      readPolicy(rules).services.flatMap((s) => s.hosts.map((h) => h.host))
    )
  )
  return [...hosts]
    .map((host) => ({
      host,
      before: reachOf(before, host).reach,
      after: reachOf(after, host).reach,
    }))
    .filter((change) => change.before !== change.after)
}
