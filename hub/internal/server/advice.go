package server

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os/exec"
	"slices"
	"strings"
	"syscall"
	"time"

	"strands-fleet/hub/internal/discovery"
	"strands-fleet/hub/internal/policy"
)

const (
	draftPath  = "/api/change/draft"
	impactPath = "/api/change/impact"

	simulatorTimeout = time.Minute
	simulatorGrace   = 5 * time.Second
	// The simulator exits with this code when a person must correct the policy.
	simulatorRefused = 2
	simulatorName    = "box-policy-simulate: "

	maxChangedCases = 500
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
	case "POST " + impactPath:
		return a.impact(w, r)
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
	}](w, r, "Send `leaveOut`, a list of host names.")
	if err != nil {
		return err
	}
	evidence, err := a.evidence()
	if err != nil {
		return err
	}
	answer := draftAnswer{
		Report: discovery.Discover(evidence.Decisions, evidence.Findings), Rev: evidence.Revision.Rev,
	}
	candidate, err := discovery.Draft(evidence.Revision.Base, answer.Report, body.LeaveOut)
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

// impact is the simulator's report without the cases that do not change.
type impact struct {
	BoxVersion     string           `json:"boxVersion"`
	Rev            int              `json:"rev"`
	Totals         map[string]int   `json:"totals"`
	UnknownBecause map[string]int   `json:"unknownBecause"`
	Cases          []map[string]any `json:"cases"`
	// Omitted counts the changed cases that are not in Cases.
	Omitted int `json:"omitted"`
}

func (a *advisor) impact(w http.ResponseWriter, r *http.Request) error {
	const usage = "Send `text`, the base policy, up to 256 KiB."
	if a.simulator == "" {
		return &httpError{http.StatusNotImplemented, "This hub has no simulator. Start it with HUB_SIMULATOR."}
	}
	body, err := readJSON[struct {
		Text string `json:"text"`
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
	current := evidence.Revision
	draft, err := policy.Render(policy.Draft{
		Base: body.Text, BlockedHosts: current.BlockedHosts, AllowedHosts: current.AllowedHosts,
	})
	if err != nil {
		return err
	}
	cases := discovery.Cases(evidence.Decisions)
	if len(cases) == 0 {
		return &httpError{http.StatusConflict, "No box has recorded a connection or a request yet."}
	}
	report, err := a.simulate(r.Context(), map[string]any{
		"baseline": current.Text, "candidate": draft, "cases": cases,
	})
	if err != nil {
		return err
	}
	report.Rev = current.Rev
	return send(w, http.StatusOK, report)
}

func (a *advisor) simulate(ctx context.Context, job any) (impact, error) {
	input, err := json.Marshal(job)
	if err != nil {
		return impact{}, err
	}
	ctx, cancel := context.WithTimeout(ctx, simulatorTimeout)
	defer cancel()
	select {
	case a.turn <- struct{}{}:
		defer func() { <-a.turn }()
	case <-ctx.Done():
		return impact{}, &httpError{http.StatusServiceUnavailable, "The simulator is busy. Try again."}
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
			return impact{}, &httpError{http.StatusUnprocessableEntity, message}
		}
		if ctx.Err() != nil {
			return impact{}, &httpError{http.StatusGatewayTimeout, "The simulator took too long."}
		}
		return impact{}, fmt.Errorf("simulator: %w: %s", err, strings.TrimSpace(problem.String()))
	}
	var report impact
	if err := json.Unmarshal(output.Bytes(), &report); err != nil {
		return impact{}, fmt.Errorf("the simulator's report: %w", err)
	}
	report.keepChanges()
	return report, nil
}

func (i *impact) keepChanges() {
	i.Cases = slices.DeleteFunc(i.Cases, func(c map[string]any) bool {
		return c["change"] == "still_permitted" || c["change"] == "still_denied"
	})
	count := func(c map[string]any) float64 { n, _ := c["count"].(float64); return n }
	slices.SortStableFunc(i.Cases, func(a, b map[string]any) int { return cmp.Compare(count(b), count(a)) })
	i.Omitted = max(0, len(i.Cases)-maxChangedCases)
	i.Cases = i.Cases[:len(i.Cases)-i.Omitted]
}
