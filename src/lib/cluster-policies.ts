import type { ClusterPolicy } from "@/shared/types"

/** The policy that the hub publishes its revisions to. The Policy tab can change only this one. */
export const isFleetPolicy = (policy: ClusterPolicy) =>
  policy.fleet && !policy.guard

const rank = (policy: ClusterPolicy) =>
  isFleetPolicy(policy) ? 0 : policy.guard ? 2 : 1

/** The fleet policy, then the other policies, then the guards, each group by name. */
export const inListOrder = (policies: ClusterPolicy[]): ClusterPolicy[] =>
  policies.toSorted((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name))

/** The policies that Test a policy can test beside the fleet policy. A guard only forbids. */
export const testable = (policies: ClusterPolicy[]): ClusterPolicy[] =>
  inListOrder(policies).filter(
    (policy) => !policy.guard && !isFleetPolicy(policy)
  )

/** Who changes a policy that the Policy tab only shows. */
export const ownerNote = (policy: ClusterPolicy): string =>
  policy.fleet
    ? "Fleet wrote this guard when you published a rule to some agents. Change it in Attack paths."
    : `Fleet shows this ${policy.guard ? "guard" : "policy"} and does not change it. Another tool or person owns it.`

export const agentsText = (policy: ClusterPolicy): string =>
  policy.agents.length === 0
    ? "No agent loaded it"
    : `${policy.agents.length} ${policy.agents.length === 1 ? "agent" : "agents"}`
