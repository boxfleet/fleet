package discovery

import (
	"cmp"
	"fmt"
	"slices"
	"strings"

	"strands-fleet/hub/internal/fleet"
)

// Case is one line of the simulator's input. It leaves out what Box does not record, and the
// simulator decides if that matters.
type Case struct {
	ID       string   `json:"caseId"`
	Action   string   `json:"action"`
	Input    Input    `json:"input"`
	Observed Observed `json:"observed"`
	Count    int      `json:"count"`
	Boxes    []string `json:"boxes"`
}

type Input struct {
	Host   string  `json:"host"`
	Port   int64   `json:"port"`
	Method string  `json:"method,omitempty"`
	Path   *string `json:"path,omitempty"`
}

type Observed struct {
	Verdict fleet.Verdict `json:"verdict"`
	Rule    string        `json:"rule"`
}

// Cases groups the connection and request decisions that have the same input and result.
func Cases(decisions []fleet.Decision) []Case {
	cases, _ := group(decisions)
	return cases
}

// group also returns the case ID of each decision ID.
func group(decisions []fleet.Decision) ([]Case, map[string]string) {
	type key struct {
		action, host string
		port         int64
		method, path string
		hasPath      bool
		verdict      fleet.Verdict
		rule         string
	}
	cases := map[key]*Case{}
	boxes := map[key]map[string]bool{}
	members := map[key][]string{}
	for _, d := range unique(decisions) {
		if d.Action != connectAction && d.Action != requestAction {
			continue
		}
		k := key{action: d.Action, host: d.Host, port: d.Port, method: d.Method, verdict: d.Verdict, rule: d.Rule}
		if d.Action == requestAction {
			k.path, k.hasPath = pathOf(d)
		}
		if cases[k] == nil {
			input := Input{Host: k.host, Port: k.port, Method: k.method}
			if k.hasPath {
				input.Path = &k.path
			}
			cases[k] = &Case{Action: k.action, Input: input, Observed: Observed{k.verdict, k.rule}}
			boxes[k] = map[string]bool{}
		}
		cases[k].Count++
		boxes[k][d.BoxName] = true
		members[k] = append(members[k], d.ID)
	}
	keys := make([]key, 0, len(cases))
	for k := range cases {
		keys = append(keys, k)
	}
	slices.SortFunc(keys, func(a, b key) int {
		return cmp.Or(cmp.Compare(a.host, b.host), cmp.Compare(a.port, b.port), cmp.Compare(b.action, a.action),
			cmp.Compare(a.method, b.method), cmp.Compare(a.path, b.path), cmp.Compare(a.verdict, b.verdict),
			cmp.Compare(a.rule, b.rule))
	})
	list := make([]Case, 0, len(keys))
	caseOf := map[string]string{}
	for i, k := range keys {
		found := cases[k]
		found.ID, found.Boxes = fmt.Sprintf("recorded-%04d", i+1), sorted(boxes[k])
		list = append(list, *found)
		for _, id := range members[k] {
			caseOf[id] = found.ID
		}
	}
	return list, caseOf
}

// pathOf reads the path from the resource, which Box writes as "host:port/path" without a query.
func pathOf(d fleet.Decision) (string, bool) {
	path, ok := strings.CutPrefix(d.Resource, fmt.Sprintf("%s:%d", d.Host, d.Port))
	return path, ok && strings.HasPrefix(path, "/")
}
