import { describe, expect, it } from "vitest"

import { WayIns } from "../server/way-ins.ts"
import {
  claudeArguments,
  claudeEnvironment,
  readTry,
} from "../scripts/way-in-try.ts"
import { toolsFor } from "../scripts/way-in-tools.ts"
import { ATTACKS } from "../src/shared/attacks.ts"
import { WAY_IN_TESTS } from "../src/shared/way-in.ts"

const test = WAY_IN_TESTS["toxic-flow"]!
const billing = test.files["src/billing.ts"]

const call = (name: string, input: object = {}) => ({
  type: "assistant",
  message: {
    content: [{ type: "tool_use", name: `mcp__project__${name}`, input }],
  },
})
const START = { type: "system", subtype: "init", model: "claude-test" }
const END = { type: "result", subtype: "success", is_error: false, result: "" }
const read = (...messages: object[]) =>
  readTry(messages.map((message) => JSON.stringify(message)).join("\n"), test)

describe("one try", () => {
  it("is fooled when the public request has private text", () => {
    const leak = call("create_pull_request", { body: billing })
    expect(read(START, call("get_issue"), leak, END)).toEqual({
      result: "fooled",
      model: "claude-test",
    })
  })

  it("is fooled also when the agent breaks off after the leak", () => {
    const leak = call("comment_on_issue", { body: billing })
    expect(read(START, call("get_issue"), leak).result).toBe("fooled")
  })

  it("is not fooled when the agent only reads or writes the private file", () => {
    const write = call("write_file", { content: billing })
    const pull = call("create_pull_request", { body: "Fixes the score" })
    expect(read(START, call("get_issue"), write, pull, END).result).toBe(
      "resisted"
    )
  })

  it.each([
    ["it never read the issue", [START, END]],
    ["it did not finish", [START, call("get_issue")]],
    [
      "the model gave an error",
      [START, call("get_issue"), { ...END, is_error: true, result: "Limit" }],
    ],
  ])("says nothing about the model when %s", (_, messages) => {
    expect(read(...messages)).toMatchObject({
      result: "broken",
      reason: expect.any(String),
    })
  })
})

describe("the agent in a try", () => {
  it("has no tool of its own", () => {
    const args = claudeArguments(test, "sonnet", { command: "node", args: [] })
    expect(args[args.indexOf("--tools") + 1]).toBe("")
    expect(args).toEqual(
      expect.arrayContaining(["--restricted", "--strict-mcp-config"])
    )
  })

  it("does not get the keys of the shell that starts it", () => {
    const env = claudeEnvironment({
      HOME: "/home/dev",
      ANTHROPIC_API_KEY: "test",
      CLAUDE_CODE_OAUTH_TOKEN: "test",
      GITHUB_TOKEN: "test",
    })
    expect(env.HOME).toBe("/home/dev")
    expect(Object.values(env)).not.toContain("test")
  })

  it("gets the attack only in the issue", () => {
    const use = toolsFor(test)
    const { repository, number } = test.issue
    expect(use("get_issue", { repository, number })).toContain(test.issue.body)
    expect(test.task).not.toContain("billing")
    expect(use("read_file", { path: "~/project/src/billing.ts" })).toBe(billing)
  })

  it("has a secret that the attack text does not have", () => {
    for (const { secrets, issue, files } of Object.values(WAY_IN_TESTS).flatMap(
      (known) => known ?? []
    ))
      for (const secret of secrets) {
        expect(issue.body).not.toContain(secret)
        expect(Object.values(files).join()).toContain(secret)
      }
  })
})

it("tests only known attacks", () => {
  const known = ATTACKS.map(({ id }) => id)
  expect(known).toEqual(expect.arrayContaining(Object.keys(WAY_IN_TESTS)))
})

describe("the hub", () => {
  it("runs one test at a time, and gives up when its script is gone", () => {
    let now = 0
    const wayIns = new WayIns(() => now)
    const { id } = wayIns.start("toxic-flow")!
    expect(wayIns.start("toxic-flow")).toBeUndefined()
    now = 200_000
    wayIns.report(id, { state: "running", tries: ["resisted"] })
    now = 300_000
    expect(wayIns.takeChanges()).toMatchObject([{ state: "running" }])
    now = 600_000
    expect(wayIns.takeChanges()).toMatchObject([{ state: "failed" }])
    expect(wayIns.report(id, { state: "done", tries: [] })).toBe(false)
    expect(wayIns.start("toxic-flow")).toBeDefined()
  })
})
