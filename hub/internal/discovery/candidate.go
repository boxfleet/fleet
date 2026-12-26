package discovery

import (
	"errors"
	"fmt"
	"slices"
	"strings"
	"unicode"

	"strands-fleet/hub/internal/policy"
)

const (
	connectionsRule = "observed_connections"
	requestsRule    = "observed_requests"
)

var (
	ErrNothingObserved = errors.New("no permitted request was observed, so a candidate would block everything")
	ErrAlreadyLimited  = errors.New("the baseline already holds the rules of an earlier candidate, so remove them first")
)

// Candidate is a draft for a person to review.
type Candidate struct {
	Text           string `json:"text"`
	Digest         string `json:"digest"`
	BaselineDigest string `json:"baselineDigest"`
	// Kept are the dependencies that the candidate leaves open.
	Kept []Dependency `json:"kept"`
	// LeftOut are the dependencies that the baseline may permit and the candidate denies.
	LeftOut []Dependency `json:"leftOut"`
}

// Draft adds two forbid rules to the baseline and changes nothing in it. A forbid can only narrow a
// policy, so the candidate permits nothing that the baseline denies, whatever the evidence says.
func Draft(baseline string, report Report, leaveOut []string) (Candidate, error) {
	if strings.Contains(baseline, connectionsRule) || strings.Contains(baseline, requestsRule) {
		return Candidate{}, ErrAlreadyLimited
	}
	for _, host := range leaveOut {
		if !slices.ContainsFunc(report.Dependencies, func(d Dependency) bool { return d.Host == host }) {
			return Candidate{}, fmt.Errorf("no box used %q, so it cannot be left out", host)
		}
	}
	candidate := Candidate{BaselineDigest: policy.DigestOf(baseline), Kept: []Dependency{}, LeftOut: []Dependency{}}
	for _, d := range report.Dependencies {
		if d.Review == Allow && !slices.Contains(leaveOut, d.Host) {
			candidate.Kept = append(candidate.Kept, d)
		} else {
			candidate.LeftOut = append(candidate.LeftOut, d)
		}
	}
	if len(candidate.Kept) == 0 {
		return Candidate{}, ErrNothingObserved
	}
	var connections, requests []string
	for _, d := range candidate.Kept {
		target := fmt.Sprintf("context.input.host == %q && context.input.port == %d", d.Host, d.Port)
		connections = append(connections, "  ("+target+")")
		for _, m := range d.permittedMethods() {
			requests = append(requests, fmt.Sprintf("  (%s && context.input.method == %q)", target, m.Method))
		}
	}
	candidate.Text = strings.Join([]string{
		strings.TrimRightFunc(baseline, unicode.IsSpace),
		limit(connectionsRule, connectAction, "This agent did not use this destination while it was observed.", connections),
		limit(requestsRule, requestAction, "This agent did not make this kind of request while it was observed.", requests),
	}, "\n\n") + "\n"
	candidate.Digest = policy.DigestOf(candidate.Text)
	return candidate, nil
}

func limit(id, action, description string, allowed []string) string {
	return fmt.Sprintf(`@id("%s")
@description("%s")
forbid (principal, action == Box::Action::"%s", resource)
unless {
%s
};`, id, description, action, strings.Join(allowed, " ||\n"))
}
