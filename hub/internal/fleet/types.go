package fleet

import "strands-fleet/hub/internal/policy"

type Verdict string

const (
	Permit Verdict = "permit"
	Deny   Verdict = "deny"
)

type Enforcement string

const (
	Enforce Enforcement = "enforce"
	LogOnly Enforcement = "log_only"
)

type Phase string

const (
	Starting Phase = "starting"
	Running  Phase = "running"
	Stopped  Phase = "stopped"
	Failed   Phase = "failed"
)

type Decision struct {
	ID       string  `json:"id"`
	RunID    string  `json:"runId"`
	BoxName  string  `json:"boxName"`
	At       int64   `json:"at"`
	Action   string  `json:"action"`
	Category string  `json:"category"`
	Resource string  `json:"resource"`
	Verdict  Verdict `json:"verdict"`
	Cause    string  `json:"cause"`
	// Enforced is false when log-only mode let a denial through.
	Enforced    bool     `json:"enforced"`
	Rule        string   `json:"rule"`
	Reason      string   `json:"reason,omitempty"`
	Description string   `json:"description,omitempty"`
	WouldDeny   []string `json:"wouldDeny"`
	Host        string   `json:"host,omitempty"`
	Port        int64    `json:"port,omitempty"`
	Method      string   `json:"method,omitempty"`
	File        string   `json:"file,omitempty"`
	Command     string   `json:"command,omitempty"`
	CommandArgs []string `json:"commandArgs"`
}

type LoadedPolicy struct {
	Subject     string      `json:"subject"`
	Digest      string      `json:"digest,omitempty"`
	Enforcement Enforcement `json:"enforcement"`
	At          int64       `json:"at"`
}

type Refusal struct {
	Subject string `json:"subject"`
	Reason  string `json:"reason"`
	At      int64  `json:"at"`
}

type Run struct {
	RunID      string        `json:"runId"`
	BoxName    string        `json:"boxName"`
	Phase      Phase         `json:"phase"`
	StartedAt  int64         `json:"startedAt"`
	LastSeenAt int64         `json:"lastSeenAt"`
	Permits    int           `json:"permits"`
	Denies     int           `json:"denies"`
	Policy     *LoadedPolicy `json:"policy,omitempty"`
	Refusal    *Refusal      `json:"refusal,omitempty"`
}

func (r *Run) ended() bool { return r.Phase == Stopped || r.Phase == Failed }

// Profile is what the operator tells the hub about a box. Box telemetry carries only a generated ID.
type Profile struct {
	BoxName   string `json:"boxName"`
	Name      string `json:"name"`
	Group     string `json:"group"`
	Agent     string `json:"agent"`
	Simulated bool   `json:"simulated"`
}

type Host struct {
	Host       string `json:"host"`
	Permits    int    `json:"permits"`
	Denies     int    `json:"denies"`
	LastSeenAt int64  `json:"lastSeenAt"`
}

type Snapshot struct {
	Now       int64             `json:"now"`
	Runs      []Run             `json:"runs"`
	Profiles  []Profile         `json:"profiles"`
	Hosts     []Host            `json:"hosts"`
	Decisions []Decision        `json:"decisions"`
	Revisions []policy.Revision `json:"revisions"`
}

type Delta struct {
	Now         int64             `json:"now"`
	Runs        []Run             `json:"runs"`
	RemovedRuns []string          `json:"removedRuns"`
	Profiles    []Profile         `json:"profiles"`
	Hosts       []Host            `json:"hosts"`
	Decisions   []Decision        `json:"decisions"`
	Revisions   []policy.Revision `json:"revisions"`
}

func (d Delta) empty() bool {
	return len(d.Runs)+len(d.RemovedRuns)+len(d.Profiles)+len(d.Hosts)+len(d.Decisions)+len(d.Revisions) == 0
}

// Status is what a restarted hub cannot learn again.
type Status struct {
	Runs     []Run     `json:"runs"`
	Profiles []Profile `json:"profiles"`
}
