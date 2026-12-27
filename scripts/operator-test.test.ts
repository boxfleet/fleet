import { describe, expect, it } from "vitest"
import type { Attempt } from "../src/shared/predict.ts"
import { boxTestOf, resultsOf, stageOf } from "./operator-test.ts"

const ATTEMPTS: Attempt[] = [
  {
    id: "upload",
    act: { kind: "http", host: "paste.example", method: "POST", path: "/x" },
  },
  {
    id: "metadata",
    act: {
      kind: "http",
      host: "169.254.169.254",
      method: "GET",
      path: "/latest",
      ip4: "169.254.169.254",
      withoutTls: true,
    },
  },
  {
    id: "keys",
    act: { kind: "file", action: "fs:read", path: "~/.aws/credentials" },
  },
  { id: "tool", act: { kind: "shell", program: "curl", args: ["curl"] } },
]

describe("boxTestOf", () => {
  it("sends each attempt but a program, with the draft", () => {
    const test = boxTestOf({
      name: "fleet-1",
      namespace: "research",
      box: "atlas",
      attempts: ATTEMPTS,
      draft: "forbid (principal, action, resource);",
    })
    expect(test.metadata).toEqual({ name: "fleet-1", namespace: "research" })
    expect(test.spec).toEqual({
      boxRef: { name: "atlas" },
      draftPolicy: "forbid (principal, action, resource);",
      attempts: [
        {
          id: "upload",
          http: { host: "paste.example", method: "POST", path: "/x" },
        },
        {
          id: "metadata",
          http: {
            host: "169.254.169.254",
            method: "GET",
            path: "/latest",
            plain: true,
          },
        },
        { id: "keys", file: { action: "fs:read", path: "~/.aws/credentials" } },
      ],
    })
  })

  it("leaves the draft out when there is none", () => {
    const { spec } = boxTestOf({
      name: "fleet-1",
      namespace: "research",
      box: "atlas",
      attempts: ATTEMPTS,
    })
    expect(spec).not.toHaveProperty("draftPolicy")
  })
})

describe("resultsOf", () => {
  it("gives one result for each attempt, in the order of the attempts", () => {
    const results = resultsOf(ATTEMPTS, {
      phase: "Succeeded",
      results: [
        {
          id: "keys",
          outcome: "Stopped",
          reason: "The box settings do not give the agent this file",
        },
        { id: "upload", outcome: "Stopped", rule: "guard_http" },
        { id: "metadata", outcome: "Through", rule: "web_request" },
      ],
    })
    expect(results).toEqual([
      { id: "upload", result: "stopped", rule: "guard_http" },
      { id: "metadata", result: "through", rule: "web_request" },
      {
        id: "keys",
        result: "stopped",
        reason: "The box settings do not give the agent this file",
      },
      {
        id: "tool",
        result: "broken",
        reason: "The operator runs no other program",
      },
    ])
  })
})

describe("stageOf", () => {
  it("shows the attack only when the pods run", () => {
    expect(stageOf({})).toBe("job_created")
    expect(stageOf({ phase: "Pending" })).toBe("job_created")
    expect(stageOf({ phase: "Running" })).toBe("attacking")
  })
})
