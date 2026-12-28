import { expect, it } from "vitest"

import {
  agentsText,
  inListOrder,
  isFleetPolicy,
  ownerNote,
  testable,
} from "./cluster-policies"
import type { ClusterPolicy } from "@/shared/types"

const policy = (
  name: string,
  given: Partial<ClusterPolicy> = {}
): ClusterPolicy => ({
  name,
  text: "",
  guard: false,
  fleet: false,
  agents: [],
  ...given,
})

const fleet = policy("fleet", { fleet: true })
const fleetGuard = policy("fleet-rule-boxes", { fleet: true, guard: true })
const scout = policy("scout", {
  agents: [{ namespace: "ai-agents", name: "scout" }],
})
const egress = policy("native-egress", { guard: true })

it("the fleet policy comes first, then the other policies, then the guards", () => {
  const names = inListOrder([egress, scout, fleetGuard, fleet]).map(
    ({ name }) => name
  )
  expect(names).toEqual(["fleet", "scout", "fleet-rule-boxes", "native-egress"])
})

it("only the policy that the hub publishes to can change in the Policy tab", () => {
  expect([fleet, fleetGuard, scout, egress].map(isFleetPolicy)).toEqual([
    true,
    false,
    false,
    false,
  ])
})

it("a policy that the tab only shows says who changes it", () => {
  expect(ownerNote(fleetGuard)).toContain("Attack paths")
  expect(ownerNote(scout)).toContain("this policy")
  expect(ownerNote(egress)).toContain("this guard")
})

it("a policy says how many agents loaded it", () => {
  expect(agentsText(fleet)).toBe("No agent loaded it")
  expect(agentsText(scout)).toBe("1 agent")
  expect(
    agentsText({ ...scout, agents: [...scout.agents, ...scout.agents] })
  ).toBe("2 agents")
})

it("Test a policy offers the policies of another owner, and no guard", () => {
  const names = testable([egress, scout, fleetGuard, fleet]).map(
    ({ name }) => name
  )
  expect(names).toEqual(["scout"])
})
