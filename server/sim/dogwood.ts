import { DEFAULT_DENY } from "../box-records.ts"

/**
 * A stand-in for Dogwood that covers the rule shapes in policy/base.dw: `==` and `like` tests on
 * `context.input`. Tests on one field are alternatives, and every tested field must match. The
 * real engine runs in Box. This one only drives simulated traffic.
 */

interface Rule {
  id: string
  description?: string
  effect: "permit" | "forbid"
  actions: string[]
  tests: Map<string, RegExp[]>
}

export interface Outcome {
  verdict: "permit" | "deny"
  cause: "permitted" | "forbidden" | "no_match"
  rule: string
  description?: string
}

const ACTIONS = new Set([
  "fs:read",
  "fs:write",
  "fs:delete",
  "fs:move",
  "fs:other",
  "net:connect",
  "http:request",
  "websocket:connect",
  "shell:exec",
  "shell:spawn",
  "mcp:call",
])

const pattern = (glob: string) =>
  new RegExp(
    `^${glob
      .split("*")
      .map((part) => part.replace(/[\\^$.|?+()[\]{}]/g, "\\$&"))
      .join(".*")}$`
  )

/** Throws the reason when the text cannot load, as Box refuses a policy it cannot parse. */
export function parsePolicy(source: string): Rule[] {
  const text = source.replace(/^\s*\/\/.*$/gm, "")
  for (const [open, close] of ["()", "{}", "[]"]) {
    if (text.split(open).length !== text.split(close).length) {
      throw new Error(`the policy does not parse: unbalanced \`${open}\``)
    }
  }
  return text
    .split(/;\s*(?=@|permit|forbid|$)/)
    .filter((part) => part.trim())
    .map((part, index) => {
      const effect = part.match(/\b(permit|forbid)\s*\(/)?.[1]
      if (!effect)
        throw new Error(
          "the policy does not parse: expected `permit` or `forbid`"
        )
      const actions = [...part.matchAll(/Box::Action::"([^"]+)"/g)].map(
        (m) => m[1]
      )
      const unknown = actions.find((action) => !ACTIONS.has(action))
      if (unknown) throw new Error(`unknown action \`${unknown}\``)
      const tests = new Map<string, RegExp[]>()
      for (const [, field, operator, value] of part.matchAll(
        /context\.input\.(\w+)\s*(==|like)\s*"([^"]*)"/g
      )) {
        const test =
          operator === "like"
            ? pattern(value)
            : pattern(value.replaceAll("*", "\\*"))
        tests.set(field, [...(tests.get(field) ?? []), test])
      }
      return {
        id: part.match(/@id\("([^"]+)"\)/)?.[1] ?? `policy${index}`,
        description: part.match(/@description\("([^"]+)"\)/)?.[1],
        effect: effect as Rule["effect"],
        actions,
        tests,
      }
    })
}

export function evaluate(
  rules: Rule[],
  action: string,
  input: Record<string, string>
): Outcome {
  const matching = rules.filter(
    (rule) =>
      rule.actions.includes(action) &&
      [...rule.tests].every(([field, tests]) =>
        tests.some((test) => field in input && test.test(input[field]))
      )
  )
  const forbid = matching.find((rule) => rule.effect === "forbid")
  if (forbid) {
    return {
      verdict: "deny",
      cause: "forbidden",
      rule: forbid.id,
      description: forbid.description,
    }
  }
  const permit = matching[0]
  if (permit) {
    return {
      verdict: "permit",
      cause: "permitted",
      rule: permit.id,
      description: permit.description,
    }
  }
  return { verdict: "deny", cause: "no_match", rule: DEFAULT_DENY }
}
