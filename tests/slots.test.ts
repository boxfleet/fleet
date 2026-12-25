import { expect, test } from "vitest"

import { placeServices, type Placeable } from "../src/shared/slots.ts"

const NOW = 100_000

const at = (id: string, lastSeenAt: number, blocked = false): Placeable => ({
  id,
  lastSeenAt,
  blocked,
})

test("a new service goes last, whatever its name", () => {
  const seen = [at("slack", NOW), at("github", NOW), at("asana", NOW)]
  expect(placeServices(["slack", "github"], seen, 5, NOW)).toEqual([
    "slack",
    "github",
    "asana",
  ])
})

test("a full map does not change while its services are active", () => {
  const seen = [at("a", NOW - 5_000), at("b", NOW - 9_000), at("c", NOW)]
  expect(placeServices(["a", "b"], seen, 2, NOW)).toEqual(["a", "b"])
})

test("a newcomer takes the slot that is idle for longest", () => {
  const seen = [at("a", NOW - 30_000), at("b", NOW - 60_000), at("c", NOW)]
  expect(placeServices(["a", "b"], seen, 2, NOW)).toEqual(["a", "c"])
})

test("a blocked service keeps its slot", () => {
  const seen = [at("a", NOW - 60_000, true), at("b", NOW), at("c", NOW)]
  expect(placeServices(["a", "b"], seen, 2, NOW)).toEqual(["a", "b"])
})

test("an empty map has the same order after each reload", () => {
  const seen = [at("slack", NOW), at("npm", NOW - 1), at("old", NOW - 9_000)]
  expect(placeServices([], seen, 2, NOW)).toEqual(["npm", "slack"])
  expect(placeServices([], seen.toReversed(), 2, NOW)).toEqual(["npm", "slack"])
})
