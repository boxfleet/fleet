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
	// Network is known when a sensor sees the box.
	Network *Network `json:"network,omitempty"`
}

// Network is where a sensor sees a box.
type Network struct {
	Node      string `json:"node"`
	Namespace string `json:"namespace"`
	Pod       string `json:"pod"`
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

// Route counts the calls from one box to one host, or to its own files and shell when Host is empty.
type Route struct {
	BoxName string `json:"boxName"`
	Host    string `json:"host,omitempty"`
	Permits Trend  `json:"permits"`
	Denies  Trend  `json:"denies"`
	// Open holds the HTTP methods whose latest call went ahead. It is empty when the policy stops them all.
	Open []string `json:"open,omitempty"`
}

// Denial counts the repeats of one denial: the same box, target and rule.
type Denial struct {
	ID      string   `json:"id"`
	Latest  Decision `json:"latest"`
	Count   int      `json:"count"`
	FirstAt int64    `json:"firstAt"`
	Trend   Trend    `json:"trend"`
	Proof   *Proof   `json:"proof,omitempty"`
}

// Proof counts what a sensor saw of the repeats of one denial.
type Proof struct {
	Held    int `json:"held"`
	Sent    int `json:"sent"`
	Unclear int `json:"unclear"`
}

type FindingKind string

const (
	// Direct is traffic of a process other than Box's own.
	Direct FindingKind = "direct"
	// AfterDenial is a request that Box denied and that still sent data.
	AfterDenial FindingKind = "after_denial"
	// Unrecorded is traffic of Box's own process with no decision that explains it.
	Unrecorded FindingKind = "unrecorded"
	// BlockedHost is traffic to a host that the newest policy blocks.
	BlockedHost FindingKind = "blocked_host"
)

// Finding is a difference between what a sensor saw and what the policy or Box says. It covers all
// connections of one process to one address.
type Finding struct {
	ID        string      `json:"id"`
	Kind      FindingKind `json:"kind"`
	FirstAt   int64       `json:"firstAt"`
	LastAt    int64       `json:"lastAt"`
	Count     int         `json:"count"`
	BytesSent int64       `json:"bytesSent"`
	Network   Network     `json:"network"`
	BoxName   string      `json:"boxName,omitempty"`
	Binary    string      `json:"binary"`
	Address   string      `json:"address"`
	Port      int64       `json:"port"`
	Host      string      `json:"host,omitempty"`
	// Declared is true when Box reported a tool that runs outside its gateway.
	Declared bool `json:"declared"`
	// Program is how Box names the program when Box started it, so a policy can name it too.
	Program string `json:"program,omitempty"`

	container string
}

// Sensor is the last health report from one node.
type Sensor struct {
	Node       string   `json:"node"`
	Healthy    bool     `json:"healthy"`
	Problems   []string `json:"problems"`
	Unseen     int64    `json:"unseen"`
	LastSeenAt int64    `json:"lastSeenAt"`
}

type RuleHits struct {
	Rule string `json:"rule"`
	Hits int    `json:"hits"`
}

type Snapshot struct {
	Now       int64             `json:"now"`
	Runs      []Run             `json:"runs"`
	Profiles  []Profile         `json:"profiles"`
	Hosts     []Host            `json:"hosts"`
	Routes    []Route           `json:"routes"`
	Denials   []Denial          `json:"denials"`
	Findings  []Finding         `json:"findings"`
	Sensors   []Sensor          `json:"sensors"`
	RuleHits  []RuleHits        `json:"ruleHits"`
	Decisions []Decision        `json:"decisions"`
	Revisions []policy.Revision `json:"revisions"`

	Copies []CopyRun `json:"copies"`
	// Copyable has the boxes that a connected script can copy.
	Copyable []string   `json:"copyable"`
	WayIns   []WayInRun `json:"wayIns"`
	// TestableWayIns has the attacks whose way in a connected script can test.
	TestableWayIns []string `json:"testableWayIns"`

	// Guards is nil in a hub that cannot give a rule to some boxes only.
	Guards []policy.Guard `json:"guards,omitzero"`
	// BoxPolicies has the boxes that must load another text than the newest revision: a guard reaches
	// them, or the Box Operator gives them another policy.
	BoxPolicies []BoxPolicy `json:"boxPolicies,omitzero"`
	// Policies is nil in a hub beside no Box Operator, which knows its own policy only.
	Policies []policy.ClusterPolicy `json:"policies,omitzero"`
}

// BoxPolicy is the policy that one box must load. Only its text and its digest are its own.
type BoxPolicy struct {
	Box string `json:"box"`
	policy.Revision
}

type Delta struct {
	Now         int64             `json:"now"`
	Runs        []Run             `json:"runs"`
	RemovedRuns []string          `json:"removedRuns"`
	Profiles    []Profile         `json:"profiles"`
	Hosts       []Host            `json:"hosts"`
	Routes      []Route           `json:"routes"`
	Denials     []Denial          `json:"denials"`
	Findings    []Finding         `json:"findings"`
	Sensors     []Sensor          `json:"sensors"`
	RuleHits    []RuleHits        `json:"ruleHits"`
	Decisions   []Decision        `json:"decisions"`
	Revisions   []policy.Revision `json:"revisions"`

	Copies []CopyRun  `json:"copies"`
	WayIns []WayInRun `json:"wayIns"`
	// A delta has these two only when they changed. An empty list says that no script is left.
	Copyable       []string `json:"copyable,omitzero"`
	TestableWayIns []string `json:"testableWayIns,omitzero"`
	// A delta has these two together, when a guard, the revision or a profile changed.
	Guards      []policy.Guard `json:"guards,omitzero"`
	BoxPolicies []BoxPolicy    `json:"boxPolicies,omitzero"`
	// A delta has every policy of the cluster when one of them changed.
	Policies []policy.ClusterPolicy `json:"policies,omitzero"`
}

func (d Delta) empty() bool {
	return len(d.Runs)+len(d.RemovedRuns)+len(d.Profiles)+len(d.Hosts)+len(d.Routes)+
		len(d.Denials)+len(d.RuleHits)+len(d.Decisions)+len(d.Revisions)+
		len(d.Findings)+len(d.Sensors)+len(d.Copies)+len(d.WayIns) == 0 &&
		d.Copyable == nil && d.TestableWayIns == nil && d.Guards == nil && d.BoxPolicies == nil && d.Policies == nil
}

// Status is what a restarted hub cannot learn again.
type Status struct {
	Runs     []Run      `json:"runs"`
	Profiles []Profile  `json:"profiles"`
	Copies   []CopyRun  `json:"copies"`
	WayIns   []WayInRun `json:"wayIns"`
}
