import { describe, expect, it } from "vitest"

import type { Guard } from "@/shared/types"
import { describeReach, isNowhere, reaches, reachOf } from "./guards"

const atlas = { namespace: "research", name: "atlas" }
const GUARDS: Guard[] = [
  { name: "fleet-a-boxes", rule: "a", text: "", boxes: [atlas] },
  { name: "fleet-a-namespaces", rule: "a", text: "", namespaces: ["support"] },
  { name: "fleet-b-boxes", rule: "b", text: "", boxes: [] },
]

describe("reachOf", () => {
  it("joins the two guards of a rule", () => {
    const reach = reachOf(GUARDS, "a")
    expect(reach).toEqual({ boxes: [atlas], namespaces: ["support"] })
    expect(describeReach(reach)).toBe("atlas and the namespace support")
  })

  it("reaches a named box, and every box of a namespace", () => {
    const reach = reachOf(GUARDS, "a")
    expect(reaches(reach, atlas)).toBe(true)
    expect(reaches(reach, { namespace: "support", name: "echo" })).toBe(true)
    expect(reaches(reach, { namespace: "research", name: "nova" })).toBe(false)
    expect(reaches(reach, { namespace: "other", name: "atlas" })).toBe(false)
  })

  it("is nowhere for a rule with no guard", () => {
    expect(isNowhere(reachOf(GUARDS, "b"))).toBe(true)
    expect(isNowhere(reachOf(GUARDS, "c"))).toBe(true)
  })
})
