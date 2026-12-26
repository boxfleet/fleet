package discovery

import (
	"cmp"
	"slices"

	"strands-fleet/hub/internal/fleet"
)

// Call is one attempt of an agent to reach a host. Box decides an HTTP call twice, for its
// connection and for its request, so a call holds the IDs of one or two cases.
type Call struct {
	At      int64
	BoxName string
	CaseIDs []string
}

// Calls returns the cases of the decisions, and the calls in the order that the agents made them.
func Calls(decisions []fleet.Decision) ([]Case, []Call) {
	type address struct {
		run, host string
		port      int64
	}
	cases, caseOf := group(decisions)
	calls := []Call{}
	// The calls whose connection went ahead, and whose request did not come yet.
	waiting := map[address][]int{}
	ordered := unique(decisions)
	slices.SortStableFunc(ordered, func(a, b fleet.Decision) int {
		return cmp.Or(cmp.Compare(a.At, b.At), cmp.Compare(stageOf(a), stageOf(b)))
	})
	for _, d := range ordered {
		id, ok := caseOf[d.ID]
		if !ok {
			continue
		}
		from := address{d.RunID, d.Host, d.Port}
		if open := waiting[from]; d.Action == requestAction && len(open) > 0 {
			calls[open[0]].CaseIDs = append(calls[open[0]].CaseIDs, id)
			waiting[from] = open[1:]
			continue
		}
		if d.Action == connectAction && (d.Verdict == fleet.Permit || !d.Enforced) {
			waiting[from] = append(waiting[from], len(calls))
		}
		calls = append(calls, Call{At: d.At, BoxName: d.BoxName, CaseIDs: []string{id}})
	}
	return cases, calls
}

func stageOf(d fleet.Decision) int {
	if d.Action == connectAction {
		return 0
	}
	return 1
}
