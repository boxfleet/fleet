import { expect, it } from "vitest"

import type { Revision } from "@/shared/types"
import { matrixOf } from "./box-paths"
import type { FleetBox } from "./fleet-model"
import type { Flow } from "./flows"

const permit = `permit (principal, action in [Box::Action::"net:connect", Box::Action::"http:request"], resource);`
const revisions = [
  { rev: 1, fileName: "r1.dw", text: permit },
  { rev: 2, fileName: "r2.dw", text: `forbid (principal, action, resource);` },
] as Revision[]

const box = (name: string, subject?: string, enforcement = "enforce") =>
  ({
    name,
    run: {
      boxName: name,
      policy: subject && { subject, enforcement },
    },
  }) as FleetBox

it("offers a block only while the current policy leaves the path open", () => {
  const boxes = [box("behind", "r1.dw")]
  const blockableAt = (known: Revision[]) =>
    matrixOf(boxes, known, [])
      .filter(({ blockableApp }) => blockableApp)
      .map(({ blockableApp }) => blockableApp)
  expect(blockableAt(revisions)).toEqual([])
  expect(blockableAt(revisions.slice(0, 1))).toEqual([
    "metadata",
    "dropbox",
    "github",
    "huggingface",
    "slack",
    "linear",
    "claude",
    "openai",
    "telegram",
    "discord",
    "npm",
  ])
})

it("predicts from the policy that each box loaded, not from the newest one", () => {
  const boxes = [
    box("updated", "r2.dw"),
    box("behind", "r1.dw"),
    box("log-only", "r2.dw", "log_only"),
    box("lost", "other.dw"),
    box("two-files", "r1.dw, extra.dw"),
    box("starting"),
  ]
  const flows = [{ box: boxes[1], app: "slack", permits: 2 }] as Flow[]
  const row = matrixOf(boxes, revisions, flows).find(
    ({ path }) => path.id === "upload-slack"
  )!
  expect(row.blockableApp).toBeUndefined()
  expect(
    row.cells.map(({ box, state, reason, inUse }) => [
      box.name,
      state,
      reason,
      inUse,
    ])
  ).toEqual([
    ["updated", "stopped", undefined, false],
    ["behind", "open", undefined, true],
    ["log-only", "open", undefined, false],
    [
      "lost",
      "unknown",
      "The hub does not have the policy that this box loaded",
      false,
    ],
    ["two-files", "unknown", "This box loads more than one policy file", false],
    ["starting", "unknown", "This box has not reported its policy", false],
  ])
})

it("still lists the paths when it cannot predict for any box", () => {
  const rows = matrixOf([box("lost", "other.dw")], revisions, [])
  expect(new Set(rows.map(({ cells: [cell] }) => cell.state))).toEqual(
    new Set(["unknown"])
  )
})

it("does not call a path stopped on a log-only box when only another box names its site", () => {
  const named = (action: string) =>
    `@id("${action}") permit (principal, action == Box::Action::"${action}", resource) when { context.input.host == "files.example.org" };`
  const known = [
    { fileName: "old.dw", text: named("net:connect") + named("http:request") },
    { fileName: "new.dw", text: `forbid (principal, action, resource);` },
  ] as Revision[]
  const boxes = [
    box("behind", "old.dw"),
    box("log-only", "new.dw", "log_only"),
    box("updated", "new.dw"),
  ]
  const row = matrixOf(boxes, known, []).find(
    ({ path }) => path.id === "upload-files.example.org"
  )!
  expect(row.cells.map(({ state }) => state)).toEqual([
    "unknown",
    "unknown",
    "stopped",
  ])
})
