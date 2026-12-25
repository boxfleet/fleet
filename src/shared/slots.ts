const IDLE_MS = 20_000

export interface Placeable {
  id: string
  lastSeenAt: number
  blocked: boolean
}

/**
 * Keeps every service in its slot, because a tile that moves makes people block the wrong one.
 * When the map is full, a newcomer takes the slot of the service that is idle for longest.
 */
export function placeServices(
  previous: string[],
  services: Placeable[],
  max: number,
  now: number
): string[] {
  const byId = new Map(services.map((s) => [s.id, s]))
  const slots = previous.filter((id) => byId.has(id))
  const newcomers = services
    .filter((d) => !slots.includes(d.id))
    .sort((a, b) => b.lastSeenAt - a.lastSeenAt)

  // An empty map fills in name order, so that a reload puts each service in the same place.
  if (slots.length === 0) {
    return newcomers
      .slice(0, max)
      .map(({ id }) => id)
      .sort()
  }

  for (const newcomer of newcomers) {
    if (slots.length < max) {
      slots.push(newcomer.id)
      continue
    }
    const idle = slots
      .map((id) => byId.get(id)!)
      .filter((d) => !d.blocked && now - d.lastSeenAt > IDLE_MS)
      .sort((a, b) => a.lastSeenAt - b.lastSeenAt)[0]
    if (!idle || idle.lastSeenAt >= newcomer.lastSeenAt) break
    slots[slots.indexOf(idle.id)] = newcomer.id
  }
  return slots
}
