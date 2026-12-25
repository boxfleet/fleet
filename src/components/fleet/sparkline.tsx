import { cn } from "@/lib/utils"
import { countsAt, TREND_MINUTES, type Trend } from "@/shared/trend"

const HEIGHT = 20
const STEP = 5

export function Sparkline({
  trend,
  now,
  className,
}: {
  trend: Trend
  now: number
  className?: string
}) {
  const counts = countsAt(trend, now)
  const peak = Math.max(...counts, 1)
  const total = counts.reduce((sum, count) => sum + count, 0)
  return (
    <svg
      role="img"
      aria-label={`${total} in the last ${TREND_MINUTES} minutes`}
      width={TREND_MINUTES * STEP}
      height={HEIGHT}
      className={cn("shrink-0", className)}
    >
      {counts.map((count, index) => {
        const minutes = TREND_MINUTES - 1 - index
        const height = count ? Math.max(3, (count / peak) * HEIGHT) : 1
        return (
          <g key={index}>
            <title>
              {count} {minutes === 0 ? "this minute" : `${minutes} min ago`}
            </title>
            <rect
              x={index * STEP}
              width={STEP}
              height={HEIGHT}
              fill="transparent"
            />
            <rect
              x={index * STEP}
              y={HEIGHT - height}
              width={STEP - 2}
              height={height}
              rx={1}
              fill="currentColor"
              opacity={count ? 1 : 0.3}
            />
          </g>
        )
      })}
    </svg>
  )
}
