// Package fleet keeps the live state of the boxes that report to the hub.
package fleet

import (
	"strings"
	"time"

	"strands-fleet/hub/internal/otlp"
	"strands-fleet/hub/internal/policy"
)

const (
	maxRuns      = 2_000
	maxProfiles  = 2 * maxRuns
	maxHosts     = 500
	maxDecisions = 400
	maxSeen      = 20_000

	silentAfter  = int64(90 * time.Second / time.Millisecond)
	endedRunTTL  = int64(time.Minute / time.Millisecond)
	silentRunTTL = int64(24 * time.Hour / time.Millisecond)
)

const (
	policyScope  = "strands-box.policy"
	controlScope = "strands-box.control"

	boxNameKey   = "strands.box.name"
	boxSourceKey = "strands.box.source"
	runIDKey     = "strands.box.run.id"

	actionKey      = "strands.box.policy.action"
	categoryKey    = "strands.box.policy.category"
	resourceKey    = "strands.box.policy.resource"
	verdictKey     = "strands.box.policy.verdict"
	causeKey       = "strands.box.policy.cause"
	enforcedKey    = "strands.box.policy.enforced"
	ruleKey        = "strands.box.policy.rule"
	reasonKey      = "strands.box.policy.reason"
	descriptionKey = "strands.box.policy.description"
	wouldDenyKey   = "strands.box.policy.would_deny.ids"
	hostKey        = "server.address"
	portKey        = "server.port"
	methodKey      = "http.request.method"
	fileKey        = "file.path"
	commandKey     = "process.command"
	commandArgsKey = "process.command_args"

	operationKey     = "strands.box.control.operation"
	outcomeKey       = "strands.box.control.outcome"
	subjectKey       = "strands.box.control.subject"
	digestKey        = "strands.box.control.digest"
	enforcementKey   = "strands.box.control.enforcement"
	controlReasonKey = "strands.box.control.reason"

	boxStarted      = "box_started"
	workloadStarted = "workload_started"
	boxStopped      = "box_stopped"
	policyInstalled = "policy_installed"
	policyRefused   = "policy_refused"
)

// Fleet is not safe for concurrent use. Its caller holds a lock, so that a snapshot and the next
// delta never overlap.
type Fleet struct {
	clock func() int64

	runs      *ordered[*Run]
	profiles  *ordered[Profile]
	hosts     *ordered[Host]
	seen      *set
	decisions []Decision
	revisions []policy.Revision

	changedRuns     *set
	removedRuns     *set
	changedHosts    *set
	changedProfiles *set
	newDecisions    []Decision
	newRevisions    []policy.Revision
}

func Now() int64 { return time.Now().UnixMilli() }

// New takes a clock that returns Unix milliseconds.
func New(clock func() int64) *Fleet {
	f := &Fleet{
		clock:    clock,
		runs:     newOrdered[*Run](),
		profiles: newOrdered[Profile](),
		hosts:    newOrdered[Host](),
		seen:     newOrdered[struct{}](),
	}
	f.clearChanges()
	return f
}

// Ingest returns how many records were new. Box sends each one as a log record and again as a span.
func (f *Fleet) Ingest(records []otlp.Record) int {
	accepted := 0
	for _, record := range records {
		runID, boxName := text(record.Resource[runIDKey]), text(record.Resource[boxNameKey])
		// Only the box's own records are evidence. A relayed agent payload carries source "agent".
		if text(record.Resource[boxSourceKey]) != "box" || runID == "" || boxName == "" {
			continue
		}
		if record.Scope != policyScope && record.Scope != controlScope {
			continue
		}
		id := record.TraceID + ":" + record.SpanID
		if _, ok := f.seen.get(id); ok {
			continue
		}
		f.seen.set(id, struct{}{})

		run := f.runOf(runID, boxName, record.At)
		if record.Scope == policyScope {
			f.decide(run, id, record)
		} else {
			f.control(run, record.Attributes, record.At)
		}
		f.changedRuns.set(runID, struct{}{})
		accepted++
	}
	f.seen.trim(maxSeen)
	return accepted
}

func (f *Fleet) Register(profile Profile) {
	if known, ok := f.profiles.get(profile.BoxName); ok && known == profile {
		return
	}
	f.profiles.set(profile.BoxName, profile)
	f.profiles.trim(maxProfiles)
	f.changedProfiles.set(profile.BoxName, struct{}{})
}

// Refuse records a refusal that the operator saw, because Box exits before it can report one.
func (f *Fleet) Refuse(name, subject, reason string) int {
	refused := 0
	for id, run := range f.runs.all {
		if profile, ok := f.profiles.get(run.BoxName); !ok || profile.Name != name || run.Phase != Running {
			continue
		}
		run.Refusal = &Refusal{Subject: subject, Reason: reason, At: f.clock()}
		f.changedRuns.set(id, struct{}{})
		refused++
	}
	return refused
}

func (f *Fleet) Publish(revision policy.Revision) {
	f.revisions = append(f.revisions, revision)
	f.newRevisions = append(f.newRevisions, revision)
}

func (f *Fleet) Snapshot() Snapshot {
	snapshot := Snapshot{
		Now:       f.clock(),
		Runs:      make([]Run, 0, f.runs.len()),
		Profiles:  make([]Profile, 0, f.profiles.len()),
		Hosts:     make([]Host, 0, f.hosts.len()),
		Decisions: append([]Decision{}, f.decisions...),
		Revisions: append([]policy.Revision{}, f.revisions...),
	}
	for _, run := range f.runs.all {
		snapshot.Runs = append(snapshot.Runs, *run)
	}
	for _, profile := range f.profiles.all {
		snapshot.Profiles = append(snapshot.Profiles, profile)
	}
	for _, host := range f.hosts.all {
		snapshot.Hosts = append(snapshot.Hosts, host)
	}
	return snapshot
}

// Status leaves out simulated boxes, because the simulator reports its own boxes again.
func (f *Fleet) Status() Status {
	status := Status{Runs: []Run{}, Profiles: []Profile{}}
	kept := map[string]bool{}
	for _, run := range f.runs.all {
		if profile, _ := f.profiles.get(run.BoxName); profile.Simulated || run.ended() {
			continue
		}
		status.Runs = append(status.Runs, *run)
		kept[run.BoxName] = true
	}
	for name, profile := range f.profiles.all {
		if kept[name] {
			status.Profiles = append(status.Profiles, profile)
		}
	}
	return status
}

func (f *Fleet) Restore(status Status) {
	for _, run := range status.Runs {
		f.runs.set(run.RunID, &run)
	}
	for _, profile := range status.Profiles {
		f.profiles.set(profile.BoxName, profile)
	}
}

// TakeDelta returns everything that changed since the last call, and false when nothing did.
func (f *Fleet) TakeDelta() (Delta, bool) {
	f.expireRuns()
	delta := Delta{
		Now:         f.clock(),
		Runs:        []Run{},
		RemovedRuns: f.removedRuns.keys(),
		Profiles:    []Profile{},
		Hosts:       []Host{},
		Decisions:   f.newDecisions,
		Revisions:   f.newRevisions,
	}
	for id := range f.changedRuns.all {
		if run, ok := f.runs.get(id); ok {
			delta.Runs = append(delta.Runs, *run)
		}
	}
	for name := range f.changedProfiles.all {
		if profile, ok := f.profiles.get(name); ok {
			delta.Profiles = append(delta.Profiles, profile)
		}
	}
	for name := range f.changedHosts.all {
		if host, ok := f.hosts.get(name); ok {
			delta.Hosts = append(delta.Hosts, host)
		}
	}
	f.clearChanges()
	return delta, !delta.empty()
}

func (f *Fleet) clearChanges() {
	f.changedRuns = newOrdered[struct{}]()
	f.removedRuns = newOrdered[struct{}]()
	f.changedHosts = newOrdered[struct{}]()
	f.changedProfiles = newOrdered[struct{}]()
	f.newDecisions = []Decision{}
	f.newRevisions = []policy.Revision{}
}

func (f *Fleet) runOf(id, boxName string, at int64) *Run {
	run, ok := f.runs.get(id)
	if !ok {
		run = &Run{RunID: id, BoxName: boxName, Phase: Running, StartedAt: at}
		f.runs.set(id, run)
		for _, dropped := range f.runs.trim(maxRuns) {
			f.removedRuns.set(dropped, struct{}{})
		}
	}
	run.LastSeenAt = f.clock()
	return run
}

func (f *Fleet) decide(run *Run, id string, record otlp.Record) {
	a := record.Attributes
	decision := Decision{
		ID:          id,
		RunID:       run.RunID,
		BoxName:     run.BoxName,
		At:          record.At,
		Action:      text(a[actionKey]),
		Category:    text(a[categoryKey]),
		Resource:    text(a[resourceKey]),
		Verdict:     Deny,
		Cause:       text(a[causeKey]),
		Enforced:    a[enforcedKey] != false,
		Rule:        text(a[ruleKey]),
		Reason:      text(a[reasonKey]),
		Description: text(a[descriptionKey]),
		WouldDeny:   texts(a[wouldDenyKey]),
		Host:        strings.ToLower(text(a[hostKey])),
		Port:        number(a[portKey]),
		Method:      text(a[methodKey]),
		File:        text(a[fileKey]),
		Command:     text(a[commandKey]),
		CommandArgs: texts(a[commandArgsKey]),
	}
	if a[verdictKey] == string(Permit) {
		decision.Verdict = Permit
		run.Permits++
	} else {
		run.Denies++
	}

	f.decisions = appendRecent(f.decisions, decision)
	f.newDecisions = appendRecent(f.newDecisions, decision)
	// One HTTP call is two decisions, so a permitted connection waits for its request.
	if decision.Host != "" && (decision.Method != "" || decision.Verdict == Deny) {
		f.visit(decision.Host, decision.Verdict)
	}
}

func (f *Fleet) visit(name string, verdict Verdict) {
	host, _ := f.hosts.get(name)
	host.Host = name
	if verdict == Permit {
		host.Permits++
	} else {
		host.Denies++
	}
	host.LastSeenAt = f.clock()
	f.hosts.delete(name)
	f.hosts.set(name, host)
	f.hosts.trim(maxHosts)
	f.changedHosts.set(name, struct{}{})
}

func (f *Fleet) control(run *Run, a otlp.Attributes, at int64) {
	subject := text(a[subjectKey])
	switch text(a[operationKey]) {
	case boxStarted:
		run.StartedAt = at
		run.Phase = Starting
	case workloadStarted:
		run.Phase = Running
	case boxStopped:
		run.Phase = Failed
		if text(a[outcomeKey]) == "ok" {
			run.Phase = Stopped
		}
	case policyInstalled:
		if run.Policy != nil && run.Policy.At > at {
			return
		}
		enforcement := Enforce
		if text(a[enforcementKey]) == string(LogOnly) {
			enforcement = LogOnly
		}
		run.Policy = &LoadedPolicy{
			Subject:     subject,
			Digest:      text(a[digestKey]),
			Enforcement: enforcement,
			At:          at,
		}
		run.Refusal = nil
	case policyRefused:
		run.Refusal = &Refusal{Subject: subject, Reason: text(a[controlReasonKey]), At: f.clock()}
	}
}

func (f *Fleet) expireRuns() {
	now := f.clock()
	newest := map[string]int64{}
	for _, run := range f.runs.all {
		newest[run.BoxName] = max(newest[run.BoxName], run.StartedAt)
	}
	for id, run := range f.runs.all {
		quiet := now - run.LastSeenAt
		// A hub that is down when a box stops never hears of it, so a later run is the evidence.
		replaced := run.StartedAt < newest[run.BoxName]
		if run.ended() && quiet > endedRunTTL || replaced && quiet > silentAfter || quiet > silentRunTTL {
			f.runs.delete(id)
			f.removedRuns.set(id, struct{}{})
		}
	}
}

func appendRecent(decisions []Decision, decision Decision) []Decision {
	decisions = append(decisions, decision)
	return decisions[max(0, len(decisions)-maxDecisions):]
}

func text(value any) string {
	s, _ := value.(string)
	return s
}

func number(value any) int64 {
	switch n := value.(type) {
	case int64:
		return n
	case float64:
		return int64(n)
	}
	return 0
}

func texts(value any) []string {
	items, _ := value.([]any)
	found := make([]string, 0, len(items))
	for _, item := range items {
		if s, ok := item.(string); ok {
			found = append(found, s)
		}
	}
	return found
}

func BoxNameOf(record otlp.Record) string { return text(record.Resource[boxNameKey]) }
