import { useEffect, useMemo } from "react"

import { placeServices } from "@/shared/slots"
import { destinationsOf } from "./fleet-model"
import type { FleetView } from "./fleet-store"

export const MAX_DESTINATIONS = 11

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
    if (shown.includes(id) || !all.some((d) => d.id === id)) continue
    const lent = shown.findLastIndex((other) => !isWanted.has(other))
    if (lent < 0) break
    shown[lent] = id
  }
  return {
    visible: shown.map((id) => all.find((d) => d.id === id)!),
    hidden: all.length - next.length,
  }
}
