import { expect, test } from "vitest"

import { isWatching, proofText, targetOf } from "../src/shared/observed.ts"
import type { Finding, Proof, Sensor } from "../src/shared/types.ts"

test("a proof never hides data that left or a call that nobody checked", () => {
  const cases: [Proof, string][] = [
    [{ held: 4, sent: 0, unclear: 0 }, "Sensor saw no data leave 4×"],
    [{ held: 4, sent: 1, unclear: 2 }, "Sensor saw data leave 1×"],
    [
      { held: 4, sent: 0, unclear: 2 },
      "Sensor saw no data leave 4×, 2× unclear",
    ],
    [{ held: 0, sent: 0, unclear: 3 }, "Sensor could not check this"],
  ]
  expect(cases.map(([proof]) => proofText(proof))).toEqual(
    cases.map(([, text]) => text)
  )
})

test("a sensor that is faulty or silent does not watch", () => {
  const sensor: Sensor = {
    node: "a",
    healthy: true,
    problems: [],
    unseen: 0,
    lastSeenAt: 1000,
  }
  expect([
    isWatching(sensor, 90_999),
    isWatching(sensor, 91_000),
    isWatching({ ...sensor, healthy: false }, 1000),
  ]).toEqual([true, false, false])
})

test("a finding names the host only when Box named it", () => {
  const finding = { address: "2001:db8::1", port: 443 } as Finding
  expect([
    targetOf(finding),
    targetOf({ ...finding, host: "github.com" }),
  ]).toEqual(["[2001:db8::1]:443", "github.com:443"])
})
