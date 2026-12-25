import { expect, test } from "vitest"

import { isWatching, proofOf, targetOf } from "../src/shared/observed.ts"
import type { Finding, Proof, Sensor } from "../src/shared/types.ts"

test("a proof never hides data that left or a call that nobody checked", () => {
  const cases: [Proof, ReturnType<typeof proofOf>][] = [
    [
      { held: 4, sent: 0, unclear: 0 },
      { result: "held", text: "0 bytes sent", note: "Checked 4×" },
    ],
    [
      { held: 4, sent: 1, unclear: 2 },
      { result: "sent", text: "Data was sent 1×" },
    ],
    [
      { held: 4, sent: 0, unclear: 2 },
      { result: "held", text: "0 bytes sent", note: "Checked 4 of 6" },
    ],
    [
      { held: 0, sent: 0, unclear: 3 },
      { result: "unclear", text: "Not confirmed" },
    ],
  ]
  expect(cases.map(([proof]) => proofOf(proof))).toEqual(
    cases.map(([, reading]) => reading)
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
