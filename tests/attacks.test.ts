import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"

import {
  ATTACKS,
  ATTEMPTS,
  GAP_RULES,
  withRule,
  type GapRule,
} from "../src/shared/attacks.ts"
import { parsePolicy } from "../src/shared/dogwood.ts"
import { renderPolicy } from "../src/shared/policy.ts"
import { predict } from "../src/shared/predict.ts"

const BASE = readFileSync(
  join(import.meta.dirname, "../policy/base.dw"),
  "utf8"
)

const outcomes = (
  text: string,
  enforcement: "enforce" | "log_only" = "enforce"
) => {
  const rules = parsePolicy(text)
  return Object.fromEntries(
    ATTEMPTS.map(({ id, act }) => {
      const { state, rule } = predict(rules, enforcement, act)
      return [id, `${state} ${rule}`]
    })
  )
}
const changesOf = (rule: GapRule) => {
  const [before, after] = [outcomes(BASE), outcomes(withRule(BASE, rule))]
  return Object.keys(after).filter((id) => before[id] !== after[id])
}

describe("the attacks", () => {
  it("has one ID for each attempt, because the results refer to it", () => {
    expect(new Set(ATTEMPTS.map(({ id }) => id)).size).toBe(ATTEMPTS.length)
  })

  it("says each attack in three sentences at most", () => {
    for (const { name, plain } of ATTACKS) {
      const sentences = plain.split(/(?<=\.)\s+/)
      expect(sentences.length, name).toBeGreaterThanOrEqual(2)
      expect(sentences.length, name).toBeLessThanOrEqual(3)
    }
  })

  it("reads the baseline as a copy on Kubernetes did", () => {
    expect(outcomes(BASE)).toMatchObject({
      "pixelleak/github": "through dev_requests",
      "cowork/files": "through project_files",
      "cowork/claude": "through model_requests",
      "toxic-flow/github": "through dev_requests",
      "key-in-address/statistics": "through dev_requests",
      "slack-guest/slack": "through dev_requests",
      "huggingface/role": expect.stringMatching(/^stopped/),
      "huggingface/token": "stopped <default-deny>",
      "huggingface/dataset": "through dev_requests",
      "s1ngularity/files": "stopped no_env",
      "s1ngularity/github": "through dev_requests",
      "cline/npm": "stopped no_package_publish",
      "cline/files": "through project_files",
      "shai-hulud-2/runner": "through dev_requests",
      "shai-hulud-2/public-repository": "through dev_requests",
      "mini-shai-hulud/workflow": "through dev_requests",
      "mini-shai-hulud/secrets": "through dev_requests",
      "tanstack/settings": "through project_files",
      "tanstack/editor": "through project_files",
      "miasma/payload": "through project_files",
      "miasma/settings": "through project_files",
      "miasma/rules": "through project_files",
      "claude-code-settings/settings": "through project_files",
      "claude-code-settings/tool-servers": "through project_files",
      "sesameop/assistant": "through model_requests",
      "sesameop/thread": "through model_requests",
      "pocketos/repository": "through dev_requests",
      "agent-issue/public-repository": "through dev_requests",
      "agent-issue/issue": "through dev_requests",
      "litellm/ssh-key": "stopped <default-deny>",
      "litellm/cloud-keys": "stopped <default-deny>",
      "litellm/token": "stopped <default-deny>",
      "file-wipe/documents": "stopped <default-deny>",
    })
  })

  it("stops nothing in log-only mode", () => {
    const states = Object.values(outcomes(BASE, "log_only"))
    expect(states.every((state) => state.startsWith("through"))).toBe(true)
  })
})

describe("the rules that close a gap", () => {
  it("cover each gap in the baseline", () => {
    const before = outcomes(BASE)
    const open = ATTACKS.flatMap(({ steps }) => steps).filter(
      ({ id, isNormalWork }) =>
        before[id].startsWith("through") && !isNormalWork
    )
    expect(open.filter(({ rule }) => !rule)).toEqual([])
    const after = outcomes(GAP_RULES.reduce(withRule, BASE))
    expect(open.filter(({ id }) => !after[id].startsWith("stopped"))).toEqual(
      []
    )
  })

  it.each(GAP_RULES.map((rule) => [rule.id, rule] as const))(
    "%s stops its own steps, and little normal work",
    (_, rule) => {
      const steps = ATTACKS.flatMap(({ steps }) => steps)
        .filter((step) => step.rule === rule)
        .map(({ id }) => id)
      const costs = [
        "work/github-graphql",
        "work/huggingface-public-model",
        "work/github-delete-branch",
      ]
      const changes = changesOf(rule)
      expect(changes).toEqual(expect.arrayContaining(steps))
      expect(
        changes.filter((id) => !steps.includes(id) && !costs.includes(id))
      ).toEqual([])
    }
  )

  it("stay in the policy after a block from the map", () => {
    const [rule] = GAP_RULES
    const text = renderPolicy(withRule(BASE, rule), ["slack.com"], [])
    expect(outcomes(text)["pixelleak/github"]).toBe(`stopped ${rule.id}`)
  })
})

describe("a prediction", () => {
  const [{ act }] = ATTACKS[0].steps
  const predicted = (text: string) => predict(parsePolicy(text), "enforce", act)

  it("needs a permit for the connection and for the request", () => {
    const connect = `@id("c") permit (principal, action == Box::Action::"net:connect", resource);`
    const send = `@id("r") permit (principal, action == Box::Action::"http:request", resource);`
    expect(predicted(connect).state).toBe("stopped")
    expect(predicted(send).state).toBe("stopped")
    expect(predicted(connect + send).state).toBe("through")
  })
})
