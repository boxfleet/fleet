export const TREND_MINUTES = 15

/** Counts for the last minutes, oldest first. `minute` numbers the newest one. */
export interface Trend {
  minute: number
  counts: number[]
}

export const minuteOf = (at: number) => Math.floor(at / 60_000)

export const newTrend = (now: number): Trend => ({
  minute: minuteOf(now),
  counts: Array(TREND_MINUTES).fill(0),
})

export function countsAt({ minute, counts }: Trend, now: number): number[] {
  const passed = Math.min(Math.max(0, minuteOf(now) - minute), TREND_MINUTES)
  return [...counts.slice(passed), ...Array(passed).fill(0)]
}

export function add(trend: Trend, now: number): Trend {
  const counts = countsAt(trend, now)
  counts[TREND_MINUTES - 1]++
  return { minute: Math.max(trend.minute, minuteOf(now)), counts }
}

export const totalAt = (trend: Trend, now: number): number =>
  countsAt(trend, now).reduce((sum, count) => sum + count, 0)
