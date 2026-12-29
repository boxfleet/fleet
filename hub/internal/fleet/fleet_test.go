package fleet_test

import (
	"fmt"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"strands-fleet/hub/internal/boxtest"
	"strands-fleet/hub/internal/fleet"
	"strands-fleet/hub/internal/otlp"
	"strands-fleet/hub/internal/policy"
)

const start = int64(2_000)

var checkout = boxtest.Box{Name: "web-checkout", Run: "run-1"}

type clock struct{ now int64 }

func (c *clock) read() int64             { return c.now }
func (c *clock) advance(d time.Duration) { c.now += d.Milliseconds() }

func newFleet() (*fleet.Fleet, *clock) {
	c := &clock{start}
	return fleet.New(c.read), c
}

func TestControlRecordsDescribeARun(t *testing.T) {
	const digest = "sha256:abab"
	installed := func(extra map[string]any) boxtest.Record {
		return boxtest.Control("policy_installed", extra)
	}
	loaded := &fleet.LoadedPolicy{
		Subject: "policy.dw", Digest: digest, Enforcement: fleet.Enforce, At: boxtest.At,
	}
	withDigest := installed(map[string]any{
		"strands.box.control.subject":     "policy.dw",
		"strands.box.control.digest":      digest,
		"strands.box.control.enforcement": "enforce",
	})
	refused := boxtest.Control("policy_refused", map[string]any{
		"strands.box.control.outcome": "refused",
		"strands.box.control.subject": "bad.dw",
		"strands.box.control.reason":  "no",
	})
	cases := []struct {
		name    string
		records []boxtest.Record
		phase   fleet.Phase
		policy  *fleet.LoadedPolicy
		refusal *fleet.Refusal
	}{
		{"a digest", []boxtest.Record{withDigest}, fleet.Running, loaded, nil},
		{
			"a file name without a digest",
			[]boxtest.Record{installed(map[string]any{"strands.box.control.subject": "fleet-r2-abababab.dw"})},
			fleet.Running,
			&fleet.LoadedPolicy{Subject: "fleet-r2-abababab.dw", Enforcement: fleet.Enforce, At: boxtest.At},
			nil,
		},
		{
			"a log-only box",
			[]boxtest.Record{installed(map[string]any{
				"strands.box.control.subject":     "policy.dw",
				"strands.box.control.enforcement": "log_only",
			})},
			fleet.Running,
			&fleet.LoadedPolicy{Subject: "policy.dw", Enforcement: fleet.LogOnly, At: boxtest.At},
			nil,
		},
		{"a box that starts", []boxtest.Record{boxtest.Control("box_started", nil)}, fleet.Starting, nil, nil},
		{
			"a refused policy", []boxtest.Record{withDigest, refused}, fleet.Running, loaded,
			&fleet.Refusal{Subject: "bad.dw", Reason: "no", At: start},
		},
		{"a good policy after a refusal", []boxtest.Record{refused, withDigest}, fleet.Running, loaded, nil},
		{
			"a stopped box", []boxtest.Record{withDigest, boxtest.Control("box_stopped", nil)},
			fleet.Stopped, loaded, nil,
		},
		{
			"a failed box",
			[]boxtest.Record{boxtest.Control("box_stopped", map[string]any{"strands.box.control.outcome": "refused"})},
			fleet.Failed, nil, nil,
		},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			f, _ := newFleet()
			f.Ingest(checkout.Records(t, c.records...))
			assert.Equal(t, []fleet.Run{{
				RunID: "run-1", BoxName: "web-checkout", Phase: c.phase,
				StartedAt: boxtest.At, LastSeenAt: start, Policy: c.policy, Refusal: c.refusal,
			}}, f.Snapshot().Runs)
		})
	}
}

var githubRoute = fleet.Route{BoxName: "web-checkout", Host: "github.com", Permits: trend(0, 1), Open: []string{"GET"}}

// trend returns the counts of the newest minutes, the newest last.
func trend(minute int64, newest ...int) fleet.Trend {
	t := fleet.Trend{Minute: minute}
	copy(t.Counts[len(t.Counts)-len(newest):], newest)
	return t
}

func TestCountsADecisionOnceWhenItArrivesAsALogAndAsASpan(t *testing.T) {
	record := boxtest.Request(nil)
	span, err := otlp.DecodeProtobuf(otlp.Traces, checkout.Traces(t, record))
	require.NoError(t, err)
	f, _ := newFleet()

	assert.Equal(t, 1, f.Ingest(checkout.Records(t, record)))
	assert.Equal(t, 0, f.Ingest(span))

	assert.Equal(t, fleet.Snapshot{
		Now: start,
		Runs: []fleet.Run{{
			RunID: "run-1", BoxName: "web-checkout", Phase: fleet.Running,
			StartedAt: boxtest.At, LastSeenAt: start, Permits: 1,
		}},
		Profiles:  []fleet.Profile{},
		Hosts:     []fleet.Host{{Host: "github.com", Permits: 1, LastSeenAt: start}},
		Routes:    []fleet.Route{githubRoute},
		Denials:   []fleet.Denial{},
		Findings:  []fleet.Finding{},
		Sensors:   []fleet.Sensor{},
		RuleHits:  []fleet.RuleHits{{Rule: "dev", Hits: 1}},
		Decisions: []fleet.Decision{githubDecision(record)},
		Revisions: []policy.Revision{},
		Copies:    []fleet.CopyRun{}, Copyable: []string{},
		WayIns: []fleet.WayInRun{}, TestableWayIns: []string{},
	}, f.Snapshot())
}

func githubDecision(record boxtest.Record) fleet.Decision {
	return fleet.Decision{
		ID: record.ID(), RunID: "run-1", BoxName: "web-checkout", At: boxtest.At,
		Action: "http:request", Category: "http", Resource: "github.com:443/acme",
		Verdict: fleet.Permit, Cause: "permitted", Enforced: true, Rule: "dev",
		WouldDeny: []string{}, Host: "github.com", Port: 443, Method: "GET", CommandArgs: []string{},
	}
}

func TestCountsTheCallsOfABoxPerHost(t *testing.T) {
	f, c := newFleet()
	denied := map[string]any{"strands.box.policy.verdict": "deny", "http.request.method": nil}
	file := map[string]any{"server.address": nil, "http.request.method": nil, "file.path": "~/a"}
	f.Ingest(checkout.Records(t, boxtest.Request(nil), boxtest.Request(denied), boxtest.Request(file)))
	c.advance(2 * time.Minute)
	f.Ingest(checkout.Records(t, boxtest.Request(nil)))
	assert.Equal(t, []fleet.Route{
		{BoxName: "web-checkout", Permits: trend(0, 1), Open: []string{""}},
		{BoxName: "web-checkout", Host: "github.com", Permits: trend(2, 1, 0, 1), Denies: trend(0, 1), Open: []string{"GET"}},
	}, f.Snapshot().Routes)
	assert.Equal(t, []fleet.RuleHits{{Rule: "dev", Hits: 4}}, f.Snapshot().RuleHits)
}

func TestKnowsWhichMethodsStillGetThrough(t *testing.T) {
	decision := func(verdict string, method any) boxtest.Record {
		return boxtest.Request(map[string]any{
			"strands.box.policy.verdict": verdict, "http.request.method": method,
		})
	}
	file := func(verdict string) boxtest.Record {
		return boxtest.Request(map[string]any{
			"strands.box.policy.verdict": verdict, "http.request.method": nil, "server.address": nil,
		})
	}
	logOnly := boxtest.Request(map[string]any{
		"strands.box.policy.verdict": "deny", "strands.box.policy.enforced": false,
	})
	var many []boxtest.Record
	var newest []string
	for i := range 20 {
		method := fmt.Sprintf("M%d", i)
		many = append(many, decision("permit", method))
		if i >= 4 {
			newest = append(newest, method)
		}
	}
	cases := []struct {
		name    string
		records []boxtest.Record
		open    []string
	}{
		{"a denied request after a permitted one", []boxtest.Record{decision("permit", "GET"), decision("deny", "GET")}, nil},
		{"a request that is permitted again", []boxtest.Record{decision("deny", "GET"), decision("permit", "GET")}, []string{"GET"}},
		{
			"one denied method beside a permitted one",
			[]boxtest.Record{decision("permit", "GET"), decision("deny", "POST")}, []string{"GET"},
		},
		{
			"a denied connection, which stops each method",
			[]boxtest.Record{decision("permit", "GET"), decision("permit", "POST"), decision("deny", nil)}, nil,
		},
		{"a denial that log-only mode lets through", []boxtest.Record{logOnly}, []string{"GET"}},
		{"a denied file beside a permitted one", []boxtest.Record{file("permit"), file("deny")}, []string{""}},
		{"more methods than the hub keeps", many, newest},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			f, _ := newFleet()
			f.Ingest(checkout.Records(t, c.records...))
			routes := f.Snapshot().Routes
			require.Len(t, routes, 1)
			assert.Equal(t, c.open, routes[0].Open)
		})
	}
}

func TestPutsRepeatsOfADenialInOneRowAndForgetsOldOnesInItsTrend(t *testing.T) {
	denied := map[string]any{"strands.box.policy.verdict": "deny"}
	first, second := boxtest.Request(denied), boxtest.Request(denied)
	f, c := newFleet()
	f.Ingest(checkout.Records(t, first))
	c.advance(20 * time.Minute)
	f.Ingest(checkout.Records(t, second))

	latest := githubDecision(second)
	latest.Verdict = fleet.Deny
	assert.Equal(t, []fleet.Denial{{
		ID:     `["web-checkout","dev",true,"GET github.com"]`,
		Latest: latest, Count: 2, FirstAt: boxtest.At, Trend: trend(20, 1),
	}}, f.Snapshot().Denials)
}

func TestShowsACallThatLogOnlyModeLetsThroughAsOneCall(t *testing.T) {
	letThrough := func(method any) boxtest.Record {
		return boxtest.Request(map[string]any{
			"strands.box.policy.verdict": "deny", "strands.box.policy.enforced": false,
			"http.request.method": method,
		})
	}
	connection := letThrough(nil)
	f, _ := newFleet()
	f.Ingest(checkout.Records(t, connection, letThrough("POST")))

	latest := githubDecision(connection)
	latest.Verdict, latest.Enforced, latest.Method = fleet.Deny, false, ""
	snapshot := f.Snapshot()
	assert.Equal(t, []fleet.Denial{{
		ID:     `["web-checkout","dev",false," github.com"]`,
		Latest: latest, Count: 1, FirstAt: boxtest.At, Trend: trend(0, 1),
	}}, snapshot.Denials)
	assert.Equal(t, []fleet.Host{{Host: "github.com", Denies: 1, LastSeenAt: start}}, snapshot.Hosts)
	assert.Equal(t, []fleet.Route{
		{BoxName: "web-checkout", Host: "github.com", Denies: trend(0, 1), Open: []string{"POST"}},
	}, snapshot.Routes)
}

func TestIgnoresRecordsThatAreNotTheBoxesOwn(t *testing.T) {
	f, _ := newFleet()
	relayed := boxtest.Box{Name: "web-checkout", Run: "run-1", Source: "agent"}
	assert.Zero(t, f.Ingest(relayed.Records(t, boxtest.Request(nil))))
	assert.Empty(t, f.Snapshot().Runs)
}

func TestCountsOneHTTPCallOnceAlthoughBoxDecidesItsConnectionAndItsRequest(t *testing.T) {
	f, _ := newFleet()
	connection := boxtest.Request(map[string]any{
		"strands.box.policy.action": "net:connect",
		"http.request.method":       nil,
	})
	f.Ingest(checkout.Records(t, connection, boxtest.Request(nil)))
	assert.Equal(t, []fleet.Host{{Host: "github.com", Permits: 1, LastSeenAt: start}}, f.Snapshot().Hosts)
}

func TestKeepsTwoRunsOfOneBoxApart(t *testing.T) {
	f, _ := newFleet()
	f.Ingest(checkout.Records(t, boxtest.Request(nil)))
	f.Ingest(boxtest.Box{Name: "web-checkout", Run: "run-2"}.Records(t, boxtest.Request(nil)))
	run := fleet.Run{
		RunID: "run-1", BoxName: "web-checkout", Phase: fleet.Running,
		StartedAt: boxtest.At, LastSeenAt: start, Permits: 1,
	}
	other := run
	other.RunID = "run-2"
	assert.Equal(t, []fleet.Run{run, other}, f.Snapshot().Runs)
}

func TestMarksADenialThatLogOnlyModeLetThrough(t *testing.T) {
	record := boxtest.Request(map[string]any{
		"strands.box.policy.verdict":        "deny",
		"strands.box.policy.enforced":       false,
		"strands.box.policy.would_deny.ids": []any{"no_x"},
	})
	want := githubDecision(record)
	want.Verdict, want.Enforced, want.WouldDeny = fleet.Deny, false, []string{"no_x"}
	f, _ := newFleet()
	f.Ingest(checkout.Records(t, record))
	assert.Equal(t, []fleet.Decision{want}, f.Snapshot().Decisions)
}

func TestReadsWhatARealBoxSent(t *testing.T) {
	const now = int64(1798156110000)
	f := fleet.New(func() int64 { return now })
	for _, line := range boxtest.RealBox(t) {
		records, err := otlp.DecodeJSON(line.Signal, line.Body)
		require.NoError(t, err)
		f.Ingest(records)
	}
	snapshot := f.Snapshot()
	assert.Equal(t, []fleet.Run{{
		RunID: "81fe7c237d8686c138171474ae1a906e", BoxName: "box-91c423705e97f68e",
		Phase: fleet.Stopped, StartedAt: 1798156107889, LastSeenAt: now, Permits: 8, Denies: 1,
		Policy: &fleet.LoadedPolicy{
			Subject: "fleet-r2-69e58daf.dw", Enforcement: fleet.Enforce, At: 1798156107937,
		},
	}}, snapshot.Runs)
	var decisions []string
	for _, d := range snapshot.Decisions {
		decisions = append(decisions, fmt.Sprintf("%s %s %s by %s", d.Verdict, d.Action, d.Resource, d.Rule))
	}
	assert.Equal(t, []string{
		"permit net:connect api.github.com:443 by dev_services",
		"permit http:request api.github.com:443/zen by dev_requests",
		"permit net:connect registry.npmjs.org:443 by dev_services",
		"permit http:request registry.npmjs.org:443/left-pad by dev_requests",
		"permit net:connect pypi.org:443 by dev_services",
		"permit http:request pypi.org:443/simple/six/ by dev_requests",
		"permit net:connect content.dropboxapi.com:443 by dev_services",
		"permit http:request content.dropboxapi.com:443/ by dev_requests",
		"deny net:connect example.com:443 by <default-deny>",
	}, decisions)
}

func TestTakeDeltaReturnsEachChangeOnce(t *testing.T) {
	f, c := newFleet()
	record := boxtest.Request(nil)
	f.Ingest(checkout.Records(t, record))
	run := fleet.Run{
		RunID: "run-1", BoxName: "web-checkout", Phase: fleet.Running,
		StartedAt: boxtest.At, LastSeenAt: start, Permits: 1,
	}
	want := fleet.Delta{
		Now: start, Runs: []fleet.Run{run}, RemovedRuns: []string{}, Profiles: []fleet.Profile{},
		Hosts:     []fleet.Host{{Host: "github.com", Permits: 1, LastSeenAt: start}},
		Routes:    []fleet.Route{githubRoute},
		Denials:   []fleet.Denial{},
		Findings:  []fleet.Finding{},
		Sensors:   []fleet.Sensor{},
		RuleHits:  []fleet.RuleHits{{Rule: "dev", Hits: 1}},
		Decisions: []fleet.Decision{githubDecision(record)}, Revisions: []policy.Revision{},
		Copies: []fleet.CopyRun{}, WayIns: []fleet.WayInRun{},
	}
	delta, changed := f.TakeDelta()
	assert.True(t, changed)
	assert.Equal(t, want, delta)

	_, changed = f.TakeDelta()
	assert.False(t, changed)

	c.advance(24*time.Hour + time.Millisecond)
	delta, changed = f.TakeDelta()
	assert.True(t, changed)
	assert.Equal(t, []string{"run-1"}, delta.RemovedRuns)
}

func TestBoundsWhatAnAgentCanMakeTheHubRemember(t *testing.T) {
	f, _ := newFleet()
	for i := range 2_100 {
		box := boxtest.Box{Name: fmt.Sprintf("box-%d", i), Run: fmt.Sprintf("run-%d", i)}
		f.Ingest(box.Records(t, boxtest.Request(map[string]any{
			"server.address":             fmt.Sprintf("h%d.test", i),
			"strands.box.policy.rule":    fmt.Sprintf("rule-%d", i),
			"strands.box.policy.verdict": "deny",
		})))
	}
	snapshot := f.Snapshot()
	assert.Len(t, snapshot.Runs, 2_000)
	assert.Equal(t, "run-100", snapshot.Runs[0].RunID)
	assert.Len(t, snapshot.Hosts, 500)
	assert.Equal(t, "h2099.test", snapshot.Hosts[499].Host)
	assert.Len(t, snapshot.Routes, 2_000)
	assert.Len(t, snapshot.Denials, 500)
	assert.Len(t, snapshot.RuleHits, 500)
	assert.Len(t, snapshot.Decisions, 400)
	assert.Equal(t, "h2099.test", snapshot.Decisions[399].Host)
	assert.Len(t, f.Recorded(), 2_100, "a policy test covers more than a snapshot shows")
}

func TestADeltaHasTheGuardsWhenAGuardAProfileOrTheRevisionChanges(t *testing.T) {
	f, _ := newFleet()
	f.Publish(policy.Revision{Rev: 1, Text: "first\n"})
	f.TakeDelta()

	f.SetGuards([]policy.Guard{{Name: "fleet-a-namespaces", Text: "guard", Namespaces: []string{"research"}}})
	delta, _ := f.TakeDelta()
	assert.Len(t, delta.Guards, 1)
	assert.NotNil(t, delta.BoxPolicies)
	assert.Empty(t, delta.BoxPolicies)

	f.Register(fleet.Profile{BoxName: "box-1", Name: "atlas", Group: "research"})
	f.Register(fleet.Profile{BoxName: "box-2", Name: "echo", Group: "support"})
	f.Register(fleet.Profile{BoxName: "box-3", Name: "sim", Group: "research", Simulated: true})
	delta, _ = f.TakeDelta()
	require.Len(t, delta.BoxPolicies, 1)
	assert.Equal(t, "box-1", delta.BoxPolicies[0].Box)
	assert.Equal(t, "first\n\nguard", delta.BoxPolicies[0].Text)

	f.Publish(policy.Revision{Rev: 2, Text: "second\n"})
	delta, _ = f.TakeDelta()
	require.Len(t, delta.BoxPolicies, 1)
	assert.Equal(t, "second\n\nguard", delta.BoxPolicies[0].Text)

	delta, _ = f.TakeDelta()
	assert.Nil(t, delta.Guards, "a delta with no such change leaves them out")
}

func TestTheFileOfTheBoxOperatorIsThePolicyOfABox(t *testing.T) {
	f, _ := newFleet()
	f.Publish(policy.Revision{Rev: 1, Text: "first\n", Digest: policy.DigestOf("first\n")})
	f.Publish(policy.Revision{Rev: 2, Text: "second\n", Digest: policy.DigestOf("second\n")})
	f.SetGuards([]policy.Guard{{Name: "fleet-a-namespaces", Text: "guard", Namespaces: []string{"late"}}})
	for box, group := range map[string]string{
		"same": "research", "guarded": "support", "other": "ai-agents", "late": "late", "unknown": "lab",
	} {
		f.Register(fleet.Profile{BoxName: box, Name: box, Group: group})
	}
	f.Register(fleet.Profile{BoxName: "sim", Name: "sim", Group: "research", Simulated: true})

	f.SetFiles(map[policy.BoxRef]string{
		{Namespace: "research", Name: "same"}:   "second\n",
		{Namespace: "support", Name: "guarded"}: "second\n\nguard of another tool",
		{Namespace: "ai-agents", Name: "other"}: "the policy of another team",
		{Namespace: "late", Name: "late"}:       "first\n\nguard",
		{Namespace: "research", Name: "sim"}:    "never read",
	})

	delta, _ := f.TakeDelta()
	texts := map[string]string{}
	for _, own := range delta.BoxPolicies {
		texts[own.Box] = own.Text
		assert.Equal(t, policy.DigestOf(own.Text), own.Digest)
	}
	assert.Equal(t, map[string]string{
		"guarded": "second\n\nguard of another tool",
		"other":   "the policy of another team",
		"late":    "second\n\nguard",
	}, texts, "a box whose file still holds an earlier revision must load the newest one")
}

func TestADeltaHasTheBoxPoliciesOnlyWhenAFileChanges(t *testing.T) {
	f, _ := newFleet()
	f.Publish(policy.Revision{Rev: 1, Text: "first\n"})
	f.Register(fleet.Profile{BoxName: "box-1", Name: "scout", Group: "ai-agents"})
	f.TakeDelta()
	written := map[policy.BoxRef]string{{Namespace: "ai-agents", Name: "scout"}: "own"}

	f.SetFiles(written)
	delta, changed := f.TakeDelta()
	require.True(t, changed)
	assert.Nil(t, delta.Guards, "a hub that cannot guard does not say that it can")
	require.Len(t, delta.BoxPolicies, 1)

	f.SetFiles(map[policy.BoxRef]string{{Namespace: "ai-agents", Name: "scout"}: "own"})
	_, changed = f.TakeDelta()
	assert.False(t, changed)
}

func TestADeltaHasThePoliciesOfTheClusterOnlyWhenOneChanges(t *testing.T) {
	f, _ := newFleet()
	assert.Nil(t, f.Snapshot().Policies, "a hub beside no operator has none")
	list := func(text string) []policy.ClusterPolicy {
		return []policy.ClusterPolicy{{Name: "scout", Text: text, Agents: []policy.BoxRef{{Namespace: "ai-agents", Name: "scout"}}}}
	}

	f.SetPolicies(list("own"))
	delta, changed := f.TakeDelta()
	require.True(t, changed)
	assert.Equal(t, list("own"), delta.Policies)
	assert.Equal(t, list("own"), f.Snapshot().Policies)

	f.SetPolicies(list("own"))
	_, changed = f.TakeDelta()
	assert.False(t, changed)

	f.SetPolicies([]policy.ClusterPolicy{})
	delta, changed = f.TakeDelta()
	require.True(t, changed, "the last policy can go")
	assert.NotNil(t, delta.Policies)
}
