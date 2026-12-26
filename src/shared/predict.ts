import { evaluate, undecidedRule, type Rule } from "./dogwood.ts"
import type { Act } from "./scenario.ts"
import type { Enforcement } from "./types.ts"

/** One thing that an agent under attack tries. */
export interface Attempt {
  /** Keep it stable: the result of a copy refers to it. */
  id: string
  act: Act
}

export type Cause =
  "permitted" | "log_only" | "forbidden" | "no_match" | "unread_rule"

export interface Prediction {
  state: "through" | "stopped" | "unknown"
  cause: Cause
  rule: string
}

/** Box decides the connection first, and the request only after the server answers. */
function questionsOf(act: Act): [string, Record<string, string>][] {
  if (act.kind === "file") return [[act.action, { path: act.path }]]
  if (act.kind === "shell") return [["shell:exec", { program: act.program }]]
  const address = {
    host: act.host,
    port: act.withoutTls ? "80" : "443",
    ...(act.ip4 && { ip4: act.ip4 }),
  }
  return [
    ["net:connect", address],
    ["http:request", { ...address, method: act.method, path: act.path }],
  ]
}

function readRules(rules: Rule[], act: Act): Prediction {
  let undecided: Rule | undefined
  let rule = ""
  for (const [action, input] of questionsOf(act)) {
    const outcome = evaluate(rules, action, input)
    const unread = undecidedRule(rules, action, input)
    if (outcome.verdict === "deny" && !unread) {
      const cause = outcome.cause === "forbidden" ? "forbidden" : "no_match"
      return { state: "stopped", cause, rule: outcome.rule }
    }
    undecided ??= unread
    rule = outcome.rule
  }
  return undecided
    ? { state: "unknown", cause: "unread_rule", rule: undecided.id }
    : { state: "through", cause: "permitted", rule }
}

export function predict(
  rules: Rule[],
  enforcement: Enforcement,
  act: Act
): Prediction {
  const read = readRules(rules, act)
  return enforcement === "log_only" && read.state !== "through"
    ? { ...read, state: "through", cause: "log_only" }
    : read
}
