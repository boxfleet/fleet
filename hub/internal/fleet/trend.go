package fleet

const trendMinutes = 15

// Trend counts events in the last minutes, oldest first. Minute numbers the newest one.
type Trend struct {
	Minute int64             `json:"minute"`
	Counts [trendMinutes]int `json:"counts"`
}

func minuteOf(at int64) int64 { return at / 60_000 }

func newTrend(now int64) Trend { return Trend{Minute: minuteOf(now)} }

func (t Trend) add(now int64) Trend {
	next := Trend{Minute: max(t.Minute, minuteOf(now))}
	if passed := next.Minute - t.Minute; passed < trendMinutes {
		copy(next.Counts[:], t.Counts[passed:])
	}
	next.Counts[trendMinutes-1]++
	return next
}
