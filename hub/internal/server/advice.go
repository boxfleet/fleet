package server

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"net/http"
	"os/exec"
	"slices"
	"strings"
	"syscall"
	"time"

	"strands-fleet/hub/internal/discovery"
	"strands-fleet/hub/internal/fleet"
	"strands-fleet/hub/internal/policy"
)

const (
	draftPath  = "/api/change/draft"
	replayPath = "/api/change/replay"

	simulatorTimeout = time.Minute
	simulatorGrace   = 5 * time.Second
	// The simulator exits with this code when a person must correct the policy.
	simulatorRefused = 2
	simulatorName    = "box-policy-simulate: "
)

// advisor drafts a policy from recorded decisions and tests one on them. It publishes nothing.
type advisor struct {
	evidence  func() (discovery.Evidence, error)
	simulator string
	// turn lets one simulator run at a time.
	turn chan struct{}
}

func newAdvisor(evidence func() (discovery.Evidence, error), simulator string) *advisor {
	return &advisor{evidence: evidence, simulator: simulator, turn: make(chan struct{}, 1)}
}

// Advice serves the draft and impact routes alone, on the evidence of a hub that does not have them.
func Advice(evidence func() (discovery.Evidence, error), simulator string) http.Handler {
	advisor := newAdvisor(evidence, simulator)
	return handler(func(w http.ResponseWriter, r *http.Request) error {
		if err := requireLocalCaller(r); err != nil {
			return err
		}
		return advisor.serve(w, r)
	})
}

func (a *advisor) serve(w http.ResponseWriter, r *http.Request) error {
	switch r.Method + " " + r.URL.Path {
	case "POST " + draftPath:
		return a.draft(w, r)
	case "POST " + replayPath:
		return a.replay(w, r)
	}
	return errNotFound
}

type draftAnswer struct {
	Report discovery.Report `json:"report"`
	// Rev is the revision that the draft narrows.
	Rev int `json:"rev"`
	// Base is the new base policy, or empty with a Problem.
	Base    string `json:"base"`
	Problem string `json:"problem"`
}

func (a *advisor) draft(w http.ResponseWriter, r *http.Request) error {
	body, err := readJSON[struct {
		LeaveOut []string `json:"leaveOut"`
		Policy   string   `json:"policy"`
	}](w, r, "Send `leaveOut`, a list of host names.")
	if err != nil {
		return err
	}
	evidence, err := a.evidence()
	if err != nil {
		return err
	}
	tested, err := scopeOf(evidence, body.Policy)
	if err != nil {
		return err
	}
	base := evidence.Revision.Base
	if body.Policy != "" {
		base = tested.old
	}
	answer := draftAnswer{
		Report: discovery.Discover(tested.decisions, tested.findings), Rev: evidence.Revision.Rev,
	}
	candidate, err := discovery.Draft(base, answer.Report, body.LeaveOut)
	switch {
	case errors.Is(err, discovery.ErrNothingObserved):
		answer.Problem = "No destination is left to allow, so a draft would block everything."
	case errors.Is(err, discovery.ErrAlreadyLimited):
		answer.Problem = "The policy already limits agents to what they used. To change that, edit the rules " +
			"observed_connections and observed_requests, or remove them first."
	case err != nil:
		return badRequest(err.Error())
	default:
		answer.Base = candidate.Text
	}
	return send(w, http.StatusOK, answer)
}

// scope is the part of the evidence that a test of one policy covers: the agents that have the
// policy, and what they did.
type scope struct {
	// old is the text of the policy as those agents have it now.
	old string
	// groups has the agents that load the same policy file together, because one file gives one
	// answer for each call.
	groups    []group
	decisions []fleet.Decision
	findings  []fleet.Finding
	// untested names the agents that have the policy in a file where the hub cannot find its text.
	untested []string
}

type group struct {
	file      string
	decisions []fleet.Decision
}

// scopeOf takes the policy file of each agent from the Box Operator, so that a test also has the
// guards and the other policies of the agent. An empty name is the fleet policy.
func scopeOf(evidence discovery.Evidence, name string) (scope, error) {
	tested := scope{old: evidence.Revision.Text, findings: evidence.Findings}
	agents := []policy.BoxRef{}
	for _, known := range evidence.Policies {
		if known.Guard || known.Name != name && (name != "" || !known.Fleet) {
			continue
		}
		agents = known.Agents
		if name != "" {
			tested.old = known.Text
		}
	}
	if name != "" && !slices.ContainsFunc(evidence.Policies, func(known policy.ClusterPolicy) bool {
		return known.Name == name && !known.Guard
	}) {
		return scope{}, badRequest("No policy has this name.")
	}
	if evidence.Files == nil {
		tested.decisions = evidence.Decisions
		tested.groups = []group{{tested.old, evidence.Decisions}}
		return tested, nil
	}

	byFile := map[string][]fleet.Decision{}
	has := func(box string) (string, bool) {
		file, known := evidence.Files[box]
		if !known && name == "" {
			// A box that the operator does not run has the fleet policy and nothing else.
			return tested.old, true
		}
		return file, known && strings.Contains(file, tested.old)
	}
	for _, decision := range evidence.Decisions {
		if file, ok := has(decision.BoxName); ok {
			byFile[file] = append(byFile[file], decision)
			tested.decisions = append(tested.decisions, decision)
		}
	}
	for _, file := range slices.Sorted(maps.Keys(byFile)) {
		tested.groups = append(tested.groups, group{file, byFile[file]})
	}
	if name != "" {
		tested.findings = slices.DeleteFunc(slices.Clone(evidence.Findings), func(finding fleet.Finding) bool {
			_, ok := has(finding.BoxName)
			return !ok
		})
	}
	for _, profile := range evidence.Profiles {
		box := policy.BoxRef{Namespace: profile.Group, Name: profile.Name}
		if _, ok := has(profile.BoxName); !ok && !profile.Simulated && slices.Contains(agents, box) &&
			!slices.Contains(tested.untested, profile.Name) {
			tested.untested = append(tested.untested, profile.Name)
		}
	}
	return tested, nil
}

// replay says what a new policy would have done with each recorded call.
type replay struct {
	BoxVersion string `json:"boxVersion"`
	// Rev is the revision that the new policy replaces.
	Rev   int      `json:"rev"`
	Boxes []string `json:"boxes"`
	// Untested names the agents that have the policy, but whose calls the test could not judge.
	Untested []string `json:"untested,omitempty"`
	Kinds    []kind   `json:"kinds"`
	// Calls holds a time, an index in Boxes and an index in Kinds for each call, because a hub can
	// have thousands of them.
	Calls [][3]int64 `json:"calls"`
}

// kind describes the calls that are the same apart from their time and box.
type kind struct {
	Host   string `json:"host"`
	Port   int64  `json:"port"`
	Method string `json:"method,omitempty"`
	Path   string `json:"path,omitempty"`
	// Before is what Box decided, and After what the new policy decides: permit, deny or unknown.
	Before string `json:"before"`
	After  string `json:"after"`
	// Rule stops the call. It is empty when no rule permits the call.
	Rule string `json:"rule,omitempty"`
	// Unsure says why After is unknown.
	Unsure string `json:"unsure,omitempty"`
}

// report is the part of the simulator's report that a replay needs.
type report struct {
	BoxVersion string `json:"boxVersion"`
	Cases      []struct {
		ID        string             `json:"caseId"`
		Input     discovery.Input    `json:"input"`
		Observed  discovery.Observed `json:"observed"`
		Change    string             `json:"change"`
		Candidate struct {
			Rules []string `json:"rules"`
		} `json:"candidate"`
		UnknownBecause string `json:"unknownBecause"`
	} `json:"cases"`
}

func (a *advisor) replay(w http.ResponseWriter, r *http.Request) error {
	const usage = "Send `text`, the base policy, up to 256 KiB."
	if a.simulator == "" {
		return &httpError{http.StatusNotImplemented, "This hub has no simulator. Start it with HUB_SIMULATOR."}
	}
	body, err := readJSON[struct {
		Text   string `json:"text"`
		Policy string `json:"policy"`
	}](w, r, usage)
	if err != nil {
		return err
	}
	if strings.TrimSpace(body.Text) == "" || len(body.Text) > maxPolicy {
		return badRequest(usage)
	}
	evidence, err := a.evidence()
	if err != nil {
		return err
	}
	tested, err := scopeOf(evidence, body.Policy)
	if err != nil {
		return err
	}
	current := evidence.Revision
	draft := body.Text
	if body.Policy == "" {
		draft, err = policy.Render(policy.Draft{
			Base: body.Text, BlockedHosts: current.BlockedHosts, AllowedHosts: current.AllowedHosts,
		})
		if err != nil {
			return err
		}
	}
	answer := replay{Rev: current.Rev, Untested: tested.untested, Boxes: []string{}, Kinds: []kind{}, Calls: [][3]int64{}}
	boxAt, kindAt := map[string]int{}, map[kind]int{}
	for _, group := range tested.groups {
		cases, calls := discovery.Calls(group.decisions)
		if len(cases) == 0 {
			continue
		}
		// The draft takes the place of the policy in the file, so every other part of the file stays.
		result, err := a.simulate(r.Context(), map[string]any{
			"baseline": group.file, "candidate": strings.Replace(group.file, tested.old, draft, 1), "cases": cases,
		})
		if err != nil {
			return err
		}
		answer.BoxVersion = result.BoxVersion
		answer.add(result, calls, boxAt, kindAt)
	}
	if answer.BoxVersion == "" {
		if body.Policy != "" {
			return conflict("No agent that has this policy has recorded a connection or a request yet.")
		}
		return conflict("No box has recorded a connection or a request yet.")
	}
	slices.SortStableFunc(answer.Calls, func(a, b [3]int64) int { return cmp.Compare(a[0], b[0]) })
	return send(w, http.StatusOK, answer)
}

func (a *advisor) simulate(ctx context.Context, job any) (report, error) {
	input, err := json.Marshal(job)
	if err != nil {
		return report{}, err
	}
	ctx, cancel := context.WithTimeout(ctx, simulatorTimeout)
	defer cancel()
	select {
	case a.turn <- struct{}{}:
		defer func() { <-a.turn }()
	case <-ctx.Done():
		return report{}, &httpError{http.StatusServiceUnavailable, "The simulator is busy. Try again."}
	}

	var output, problem bytes.Buffer
	command := exec.CommandContext(ctx, a.simulator, "--stdin")
	command.Stdin, command.Stdout, command.Stderr = bytes.NewReader(input), &output, &problem
	// A container client passes SIGTERM on, but a kill would leave its container behind.
	command.Cancel = func() error { return command.Process.Signal(syscall.SIGTERM) }
	command.WaitDelay = simulatorGrace
	if err := command.Run(); err != nil {
		var exit *exec.ExitError
		if errors.As(err, &exit) && exit.ExitCode() == simulatorRefused {
			message := strings.TrimPrefix(strings.TrimSpace(problem.String()), simulatorName)
			return report{}, &httpError{http.StatusUnprocessableEntity, message}
		}
		if ctx.Err() != nil {
			return report{}, &httpError{http.StatusGatewayTimeout, "The simulator took too long."}
		}
		return report{}, fmt.Errorf("simulator: %w: %s", err, strings.TrimSpace(problem.String()))
	}
	var result report
	if err := json.Unmarshal(output.Bytes(), &result); err != nil {
		return report{}, fmt.Errorf("the simulator's report: %w", err)
	}
	return result, nil
}

// add joins the two decisions of a call. One denial stops it, whatever the other one says.
func (answer *replay) add(result report, calls []discovery.Call, boxAt map[string]int, kindAt map[kind]int) {
	caseAt := map[string]int{}
	for i, c := range result.Cases {
		caseAt[c.ID] = i
	}
	for _, call := range calls {
		found := kind{Before: "permit", After: "permit"}
		for _, id := range call.CaseIDs {
			i, ok := caseAt[id]
			if !ok {
				continue
			}
			c := result.Cases[i]
			found.Host, found.Port, found.Method = c.Input.Host, c.Input.Port, c.Input.Method
			if c.Input.Path != nil {
				found.Path = *c.Input.Path
			}
			if c.Observed.Verdict == fleet.Deny {
				found.Before = "deny"
			}
			switch {
			case c.Change == "unknown" && found.After == "permit":
				found.After, found.Unsure = "unknown", c.UnknownBecause
			case strings.HasSuffix(c.Change, "_denied") && found.After != "deny":
				found.After, found.Unsure, found.Rule = "deny", "", strings.Join(c.Candidate.Rules, ", ")
			}
		}
		if found.Host == "" {
			continue
		}
		answer.Calls = append(answer.Calls, [3]int64{
			call.At, indexOf(boxAt, &answer.Boxes, call.BoxName), indexOf(kindAt, &answer.Kinds, found),
		})
	}
}

func indexOf[T comparable](known map[T]int, list *[]T, item T) int64 {
	at, ok := known[item]
	if !ok {
		at = len(*list)
		known[item] = at
		*list = append(*list, item)
	}
	return int64(at)
}
