import { describe, expect, it } from "vitest"

import {
  accepts,
  NO_FILTER,
  placeOf,
  searchOf,
  type Filter,
} from "../src/lib/filter.ts"

const traffic = {
  name: "ci-fixer",
  group: "CI",
  app: "npm",
  denied: false,
}

describe("the traffic filter", () => {
  it.each<[string, Partial<Filter>, boolean]>([
    ["no filter", {}, true],
    ["its box", { boxes: ["web", "ci-fixer"] }, true],
    ["another box", { boxes: ["web"] }, false],
    [
      "its box and another app",
      { boxes: ["ci-fixer"], apps: ["slack"] },
      false,
    ],
    ["its team", { team: "CI" }, true],
    ["another team", { team: "Docs" }, false],
    ["denied traffic only", { deniedOnly: true }, false],
  ])("with %s", (_, filter, expected) => {
    expect(accepts({ ...NO_FILTER, ...filter }, traffic)).toBe(expected)
  })
})

it("restores the same view from its link", () => {
  const place = {
    tab: "blocked" as const,
    scene: true,
    filter: {
      boxes: ["a & b", "c"],
      apps: ["npm"],
      team: "R=D",
      deniedOnly: true,
    },
  }
  expect(placeOf(searchOf(place))).toEqual(place)
  expect(searchOf(placeOf("?tab=nonsense"))).toBe("")
})
