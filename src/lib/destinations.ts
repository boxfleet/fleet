import { useEffect, useMemo } from "react"

import { placeServices } from "@/shared/slots"
import { serviceById } from "@/components/fleet/marks"
import { destinationsOf, LOCAL_ID, type Destination } from "./fleet-model"
import type { FleetView } from "./fleet-store"

export const MAX_DESTINATIONS = 11

/** A place that no box has called yet, which the story can still need. */
const unseen = (id: string): Destination & { id: string } => ({
  id,
  service: serviceById(id),
  hosts: [],
  requests: 0,
  denies: 0,
  lastSeenAt: 0,
  blocked: false,
})

/** The caller keeps the slots, so that the order survives a change of tab. */
export function useVisibleDestinations(
  view: FleetView,
  slots: string[],
  onSlots: (slots: string[]) => void,
  wanted: string[]
) {
  const all = useMemo(
    () => destinationsOf(view).map((d) => ({ ...d, id: d.service.id })),
    [view]
  )
  const find = (id: string) => all.find((d) => d.id === id) ?? unseen(id)
  const next = placeServices(slots, all, MAX_DESTINATIONS, view.now)
  const nextKey = next.join()
  const isNew = nextKey !== slots.join()
  useEffect(() => {
    if (isNew) onSlots(nextKey ? nextKey.split(",") : [])
  }, [isNew, nextKey, onSlots])

  // A filter borrows the slots of other services, and gives them back when it ends.
  const shown = [...next]
  const isWanted = new Set(wanted)
  for (const id of isWanted) {
    if (shown.includes(id) || id === LOCAL_ID) continue
    const lent = shown.findLastIndex((other) => !isWanted.has(other))
    if (shown.length < MAX_DESTINATIONS) shown.push(id)
    else if (lent < 0) break
    else shown[lent] = id
  }
  return {
    visible: shown.map(find),
    hidden: all.length - next.length,
  }
}
