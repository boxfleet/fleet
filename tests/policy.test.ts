import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"

import {
  DEFAULT_DENY,
  evaluate,
  parsePolicy,
  tokenize,
} from "../src/shared/dogwood.ts"
import {
  compare,
  readPolicy,
  reachOf,
  sentenceOf,
  serviceReach,
} from "../src/shared/policy-reading.ts"
import {
  blockProgram,
  programBlock,
  renderPolicy,
  unblockProgram,
} from "../src/shared/policy.ts"

const BASE = readFileSync(
  join(import.meta.dirname, "../policy/base.dw"),
  "utf8"
)
const connect = (when: string, effect = "permit") =>
  `@id("r")\n${effect} (principal, action == Box::Action::"net:connect", resource)\nwhen { ${when} };`

describe("the words for a rule", () => {
  it.each([
    [
      `context.input.host == "a.com" || context.input.host like "*.a.com"`,
      "Agents can connect to a.com and *.a.com.",
    ],
    [
      `context.input has ip4 && context.input.ip4 like "169.254.*"`,
      "Agents can connect to 169.254.*.",
    ],
    [
      `context.input.host == "a.com" && context.input.port != "22"`,
      "Agents can connect to a.com, only when the port is not 22.",
    ],
    [
      `context.input.host == "a.com" || context.input.port == "22"`,
      "Agents can connect to any host, only when the host is a.com or port is 22.",
    ],
    [`context.session.age > 5`, undefined],
    [`context.input.host == "a.com" && context.now.hour < 9`, undefined],
  ])("reads %s", (when, sentence) => {
    expect(sentenceOf(parsePolicy(connect(when))[0])).toBe(sentence)
  })

  it("reads every rule of the baseline", () => {
    expect(
      parsePolicy(BASE).map((rule) => [rule.id, sentenceOf(rule)])
    ).toEqual([
      [
        "model_apis",
        "Agents can connect to api.anthropic.com and api.openai.com.",
      ],
      [
        "model_requests",
        "Agents can send requests to api.anthropic.com and api.openai.com.",
      ],
      [
        "dev_services",
        "Agents can connect to github.com, api.github.com, registry.npmjs.org, pypi.org, huggingface.co, api.linear.app, slack.com and content.dropboxapi.com.",
      ],
      [
        "dev_requests",
        "Agents can send requests to github.com, api.github.com, registry.npmjs.org, pypi.org, huggingface.co, api.linear.app, slack.com and content.dropboxapi.com.",
      ],
      [
        "no_package_publish",
        "Agents cannot send requests to registry.npmjs.org, only when the method is PUT.",
      ],
      ["shell_commands", "Agents can run any command."],
      ["project_files", "Agents can read and write ~/project/*."],
      ["no_env", "Agents cannot read ~/project/.env."],
      ["metadata_addresses", "Agents cannot connect to 169.254.*."],
    ])
  })
})

describe("what a policy reaches", () => {
  const blocked = parsePolicy(renderPolicy(BASE, ["linear.app"]))

  it("reports a permit that a block overrides", () => {
    expect(readPolicy(blocked).overridden).toEqual([
      {
        host: "api.linear.app",
        permit: "dev_requests",
        forbid: "fleet_block_linear_app",
      },
    ])
  })

  it("lists a partial rule as an exception and keeps the service reachable", () => {
    const npm = readPolicy(blocked).services.find(
      ({ service }) => service.id === "npm"
    )!
    expect(serviceReach(npm)).toBe("allowed")
    expect(npm.exceptions).toEqual([
      { rule: "no_package_publish", only: ["method is PUT"] },
    ])
  })

  it.each([
    ["github.com", "allowed"],
    ["api.linear.app", "blocked"],
    ["example.com", "denied"],
  ])("finds that %s is %s", (host, reach) => {
    expect(reachOf(blocked, host).reach).toBe(reach)
  })

  it("does not call a host allowed when only the connection is", () => {
    const rules = parsePolicy(connect(`context.input.host == "a.com"`))
    expect(reachOf(rules, "a.com").reach).toBe("connect_only")
  })

  it("lists what an edit changes", () => {
    const allowed = parsePolicy(renderPolicy(BASE, [], ["example.com"]))
    expect(compare(blocked, allowed)).toEqual([
      { host: "api.linear.app", before: "blocked", after: "allowed" },
      { host: "linear.app", before: "blocked", after: "denied" },
      { host: "*.linear.app", before: "blocked", after: "denied" },
      { host: "example.com", before: "denied", after: "allowed" },
    ])
  })
})

describe("parsing", () => {
  it.each([
    [`permit (principal, action, resource)`, "expected `;`"],
    [`allow (principal, action, resource);`, "expected `permit` or `forbid`"],
    [`permit (principal, action, resource;`, "`(` never closes"],
    [connect(""), "expected a condition"],
    [
      `permit (principal, action == Box::Action::"net:fly", resource);`,
      "unknown action `net:fly`",
    ],
    [
      `@id("both") permit (principal, action in [Box::Action::"net:connect", Box::Action::"http:request"], resource) when { context.input.host == "a.com" };`,
      "the rule both reads the input, so its actions must be of one family",
    ],
    [
      `permit (principal, action, resource) when { context.input.host == "a.com" };`,
      "a rule without an @id reads the input",
    ],
  ])("refuses %j", (text, reason) => {
    expect(() => parsePolicy(text)).toThrow(reason)
  })

  it("accepts two action families in a rule that does not read the input", () => {
    const text = `permit (principal, action in [Box::Action::"net:connect", Box::Action::"http:request"], resource);`
    expect(parsePolicy(text)).toHaveLength(1)
  })

  it("ignores rule words inside strings and comments", () => {
    const [rule, ...rest] = parsePolicy(
      `// forbid (everything);\n@id("x")\n@description("Do not; permit } this.")\npermit (principal, action, resource);`
    )
    expect(rest).toEqual([])
    expect(rule).toMatchObject({
      effect: "permit",
      description: "Do not; permit } this.",
    })
  })

  it("leaves out a rule that it cannot read, so it never permits by mistake", () => {
    expect(
      evaluate(parsePolicy(connect("context.now.hour < 9")), "net:connect", {
        host: "a.com",
      }).rule
    ).toBe(DEFAULT_DENY)
  })

  it("covers a half-typed policy with tokens", () => {
    expect(tokenize(`permit § "open`).map(({ text }) => text)).toEqual([
      "permit",
      "§",
      '"',
      "open",
    ])
  })
})

describe("the rules of a draft from recorded use", () => {
  const limits = (hosts: string) =>
    `${BASE}
@id("observed_connections")
forbid (principal, action == Box::Action::"net:connect", resource)
unless {
  (context.input.host == "api.openai.com" && context.input.port == 443) ||
  (context.input.host == "pypi.org" && context.input.port == 8443)
};
@id("observed_requests")
forbid (principal, action == Box::Action::"http:request", resource)
unless {
  ${hosts}
};`
  const rules = parsePolicy(
    limits(`(context.input.host == "api.openai.com" && context.input.port == 443 && context.input.method == "POST") ||
  (context.input.host == "pypi.org" && context.input.port == 8443 && context.input.method == "GET") ||
  (context.input.host == "pypi.org" && context.input.port == 8443 && context.input.method == "HEAD")`)
  )

  it("has a sentence for each rule", () => {
    expect(rules.slice(-2).map(sentenceOf)).toEqual([
      "Agents cannot connect to any host, except api.openai.com and pypi.org:8443.",
      "Agents cannot send requests to any host, except api.openai.com (POST) and pypi.org:8443 (GET, HEAD).",
    ])
  })

  it("leaves a host open that takes only POST, and closes the others", () => {
    expect(
      ["api.openai.com", "pypi.org", "github.com"].map(
        (host) => reachOf(rules, host).reach
      )
    ).toEqual(["allowed", "blocked", "blocked"])
  })
})

describe("a block of a program", () => {
  const tool = "/opt/tools/direct-client"

  it("adds one rule that the page can read and take out again", () => {
    const base = blockProgram(BASE, tool)
    const rules = parsePolicy(base)
    expect({
      block: programBlock(rules, tool),
      other: programBlock(rules, "/opt/tools/other"),
      sentence: sentenceOf(rules.at(-1)!),
      removed: unblockProgram(base, tool).trimEnd(),
    }).toEqual({
      block: {
        rule: "fleet_block_program__opt_tools_direct_client",
        removable: true,
      },
      other: undefined,
      sentence: "Agents cannot start /opt/tools/direct-client.",
      removed: BASE.trimEnd(),
    })
  })

  it("keeps the rules around it when it goes", () => {
    const both = blockProgram(blockProgram(BASE, tool), "~/bin/other")
    expect(parsePolicy(unblockProgram(both, tool)).map(({ id }) => id)).toEqual(
      [
        ...parsePolicy(BASE).map(({ id }) => id),
        "fleet_block_program___bin_other",
      ]
    )
  })

  it("does not offer to remove a rule that a person wrote", () => {
    const own = parsePolicy(`@id("no_tools")
forbid (principal, action == Box::Action::"shell:spawn", resource);`)
    expect(programBlock(own, tool)).toEqual({
      rule: "no_tools",
      removable: false,
    })
  })

  it("refuses a name that could change the policy", () => {
    for (const name of [
      'x" }; permit (principal, action, resource);//',
      '/opt/a" || true',
      "/opt/a\nb",
      "tool",
      "",
    ])
      expect(() => blockProgram(BASE, name)).toThrow("Not a plain path")
  })
})
