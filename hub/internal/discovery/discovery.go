// Package discovery finds what boxes use from their recorded policy decisions, and drafts a tighter
// policy from it. It never publishes one.
package discovery

import (
	"cmp"
	"fmt"
	"maps"
	"net"
	"regexp"
	"slices"

	"strands-fleet/hub/internal/fleet"
	"strands-fleet/hub/internal/policy"
)

const (
	connectAction = "net:connect"
	requestAction = "http:request"

	// Box writes this cause only when a rule of the loaded policy permitted the action.
	causePermitted = "permitted"

	maxExamples = 3
)

type Review string

const (
	// Allow means that the policy permitted a request here, so a person can keep it.
	Allow Review = "allow"
	// KeepBlocked means that the policy denied everything here.
	KeepBlocked Review = "keep_blocked"
	// Investigate means that the evidence does not say enough for a rule.
	Investigate Review = "investigate"
)

type Report struct {
	FirstAt      int64        `json:"firstAt"`
	LastAt       int64        `json:"lastAt"`
	Boxes        []string     `json:"boxes"`
	Runs         int          `json:"runs"`
	Decisions    int          `json:"decisions"`
	Dependencies []Dependency `json:"dependencies"`
	// Outside counts the decisions on actions that discovery does not cover.
	Outside []Outside `json:"outside"`
	// Traffic is what a sensor saw and no decision of Box explains.
	Traffic []Traffic `json:"traffic"`
}

type Dependency struct {
	Host        string   `json:"host"`
	Port        int64    `json:"port"`
	Review      Review   `json:"review"`
	Reason      string   `json:"reason"`
	Methods     []Method `json:"methods"`
	Connections Counts   `json:"connections"`
	Boxes       []string `json:"boxes"`
	Runs        int      `json:"runs"`
	FirstAt     int64    `json:"firstAt"`
	LastAt      int64    `json:"lastAt"`
	Rules       []string `json:"rules"`
	// Examples are IDs of decisions, as "trace:span".
	Examples []string `json:"examples"`
}

type Method struct {
	Method string `json:"method"`
	Counts
	Paths int `json:"paths"`
}

type Counts struct {
	Permitted int `json:"permitted"`
	Denied    int `json:"denied"`
}

type Outside struct {
	Action string `json:"action"`
	Count  int    `json:"count"`
}

type Traffic struct {
	Kind    fleet.FindingKind `json:"kind"`
	Address string            `json:"address"`
	Port    int64             `json:"port"`
	Binary  string            `json:"binary"`
	Count   int               `json:"count"`
}

var methodName = regexp.MustCompile(`^[A-Z]{1,20}$`)

type endpoint struct {
	host string
	port int64
}

type gathered struct {
	connections Counts
	methods     map[string]*Counts
	paths       map[string]map[string]bool
	boxes, runs map[string]bool
	rules       map[string]bool
	examples    []string
	first, last int64
}

// Discover gives the same report for the same decisions in any order.
func Discover(decisions []fleet.Decision, findings []fleet.Finding) Report {
	decisions = unique(decisions)
	endpoints := map[endpoint]*gathered{}
	outside := map[string]int{}
	boxes, runs := map[string]bool{}, map[string]bool{}
	report := Report{Decisions: len(decisions)}
	for i, d := range decisions {
		boxes[d.BoxName], runs[d.RunID] = true, true
		if i == 0 {
			report.FirstAt = d.At
		}
		report.LastAt = d.At
		if d.Action != connectAction && d.Action != requestAction {
			outside[d.Action]++
			continue
		}
		key := endpoint{d.Host, d.Port}
		g, ok := endpoints[key]
		if !ok {
			g = &gathered{
				methods: map[string]*Counts{}, paths: map[string]map[string]bool{},
				boxes: map[string]bool{}, runs: map[string]bool{}, rules: map[string]bool{}, first: d.At,
			}
			endpoints[key] = g
		}
		g.add(d)
	}
	report.Boxes, report.Runs = sorted(boxes), len(runs)
	report.Dependencies = make([]Dependency, 0, len(endpoints))
	for key, g := range endpoints {
		report.Dependencies = append(report.Dependencies, g.dependency(key))
	}
	slices.SortFunc(report.Dependencies, func(a, b Dependency) int {
		return cmp.Or(cmp.Compare(a.Host, b.Host), cmp.Compare(a.Port, b.Port))
	})
	report.Outside = make([]Outside, 0, len(outside))
	for _, action := range slices.Sorted(maps.Keys(outside)) {
		report.Outside = append(report.Outside, Outside{action, outside[action]})
	}
	report.Traffic = trafficOf(findings)
	return report
}

func unique(decisions []fleet.Decision) []fleet.Decision {
	kept := slices.Clone(decisions)
	slices.SortFunc(kept, func(a, b fleet.Decision) int {
		return cmp.Or(cmp.Compare(a.At, b.At), cmp.Compare(a.ID, b.ID))
	})
	return slices.CompactFunc(kept, func(a, b fleet.Decision) bool { return a.ID == b.ID })
}

func (g *gathered) add(d fleet.Decision) {
	g.last = d.At
	g.boxes[d.BoxName], g.runs[d.RunID] = true, true
	g.rules[d.Rule] = true
	if len(g.examples) < maxExamples {
		g.examples = append(g.examples, d.ID)
	}
	if d.Action == connectAction {
		count(&g.connections, d)
		return
	}
	if g.methods[d.Method] == nil {
		g.methods[d.Method] = &Counts{}
	}
	count(g.methods[d.Method], d)
	if path, ok := pathOf(d); ok {
		if g.paths[d.Method] == nil {
			g.paths[d.Method] = map[string]bool{}
		}
		g.paths[d.Method][path] = true
	}
}

func (g *gathered) dependency(key endpoint) Dependency {
	dependency := Dependency{
		Host: key.host, Port: key.port, Methods: make([]Method, 0, len(g.methods)),
		Connections: g.connections, Boxes: sorted(g.boxes), Runs: len(g.runs),
		FirstAt: g.first, LastAt: g.last, Rules: sorted(g.rules), Examples: g.examples,
	}
	for _, name := range slices.Sorted(maps.Keys(g.methods)) {
		dependency.Methods = append(dependency.Methods, Method{name, *g.methods[name], len(g.paths[name])})
	}
	dependency.Review, dependency.Reason = dependency.review()
	return dependency
}

func (d Dependency) review() (Review, string) {
	permitted := 0
	for _, method := range d.Methods {
		permitted += method.Permitted
	}
	if len(d.Methods) == 0 {
		permitted = d.Connections.Permitted
	}
	switch {
	case d.Host == "" || d.Port <= 0 || d.Port > 65535:
		return Investigate, "The record does not name a host and a port."
	case permitted == 0:
		return KeepBlocked, "The policy denied every request."
	case net.ParseIP(d.Host) != nil:
		return Investigate, "This is an address, so the evidence does not say which service it is."
	case !policy.IsBlockableHost(d.Host):
		return Investigate, "This is not a full host name, so a rule cannot name it safely."
	case len(d.permittedMethods()) > 0:
		return Allow, "The policy permitted these requests. The records do not say if they succeeded."
	case len(d.Methods) == 0:
		return Investigate, "Box permitted a connection and recorded no request on it."
	}
	return Investigate, "A rule cannot name the method of these requests."
}

func (d Dependency) permittedMethods() []Method {
	return slices.DeleteFunc(slices.Clone(d.Methods), func(m Method) bool {
		return m.Permitted == 0 || !methodName.MatchString(m.Method)
	})
}

func (d Dependency) String() string { return fmt.Sprintf("%s:%d", d.Host, d.Port) }

func trafficOf(findings []fleet.Finding) []Traffic {
	seen := map[Traffic]int{}
	for _, f := range findings {
		if f.Kind == fleet.Direct || f.Kind == fleet.Unrecorded {
			seen[Traffic{Kind: f.Kind, Address: f.Address, Port: f.Port, Binary: f.Binary}] += f.Count
		}
	}
	traffic := make([]Traffic, 0, len(seen))
	for t, total := range seen {
		t.Count = total
		traffic = append(traffic, t)
	}
	slices.SortFunc(traffic, func(a, b Traffic) int {
		return cmp.Or(cmp.Compare(a.Address, b.Address), cmp.Compare(a.Port, b.Port),
			cmp.Compare(a.Binary, b.Binary), cmp.Compare(a.Kind, b.Kind))
	})
	return traffic
}

// count takes a denial that log-only mode let through as a denial, because the policy denied it.
func count(c *Counts, d fleet.Decision) {
	if d.Verdict == fleet.Permit && d.Cause == causePermitted {
		c.Permitted++
	} else if d.Verdict == fleet.Deny {
		c.Denied++
	}
}

func sorted(set map[string]bool) []string { return slices.Sorted(maps.Keys(set)) }
