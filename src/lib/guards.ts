import type { BoxRef, Guard } from "@/shared/types"
import type { FleetBox } from "./fleet-model"

/** The boxes and namespaces that have a rule through a guard. */
export interface Reach {
  boxes: BoxRef[]
  namespaces: string[]
}

const joined = new Intl.ListFormat("en")

/** The Box Operator names a box by its namespace, which is its group here, and its name. */
export const refOf = ({ group, name }: FleetBox): BoxRef => ({
  namespace: group,
  name,
})

export const isSameBox = (a: BoxRef, b: BoxRef) =>
  a.namespace === b.namespace && a.name === b.name

export function reachOf(guards: Guard[], rule: string): Reach {
  const own = guards.filter((guard) => guard.rule === rule)
  return {
    boxes: own.flatMap(({ boxes }) => boxes ?? []),
    namespaces: own.flatMap(({ namespaces }) => namespaces ?? []),
  }
}

export const isNowhere = ({ boxes, namespaces }: Reach) =>
  boxes.length + namespaces.length === 0

export const reaches = ({ boxes, namespaces }: Reach, box: BoxRef) =>
  namespaces.includes(box.namespace) ||
  boxes.some((known) => isSameBox(known, box))

export const describeReach = ({ boxes, namespaces }: Reach) =>
  joined.format([
    ...boxes.map(({ name }) => name),
    ...namespaces.map((name) => `the namespace ${name}`),
  ])
