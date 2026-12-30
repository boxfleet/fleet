// Package fleet keeps the live state of the boxes that report to the hub.
package fleet

import (
	"cmp"
	"maps"
	"reflect"
	"slices"
	"strings"
	"time"

	"strands-fleet/hub/internal/files"
	"strands-fleet/hub/internal/otlp"
	"strands-fleet/hub/internal/policy"
)

const (
	maxRuns        = 2_000
	maxProfiles    = 2 * maxRuns
	maxHosts       = 500
	maxRoutes      = 2_000
	maxOpenMethods = 16
	maxDenials     = 500
	maxRules       = 500
	maxDecisions   = 400
	maxRecorded    = 20_000
	maxSeen        = 20_000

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
	requestIDKey = "strands.box.request.id"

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
	routes    *ordered[Route]
	denials   *ordered[Denial]
	ruleHits  *ordered[RuleHits]
	seen      *set
	decisions []Decision
	recorded  []Decision
	revisions []policy.Revision
	findings  *ordered[Finding]
	sensors   *ordered[Sensor]
	evidence  *evidence

	Copies         *Copies
	WayIns         *WayIns
	copyable       []string
	testableWayIns []string
	guards         []policy.Guard
	policyFiles    map[policy.BoxRef]string
	policies       []policy.ClusterPolicy
	policiesNew    bool
	guardsChanged  bool

	changedRuns     *set
	removedRuns     *set
	changedHosts    *set
	changedRoutes   *set
	changedDenials  *set
	changedRules    *set
	changedProfiles *set
	changedFindings *set
	changedSensors  *set
	newDecisions    []Decision
	newRevisions    []policy.Revision
	newCopyable     []string
	newTestable     []string
}

func Now() int64 { return time.Now().UnixMilli() }

// New takes a clock that returns Unix milliseconds.
func New(clock func() int64) *Fleet {
	f := &Fleet{
		clock:    clock,
		runs:     newOrdered[*Run](),
		profiles: newOrdered[Profile](),
		hosts:    newOrdered[Host](),
		routes:   newOrdered[Route](),
		denials:  newOrdered[Denial](),
		ruleHits: newOrdered[RuleHits](),
		seen:     newOrdered[struct{}](),
		findings: newOrdered[Finding](),
		sensors:  newOrdered[Sensor](),
		evidence: newEvidence(clock()),
		Copies:   newCopies(clock),
		WayIns:   newWayIns(clock),

		copyable:       []string{},
		testableWayIns: []string{},
	}
	f.clearChanges()
	return f
}

// Ingest returns how many records were new. Box sends each one as a log record and again as a span.
func (f *Fleet) Ingest(records []otlp.Record) int {
	accepted := 0
	for _, record := range records {
		if fromSensor(record) {
			f.observe(record)
			accepted++
			continue
		}
		if !fromBox(record) {
			continue
		}
		runID, boxName := text(record.Resource[runIDKey]), text(record.Resource[boxNameKey])
		id := idOf(record)
		if _, ok := f.seen.get(id); ok {
			continue
		}
		f.seen.set(id, struct{}{})

		run := f.runOf(runID, boxName, record.At)
		if record.Scope == policyScope {
			f.decide(run, record)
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
	f.guardsChanged = f.hasBoxPolicies()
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

// HasRealBox tells whether a box with this name runs outside the simulator.
func (f *Fleet) HasRealBox(name string) bool {
	for _, run := range f.runs.all {
		profile, ok := f.profiles.get(run.BoxName)
		if ok && profile.Name == name && !profile.Simulated && run.Phase == Running {
			return true
		}
	}
	return false
}

// Offer sets the boxes that a connected script can copy, and the attacks whose way in it can test.
func (f *Fleet) Offer(copyable, wayIns []string) {
	if next := distinct(copyable); !slices.Equal(f.copyable, next) {
		f.copyable, f.newCopyable = next, next
	}
	if next := distinct(wayIns); !slices.Equal(f.testableWayIns, next) {
		f.testableWayIns, f.newTestable = next, next
	}
}

// distinct never returns nil, because a delta leaves out a nil list.
func distinct(names []string) []string {
	sorted := append([]string{}, names...)
	slices.Sort(sorted)
	return slices.Compact(sorted)
}

func (f *Fleet) Publish(revision policy.Revision) {
	f.revisions = append(f.revisions, revision)
	f.newRevisions = append(f.newRevisions, revision)
	f.guardsChanged = f.hasBoxPolicies()
}

// SetGuards takes every guard. A list that is not nil says that this hub can guard.
func (f *Fleet) SetGuards(guards []policy.Guard) {
	f.guards, f.guardsChanged = guards, true
}

// SetFiles takes the policy file that the Box Operator wrote for each box. A map that is not nil
// says that this hub reads them.
func (f *Fleet) SetFiles(written map[policy.BoxRef]string) {
	if f.policyFiles != nil && maps.Equal(f.policyFiles, written) {
		return
	}
	f.policyFiles, f.guardsChanged = written, true
}

// SetPolicies takes every policy of the cluster. A list that is not nil says that this hub reads
// them.
func (f *Fleet) SetPolicies(policies []policy.ClusterPolicy) {
	if f.policies != nil && reflect.DeepEqual(f.policies, policies) {
		return
	}
	f.policies, f.policiesNew = policies, true
}

// FilesByBox has the policy file of each box that the Box Operator runs, by the name of the box. It
// is nil in a hub that reads no files.
func (f *Fleet) FilesByBox() map[string]string {
	if f.policyFiles == nil {
		return nil
	}
	files := map[string]string{}
	for _, profile := range f.profiles.values() {
		if file, ok := f.policyFiles[boxOf(profile)]; ok && !profile.Simulated {
			files[profile.BoxName] = file
		}
	}
	return files
}

func (f *Fleet) Policies() []policy.ClusterPolicy { return slices.Clone(f.policies) }

// RealBoxes names each box as the Box Operator does: its namespace, which is its group here, and
// its name.
func (f *Fleet) RealBoxes() []policy.BoxRef {
	boxes := []policy.BoxRef{}
	for _, profile := range f.profiles.values() {
		if !profile.Simulated {
			boxes = append(boxes, boxOf(profile))
		}
	}
	return boxes
}

func boxOf(profile Profile) policy.BoxRef {
	return policy.BoxRef{Namespace: profile.Group, Name: profile.Name}
}

func (f *Fleet) hasBoxPolicies() bool { return f.guards != nil || f.policyFiles != nil }

// boxPolicies never returns nil, because a delta leaves out a nil list.
func (f *Fleet) boxPolicies() []BoxPolicy {
	policies := []BoxPolicy{}
	if len(f.revisions) == 0 {
		return policies
	}
	newest := f.revisions[len(f.revisions)-1]
	for _, profile := range f.profiles.values() {
		if profile.Simulated {
			continue
		}
		if wanted, ok := f.wanted(newest, boxOf(profile)); ok {
			policies = append(policies, BoxPolicy{Box: profile.BoxName, Revision: wanted})
		}
	}
	return policies
}

// wanted is the policy that a box must load, and false when that is the newest revision as it is.
// The file of the Box Operator decides, because the operator also gives a box the policies and
// guards that this hub did not write.
func (f *Fleet) wanted(newest policy.Revision, box policy.BoxRef) (policy.Revision, bool) {
	file, ok := f.policyFiles[box]
	if !ok || f.holdsEarlierRevision(file, newest) {
		return policy.ForBox(newest, f.guards, box)
	}
	digest := policy.DigestOf(file)
	if digest == newest.Digest {
		return policy.Revision{}, false
	}
	wanted := newest
	wanted.Text, wanted.Base, wanted.Digest = file, file, digest
	wanted.BlockedHosts, wanted.AllowedHosts = []string{}, []string{}
	return wanted, true
}

// holdsEarlierRevision is true while the operator has not written the newest revision to a box
// that has the fleet policy. Such a box must not look as if it had the policy that it must load.
func (f *Fleet) holdsEarlierRevision(file string, newest policy.Revision) bool {
	if strings.HasPrefix(file, newest.Text) {
		return false
	}
	return slices.ContainsFunc(f.revisions, func(earlier policy.Revision) bool {
		return strings.HasPrefix(file, earlier.Text)
	})
}

func (f *Fleet) Snapshot() Snapshot {
	snapshot := Snapshot{
		Now:       f.clock(),
		Runs:      make([]Run, 0, f.runs.len()),
		Profiles:  f.profiles.values(),
		Hosts:     f.hosts.values(),
		Routes:    f.routes.values(),
		Denials:   f.denials.values(),
		Findings:  f.findings.values(),
		Sensors:   f.sensors.values(),
		RuleHits:  f.ruleHits.values(),
		Decisions: append([]Decision{}, f.decisions...),
		Revisions: append([]policy.Revision{}, f.revisions...),

		Copies:         f.Copies.all(),
		Copyable:       f.copyable,
		WayIns:         f.WayIns.all(),
		TestableWayIns: f.testableWayIns,
		Guards:         f.guards,
		Policies:       f.policies,
	}
	if f.hasBoxPolicies() {
		snapshot.BoxPolicies = f.boxPolicies()
	}
	for _, run := range f.runs.all {
		snapshot.Runs = append(snapshot.Runs, *run)
	}
	return snapshot
}

// Status leaves out simulated boxes, because the simulator reports its own boxes again.
func (f *Fleet) Status() Status {
	status := Status{Runs: []Run{}, Profiles: []Profile{}, Copies: f.Copies.all(), WayIns: f.WayIns.all()}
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
		run.Network = nil // The hub learns it again from new traffic.
		f.runs.set(run.RunID, &run)
	}
	for _, profile := range status.Profiles {
		f.profiles.set(profile.BoxName, profile)
	}
	f.Copies.restore(status.Copies)
	f.WayIns.restore(status.WayIns)
}

// TakeDelta returns everything that changed since the last call, and false when nothing did.
func (f *Fleet) TakeDelta() (Delta, bool) {
	f.expireRuns()
	f.weigh()
	delta := Delta{
		Now:         f.clock(),
		Runs:        []Run{},
		RemovedRuns: f.removedRuns.keys(),
		Profiles:    f.profiles.pick(f.changedProfiles),
		Hosts:       f.hosts.pick(f.changedHosts),
		Routes:      f.routes.pick(f.changedRoutes),
		Denials:     f.denials.pick(f.changedDenials),
		Findings:    f.findings.pick(f.changedFindings),
		Sensors:     f.sensors.pick(f.changedSensors),
		RuleHits:    f.ruleHits.pick(f.changedRules),
		Decisions:   f.newDecisions,
		Revisions:   f.newRevisions,

		Copies:         f.Copies.takeChanges(),
		Copyable:       f.newCopyable,
		WayIns:         f.WayIns.takeChanges(),
		TestableWayIns: f.newTestable,
	}
	if f.policiesNew {
		delta.Policies = f.policies
	}
	if f.guardsChanged {
		delta.Guards, delta.BoxPolicies = f.guards, f.boxPolicies()
	}
	for id := range f.changedRuns.all {
		if run, ok := f.runs.get(id); ok {
			delta.Runs = append(delta.Runs, *run)
		}
	}
	f.clearChanges()
	return delta, !delta.empty()
}

func (f *Fleet) clearChanges() {
	f.changedRuns = newOrdered[struct{}]()
	f.removedRuns = newOrdered[struct{}]()
	f.changedHosts = newOrdered[struct{}]()
	f.changedRoutes = newOrdered[struct{}]()
	f.changedDenials = newOrdered[struct{}]()
	f.changedRules = newOrdered[struct{}]()
	f.changedProfiles = newOrdered[struct{}]()
	f.changedFindings = newOrdered[struct{}]()
	f.changedSensors = newOrdered[struct{}]()
	f.newDecisions = []Decision{}
	f.newRevisions = []policy.Revision{}
	f.newCopyable, f.newTestable = nil, nil
	f.guardsChanged, f.policiesNew = false, false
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

func (f *Fleet) decide(run *Run, record otlp.Record) {
	decision := decisionOf(record)
	if decision.Verdict == Permit {
		run.Permits++
	} else {
		run.Denies++
	}

	f.decisions = appendRecent(f.decisions, decision, maxDecisions)
	f.newDecisions = appendRecent(f.newDecisions, decision, maxDecisions)
	f.recorded = appendRecent(f.recorded, decision, maxRecorded)
	// One HTTP call is two decisions, so a connection that goes ahead waits for its request.
	if decision.Host == "" || decision.Method != "" || !goesAhead(decision) {
		if decision.Host != "" {
			f.visit(decision.Host, decision.Verdict)
		}
		f.travel(decision)
	}
	f.hit(decision.Rule)
	if decision.Verdict == Deny {
		f.deny(decision)
	}
	f.follow(run, decision, record)
}

// Recorded returns the decisions that a draft policy can rest on. They go further back than those of
// a snapshot.
func (f *Fleet) Recorded() []Decision { return slices.Clone(f.recorded) }

// ReadDecision returns the policy decision in a record, and false when the record is not one that Box
// itself made.
func ReadDecision(record otlp.Record) (Decision, bool) {
	if !fromBox(record) || record.Scope != policyScope {
		return Decision{}, false
	}
	return decisionOf(record), true
}

func decisionOf(record otlp.Record) Decision {
	a := record.Attributes
	decision := Decision{
		ID:          idOf(record),
		RunID:       text(record.Resource[runIDKey]),
		BoxName:     text(record.Resource[boxNameKey]),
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
	}
	return decision
}

func (f *Fleet) travel(decision Decision) {
	now := f.clock()
	key := decision.BoxName + " " + decision.Host
	route, ok := f.routes.get(key)
	if !ok {
		route = Route{
			BoxName: decision.BoxName, Host: decision.Host, Permits: newTrend(now), Denies: newTrend(now),
		}
	}
	if decision.Verdict == Permit {
		route.Permits = route.Permits.add(now)
	} else {
		route.Denies = route.Denies.add(now)
	}
	route.Open = openAfter(route.Open, decision)
	f.routes.renew(key, route, maxRoutes)
	f.changedRoutes.set(key, struct{}{})
}

func openAfter(open []string, decision Decision) []string {
	var others []string
	for _, method := range open {
		if method != decision.Method {
			others = append(others, method)
		}
	}
	switch {
	case goesAhead(decision):
		others = append(others, decision.Method)
		return others[max(0, len(others)-maxOpenMethods):]
	case decision.Host == "":
		// One denied file or command says nothing about the others.
		return open
	case decision.Method == "":
		// Without its connection, no method gets through.
		return nil
	}
	return others
}

func (f *Fleet) deny(decision Decision) {
	now := f.clock()
	if decision.Method != "" && !decision.Enforced {
		// Log-only mode denies the connection and then its request. The first row covers both.
		connection := decision
		connection.Method = ""
		if _, ok := f.denials.get(denialID(connection)); ok {
			return
		}
	}
	id := denialID(decision)
	denial, ok := f.denials.get(id)
	if !ok {
		denial = Denial{ID: id, FirstAt: decision.At, Trend: newTrend(now)}
	}
	denial.Latest = decision
	denial.Count++
	denial.Trend = denial.Trend.add(now)
	f.denials.renew(id, denial, maxDenials)
	f.changedDenials.set(id, struct{}{})
}

// denialID leaves out the parts that differ each time, such as a port or a path in a URL.
func denialID(d Decision) string {
	target := d.Method + " " + d.Host
	if d.Host == "" {
		target = d.Action + " " + cmp.Or(d.File, d.Command, d.Resource)
	}
	id, _ := files.EncodeJSON([]any{d.BoxName, d.Rule, d.Enforced, target}, "")
	return string(id)
}

func (f *Fleet) hit(rule string) {
	known, _ := f.ruleHits.get(rule)
	f.ruleHits.renew(rule, RuleHits{Rule: rule, Hits: known.Hits + 1}, maxRules)
	f.changedRules.set(rule, struct{}{})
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
	f.hosts.renew(name, host, maxHosts)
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

func appendRecent(decisions []Decision, decision Decision, most int) []Decision {
	decisions = append(decisions, decision)
	return decisions[max(0, len(decisions)-most):]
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

func idOf(record otlp.Record) string { return record.TraceID + ":" + record.SpanID }

// fromBox accepts only the box's own records. A relayed agent payload carries source "agent".
func fromBox(record otlp.Record) bool {
	return text(record.Resource[boxSourceKey]) == "box" &&
		text(record.Resource[runIDKey]) != "" && BoxNameOf(record) != "" &&
		(record.Scope == policyScope || record.Scope == controlScope)
}

func BoxNameOf(record otlp.Record) string { return text(record.Resource[boxNameKey]) }
