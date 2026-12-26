/**
 * Reads the part of Dogwood that this project understands: Cedar-style `permit` and `forbid` rules
 * with tests on `context.input`. The real engine runs in Box. A condition outside this part becomes
 * `unknown`, so that a reader can say "I cannot read this" and never guess.
 */

export const DEFAULT_DENY = "<default-deny>"

export type TokenKind =
  | "comment"
  | "annotation"
  | "permit"
  | "forbid"
  | "keyword"
  | "string"
  | "name"
  | "number"
  | "symbol"

export interface Token {
  kind: TokenKind
  text: string
  from: number
  to: number
}

export type Expression =
  | { kind: "or" | "and"; parts: Expression[] }
  | { kind: "not"; part: Expression }
  | {
      kind: "test"
      field: string
      operator: "==" | "!=" | "like"
      value: string
    }
  | { kind: "has"; field: string }
  | { kind: "always" }
  | { kind: "unknown"; text: string }

export interface Rule {
  id: string
  description?: string
  effect: "permit" | "forbid"
  /** Empty when the rule covers every action. */
  actions: string[]
  when: Expression
  from: number
  to: number
}

export interface Outcome {
  verdict: "permit" | "deny"
  cause: "permitted" | "forbidden" | "no_match"
  rule: string
  description?: string
}

export class PolicyError extends Error {
  readonly at: number
  constructor(message: string, at: number) {
    super(message)
    this.at = at
  }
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

const KEYWORDS = new Set([
  "when",
  "unless",
  "principal",
  "action",
  "resource",
  "context",
  "in",
  "like",
  "has",
  "is",
  "if",
  "then",
  "else",
  "true",
  "false",
])

const TOKEN =
  /(\/\/[^\n]*)|(@[A-Za-z_]\w*)|("(?:[^"\\\n]|\\.)*")|([A-Za-z_]\w*)|(\d+)|(::|==|!=|<=|>=|&&|\|\||[(){}[\],;.<>!+\-*:?])|(\s+)/y

/** Skips characters it does not know, so that a half-typed policy still gets its colours. */
export function tokenize(source: string): Token[] {
  const tokens: Token[] = []
  let at = 0
  while (at < source.length) {
    TOKEN.lastIndex = at
    const match = TOKEN.exec(source)
    if (!match) {
      tokens.push({ kind: "symbol", text: source[at], from: at, to: at + 1 })
      at++
      continue
    }
    const [text, comment, annotation, string, name, number, , space] = match
    const to = at + text.length
    if (space === undefined) {
      const kind: TokenKind = comment
        ? "comment"
        : annotation
          ? "annotation"
          : string
            ? "string"
            : name === "permit" || name === "forbid"
              ? name
              : name
                ? KEYWORDS.has(name)
                  ? "keyword"
                  : "name"
                : number
                  ? "number"
                  : "symbol"
      tokens.push({ kind, text, from: at, to })
    }
    at = to
  }
  return tokens
}

const CLOSES: Record<string, string> = { "(": ")", "{": "}", "[": "]" }

class Unreadable extends Error {}

class Parser {
  private readonly source: string
  private readonly tokens: Token[]
  private at = 0

  constructor(source: string) {
    this.source = source
    this.tokens = tokenize(source).filter(({ kind }) => kind !== "comment")
  }

  rules(): Rule[] {
    const rules: Rule[] = []
    while (this.at < this.tokens.length) rules.push(this.rule(rules.length))
    return rules
  }

  private get next(): Token | undefined {
    return this.tokens[this.at]
  }

  private fail(expected: string): never {
    const found = this.next ? `\`${this.next.text}\`` : "the end of the text"
    throw new PolicyError(
      `the policy does not parse: expected ${expected}, found ${found}`,
      this.next?.from ?? this.source.length
    )
  }

  private is(text: string) {
    return this.next?.text === text
  }

  private take(text: string): Token {
    if (!this.is(text)) this.fail(`\`${text}\``)
    return this.tokens[this.at++]
  }

  private skip(text: string): boolean {
    if (!this.is(text)) return false
    this.at++
    return true
  }

  private string(): string {
    if (this.next?.kind !== "string") this.fail("a string")
    const { text, from } = this.tokens[this.at++]
    try {
      return JSON.parse(text)
    } catch {
      throw new PolicyError(
        "the policy does not parse: a string has an escape that is not valid",
        from
      )
    }
  }

  private rule(index: number): Rule {
    const from = this.next!.from
    const notes = new Map<string, string>()
    while (this.next?.kind === "annotation") {
      const name = this.tokens[this.at++].text.slice(1)
      this.take("(")
      notes.set(name, this.string())
      this.take(")")
    }
    const effect = this.next?.text
    if (effect !== "permit" && effect !== "forbid")
      this.fail("`permit` or `forbid`")
    this.at++
    const { actions, unread } = this.scope()
    const start = this.at
    const conditions: Expression[] = unread
      ? [{ kind: "unknown", text: unread }]
      : []
    while (this.is("when") || this.is("unless")) {
      const negated = this.tokens[this.at++].text === "unless"
      const part = this.body()
      conditions.push(negated ? { kind: "not", part } : part)
    }
    const to = this.take(";").to
    if (!unread) this.checkFamily(start, actions, notes.get("id"))
    return {
      id: notes.get("id") ?? `policy${index}`,
      description: notes.get("description"),
      effect,
      actions,
      when:
        conditions.length === 0
          ? { kind: "always" }
          : conditions.length === 1
            ? conditions[0]
            : { kind: "and", parts: conditions },
      from,
      to,
    }
  }

  /** Box v0.4.1 refuses a rule that reads the input unless its actions are of one family. */
  private checkFamily(start: number, actions: string[], id?: string) {
    const families = new Set(actions.map((action) => action.split(":")[0]))
    if (families.size === 1) return
    const read = this.tokens
      .slice(start, this.at)
      .find(
        ({ text }, index, all) =>
          text === "context" &&
          all[index + 1]?.text === "." &&
          all[index + 2]?.text === "input"
      )
    if (!read) return
    throw new PolicyError(
      `${id ? `the rule ${id}` : "a rule without an @id"} reads the input, so its actions must be of one family, such as net or http`,
      read.from
    )
  }

  /** The end of the group that opens at the current token. */
  private groupEnd(): number {
    const open: string[] = []
    for (let i = this.at; i < this.tokens.length; i++) {
      const { text, kind, from } = this.tokens[i]
      if (kind !== "symbol") continue
      if (CLOSES[text]) open.push(CLOSES[text])
      else if (text === ")" || text === "}" || text === "]") {
        if (open.pop() !== text) {
          throw new PolicyError(
            `the policy does not parse: unexpected \`${text}\``,
            from
          )
        }
        if (open.length === 0) return i
      }
    }
    throw new PolicyError(
      `the policy does not parse: \`${this.next?.text}\` never closes`,
      this.next?.from ?? this.source.length
    )
  }

  private scope(): { actions: string[]; unread?: string } {
    if (!this.is("(")) this.fail("`(`")
    const end = this.groupEnd()
    const [first, last] = [this.at + 1, end]
    this.at = first
    const actions: string[] = []
    let unread: string | undefined
    try {
      this.expect("principal")
      this.expect(",")
      this.expect("action")
      if (this.skip("==")) actions.push(this.action())
      else if (this.skip("in")) {
        this.expect("[")
        do actions.push(this.action())
        while (this.skip(","))
        this.expect("]")
      }
      this.expect(",")
      this.expect("resource")
      if (this.at !== last) throw new Unreadable()
    } catch (error) {
      if (!(error instanceof Unreadable)) throw error
      unread = this.between(first, last)
    }
    this.at = end + 1
    return { actions, unread }
  }

  private expect(text: string) {
    if (!this.skip(text)) throw new Unreadable()
  }

  private action(): string {
    for (const part of ["Box", "::", "Action", "::"]) this.expect(part)
    const at = this.next?.from ?? this.source.length
    const name = this.string()
    if (!ACTIONS.has(name))
      throw new PolicyError(`unknown action \`${name}\``, at)
    return name
  }

  private between(first: number, last: number): string {
    return first < last
      ? this.source.slice(this.tokens[first].from, this.tokens[last - 1].to)
      : ""
  }

  private body(): Expression {
    if (!this.is("{")) this.fail("`{`")
    const end = this.groupEnd()
    const first = this.at + 1
    if (first === end) {
      this.at = first
      this.fail("a condition")
    }
    this.at = first
    let read: Expression
    try {
      read = this.or()
      if (this.at !== end) throw new Unreadable()
    } catch (error) {
      if (!(error instanceof Unreadable)) throw error
      read = { kind: "unknown", text: this.between(first, end) }
    }
    this.at = end + 1
    return read
  }

  private or(): Expression {
    return this.chain("or", "||", () =>
      this.chain("and", "&&", () => this.unary())
    )
  }

  private chain(
    kind: "or" | "and",
    operator: string,
    part: () => Expression
  ): Expression {
    const parts = [part()]
    while (this.skip(operator)) parts.push(part())
    return parts.length === 1 ? parts[0] : { kind, parts }
  }

  private unary(): Expression {
    if (this.skip("!")) return { kind: "not", part: this.unary() }
    if (this.skip("(")) {
      const inside = this.or()
      this.expect(")")
      return inside
    }
    if (this.skip("true")) return { kind: "always" }
    for (const part of ["context", ".", "input"]) this.expect(part)
    if (this.skip("has")) return { kind: "has", field: this.field() }
    this.expect(".")
    const field = this.field()
    const operator = this.next?.text
    if (operator !== "==" && operator !== "!=" && operator !== "like")
      throw new Unreadable()
    this.at++
    if (this.next?.kind === "number" && operator !== "like") {
      const value = this.tokens[this.at++].text
      return { kind: "test", field, operator, value }
    }
    if (this.next?.kind !== "string") throw new Unreadable()
    return { kind: "test", field, operator, value: this.string() }
  }

  private field(): string {
    const token = this.next
    if (token?.kind !== "name" && token?.kind !== "keyword")
      throw new Unreadable()
    this.at++
    return token.text
  }
}

/** Throws the reason when the text cannot load, as Box refuses a policy it cannot parse. */
export const parsePolicy = (source: string): Rule[] =>
  new Parser(source).rules()

const globs = new Map<string, RegExp>()
export function matchesGlob(pattern: string, value: string): boolean {
  let glob = globs.get(pattern)
  if (!glob) {
    const parts = pattern.split("*")
    glob = new RegExp(
      `^${parts.map((part) => part.replace(/[\\^$.|?+()[\]{}]/g, "\\$&")).join(".*")}$`,
      "s"
    )
    globs.set(pattern, glob)
  }
  return glob.test(value)
}

/** The request does not have a field that a rule tests, so this reader leaves the rule out. */
class MissingField extends Error {}

function holds(when: Expression, input: Record<string, string>): boolean {
  switch (when.kind) {
    case "always":
      return true
    case "or":
      return when.parts.some((part) => holds(part, input))
    case "and":
      return when.parts.every((part) => holds(part, input))
    case "not":
      return !holds(when.part, input)
    case "has":
      return Object.hasOwn(input, when.field)
    case "unknown":
      throw new MissingField()
    case "test": {
      if (!Object.hasOwn(input, when.field)) throw new MissingField()
      const value = input[when.field]
      if (when.operator === "like") return matchesGlob(when.value, value)
      return (value === when.value) === (when.operator === "==")
    }
  }
}

function applies(
  rule: Rule,
  action: string,
  input: Record<string, string>
): boolean | undefined {
  if (rule.actions.length > 0 && !rule.actions.includes(action)) return false
  try {
    return holds(rule.when, input)
  } catch (error) {
    if (error instanceof MissingField) return undefined
    throw error
  }
}

export function evaluate(
  rules: Rule[],
  action: string,
  input: Record<string, string>
): Outcome {
  const matching = rules.filter((rule) => applies(rule, action, input))
  const forbid = matching.find(({ effect }) => effect === "forbid")
  const decided = forbid ?? matching[0]
  if (!decided)
    return { verdict: "deny", cause: "no_match", rule: DEFAULT_DENY }
  return {
    verdict: forbid ? "deny" : "permit",
    cause: forbid ? "forbidden" : "permitted",
    rule: decided.id,
    description: decided.description,
  }
}

export function undecidedRule(
  rules: Rule[],
  action: string,
  input: Record<string, string>
): Rule | undefined {
  const { verdict, cause } = evaluate(rules, action, input)
  if (cause === "forbidden") return undefined
  const other = verdict === "permit" ? "forbid" : "permit"
  return rules.find(
    (rule) =>
      rule.effect === other && applies(rule, action, input) === undefined
  )
}

/** Whether a condition holds a part that this reader does not understand. */
export function isUnread(when: Expression): boolean {
  switch (when.kind) {
    case "unknown":
      return true
    case "or":
    case "and":
      return when.parts.some(isUnread)
    case "not":
      return isUnread(when.part)
    default:
      return false
  }
}
