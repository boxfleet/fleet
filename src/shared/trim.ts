/** Drops the oldest entries, because an agent chooses how many hosts and records it makes. */
export function trim<T>(entries: Map<string, T> | Set<string>, limit: number) {
  for (const key of entries.keys()) {
    if (entries.size <= limit) return
    entries.delete(key)
  }
}
