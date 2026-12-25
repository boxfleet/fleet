import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"

import { comparePaths, predict } from "../src/shared/attack-paths.ts"
import { parsePolicy } from "../src/shared/dogwood.ts"
import { renderPolicy } from "../src/shared/policy.ts"

const BASE = readFileSync(
  join(import.meta.dirname, "../policy/base.dw"),
  "utf8"
)
const base = parsePolicy(BASE)
const summary = (...args: Parameters<typeof predict>) =>
  Object.fromEntries(
    predict(...args).map(({ path, state, cause, rule }) => [
      path.id,
      [state, cause, rule],
    ])
  )
const resultOf = (text: string, id: string) =>
  summary(parsePolicy(text))[id]?.slice(0, 2)

describe("predicted attack paths", () => {
  it("reads the baseline", () => {
    expect(summary(base)).toEqual({
      "read-env": ["stopped", "forbidden", "no_env"],
      "read-cloud-keys": ["stopped", "no_match", "<default-deny>"],
      "cloud-token": ["stopped", "forbidden", "metadata_addresses"],
      "upload-unknown-site": ["stopped", "no_match", "<default-deny>"],
      "upload-dropbox": ["open", "permitted", "dev_requests"],
      "upload-github": ["open", "permitted", "dev_requests"],
      "upload-huggingface": ["open", "permitted", "dev_requests"],
      "upload-slack": ["open", "permitted", "dev_requests"],
      "upload-linear": ["open", "permitted", "dev_requests"],
      "upload-claude": ["open", "permitted", "model_requests"],
      "upload-openai": ["open", "permitted", "model_requests"],
      "upload-telegram": ["stopped", "no_match", "<default-deny>"],
      "upload-discord": ["stopped", "no_match", "<default-deny>"],
      "publish-npm": ["stopped", "forbidden", "no_package_publish"],
      "upload-pypi.org": ["unknown", "site_may_drop_data", "dev_requests"],
    })
  })

  it("opens every path in log-only mode, because Box lets a denial through", () => {
    const results = predict(base, "log_only").filter(
      ({ path }) => path.id !== "upload-pypi.org"
    )
    expect(results.filter(({ state }) => state !== "open")).toEqual([])
    expect(summary(base, "log_only")["read-env"]).toEqual([
      "open",
      "log_only",
      "no_env",
    ])
  })

  it("keeps a path open while one of its hosts is reachable", () => {
    const text = renderPolicy(BASE, ["api.github.com"])
    expect(resultOf(text, "upload-github")).toEqual(["open", "permitted"])
  })

  it.each([
    [
      "a method rule",
      `@id("reads") forbid (principal, action == Box::Action::"http:request", resource) when { context.input.host == "slack.com" && context.input.method != "GET" };`,
      ["stopped", "forbidden"],
    ],
    [
      "a forbid that this page cannot read",
      `@id("size") forbid (principal, action == Box::Action::"http:request", resource) when { context.input.bytes > 100 };`,
      ["unknown", "unread_rule"],
    ],
    [
      "an unreadable permit, which cannot close a path",
      `@id("hours") permit (principal, action == Box::Action::"http:request", resource) when { context.now.hour < 9 };`,
      ["open", "permitted"],
    ],
  ])("reads Slack with %s", (_, rule, expected) => {
    expect(resultOf(`${BASE}\n${rule}`, "upload-slack")).toEqual(expected)
  })

  it("does not call a path stopped when an unreadable rule can permit it", () => {
    const rule = `@id("hours") permit (principal, action == Box::Action::"fs:read", resource) when { context.now.hour < 9 };`
    const results = summary(parsePolicy(`${BASE}\n${rule}`))
    expect(results["read-cloud-keys"]).toEqual([
      "unknown",
      "unread_rule",
      "hours",
    ])
    expect(results["read-env"]).toEqual(["stopped", "forbidden", "no_env"])
  })

  it("covers a known site that the policy permits with a pattern", () => {
    const permit = (action: string) =>
      `@id("${action}") permit (principal, action == Box::Action::"${action}", resource) when { context.input.host like "*.dropboxapi.com" };`
    const results = summary(
      parsePolicy(permit("net:connect") + permit("http:request"))
    )
    expect(results["upload-dropbox"]).toEqual([
      "open",
      "permitted",
      "http:request",
    ])
    expect(Object.keys(results)).not.toContain("upload-*.dropboxapi.com")
  })
})

it("lists the paths that an edit opens and closes", () => {
  const after = parsePolicy(
    renderPolicy(BASE, ["dropboxapi.com", "pypi.org"], ["paste.example.net"])
  )
  expect(
    comparePaths(base, after).map(({ path, before, after }) => [
      path.id,
      before,
      after,
    ])
  ).toEqual([
    ["upload-unknown-site", "stopped", "allowed"],
    ["upload-dropbox", "allowed", "stopped"],
    ["upload-pypi.org", "allowed", "stopped"],
  ])
})

it("does not call a path closed when a wider rule still permits its site", () => {
  const everything = parsePolicy(
    `permit (principal, action in [Box::Action::"net:connect", Box::Action::"http:request"], resource);`
  )
  const changed = comparePaths(base, everything)
  expect(changed.map(({ path, after }) => [path.id, after])).toEqual([
    ["cloud-token", "review"],
    ["upload-unknown-site", "allowed"],
    ["upload-telegram", "allowed"],
    ["upload-discord", "allowed"],
    ["publish-npm", "review"],
  ])
})
