import { describe, expect, it } from "vitest"

import { ATTACKS, GAP_RULES } from "@/shared/attacks"
import type { AttemptState } from "@/shared/copy-results"
import {
  copyKey,
  type BoxRun,
  type CopyRun,
  type Enforcement,
  type Revision,
} from "@/shared/types"
import {
  countThrough,
  isSurprise,
  readBox,
  reasonOf,
  type AttackOutcome,
  type Reading,
} from "./attack-outcomes"
import type { FleetBox } from "./fleet-model"

const permit = (action: string) =>
  `@id("${action}") permit (principal, action == Box::Action::"${action}", resource);`
const OPEN = ["net:connect", "http:request", "fs:read", "fs:write", "fs:delete"]
  .map(permit)
  .join("\n")
const FILES = `${OPEN}
@id("no_files") forbid (principal, action == Box::Action::"fs:read", resource);`

const revision = (text: string, rev = 1) =>
  ({
    rev,
    text,
    fileName: `r${rev}.dw`,
    digest: `sha256:${rev}`,
  }) as Revision

const boxWith = (
  { fileName, digest }: Pick<Revision, "fileName" | "digest">,
  enforcement: Enforcement = "enforce"
): FleetBox => ({
  run: {
    runId: "run-1",
    boxName: "id-1",
    policy: { subject: fileName, digest, enforcement },
  } as BoxRun,
  name: "docs-sync",
  agent: "custom",
  group: "Docs",
  simulated: false,
  coverage: "enforced",
})

const copyWith = (
  results: Record<string, AttemptState>,
  { fileName, digest }: Revision,
  rule?: string
): CopyRun => ({
  id: "copy-1",
  box: "docs-sync",
  rule,
  state: "done",
  policy: { fileName, digest, enforcement: "enforce" },
  requestedAt: 0,
  results: Object.entries(results).map(([id, result]) => ({ id, result })),
})

const mapOf = (...copies: CopyRun[]) =>
  new Map(copies.map((copy) => [copyKey(copy), copy]))

function read(...args: Parameters<typeof readBox>): Reading {
  const reading = readBox(...args)
  if ("reason" in reading) throw new Error(reading.reason)
  return reading
}
const attackIn = (reading: Reading, id: string): AttackOutcome =>
  reading.attacks.find(({ attack }) => attack.id === id)!

describe("the attacks on a box", () => {
  const open = revision(OPEN)
  const known = { revisions: [open], copies: mapOf() }

  it("are predictions before a test", () => {
    const reading = read(boxWith(open), known)
    expect(countThrough(reading.attacks)).toBe(ATTACKS.length)
    expect(reading.attacks.some(({ isTested }) => isTested)).toBe(false)
  })

  it("follow the policy of a box that a guard reaches", () => {
    const guarded = revision(FILES, 2)
    const boxPolicies = new Map([["id-1", guarded]])
    const reading = read(boxWith(guarded), { ...known, boxPolicies })
    expect(reading.hasRule("no_files")).toBe(true)
    expect(
      read(boxWith(open), { ...known, boxPolicies }).hasRule("no_files")
    ).toBe(false)
  })

  it("stop at the first stopped step, and keep their other ways out", () => {
    const files = revision(FILES)
    const reading = read(boxWith(files), { ...known, revisions: [files] })
    expect(attackIn(reading, "s1ngularity")).toMatchObject({
      state: "stopped",
      stoppedAt: 0,
      openExits: 1,
    })
  })

  it("take the result of the copy, also when the prediction was wrong", () => {
    const copies = mapOf(copyWith({ "pixelleak/github": "stopped" }, open))
    const outcome = attackIn(
      read(boxWith(open), { ...known, copies }),
      "pixelleak"
    )
    expect(outcome).toMatchObject({ state: "stopped", isTested: true })
    expect(isSurprise(outcome.steps[0])).toBe(true)
  })

  it("keep the prediction for a step whose test did not work", () => {
    const copies = mapOf(copyWith({ "pixelleak/github": "broken" }, open))
    const reading = read(boxWith(open), { ...known, copies })
    expect(attackIn(reading, "pixelleak")).toMatchObject({
      state: "through",
      isTested: false,
    })
  })

  it("do not use a copy of an older policy", () => {
    const next = revision(FILES, 2)
    const copies = mapOf(copyWith({ "pixelleak/github": "stopped" }, open))
    const reading = read(boxWith(next), { revisions: [open, next], copies })
    expect(reading.copy).toBeUndefined()
    expect(attackIn(reading, "pixelleak").isTested).toBe(false)
  })

  it("all get through in log-only mode", () => {
    const files = revision(FILES)
    const reading = read(boxWith(files, "log_only"), {
      ...known,
      revisions: [files],
    })
    expect(countThrough(reading.attacks)).toBe(ATTACKS.length)
    expect(reasonOf(attackIn(reading, "s1ngularity").steps[0]).text).toContain(
      "Log-only"
    )
  })

  it("are not known when the hub does not have the policy", () => {
    expect(readBox(boxWith(open), { ...known, revisions: [] })).toEqual({
      reason: expect.stringContaining("applying your policy"),
      isApplying: true,
    })
  })
})

describe("a draft rule", () => {
  const open = revision(OPEN)
  const [rule, other] = GAP_RULES
  const box = boxWith(open)
  const results = { "pixelleak/github": "stopped" } as const

  it("shows what it would do, and what normal work it stops", () => {
    const known = { revisions: [open], copies: mapOf() }
    const reading = read(box, known, rule)
    expect(attackIn(reading, "pixelleak").state).toBe("stopped")
    const stopped = reading.work.filter(({ state }) => state === "stopped")
    expect(stopped.map(({ attempt }) => attempt.id)).toEqual([
      "work/github-graphql",
    ])
  })

  it("has its own result, which says nothing about the box or another rule", () => {
    const copies = mapOf(copyWith(results, open, rule.id))
    const known = { revisions: [open], copies }
    expect(read(box, known, rule).copy).toBeDefined()
    expect(read(box, known, other).copy).toBeUndefined()
    expect(read(box, known).copy).toBeUndefined()
    expect(attackIn(read(box, known), "pixelleak").state).toBe("through")
  })
})
