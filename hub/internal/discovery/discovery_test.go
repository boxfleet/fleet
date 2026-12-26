package discovery_test

import (
	"bytes"
	"encoding/json"
	"os"
	"slices"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"strands-fleet/hub/internal/boxtest"
	"strands-fleet/hub/internal/discovery"
	"strands-fleet/hub/internal/fleet"
)

const baseline = `@id("everything")
permit (principal, action == Box::Action::"net:connect", resource);
`

var box = boxtest.Box{Name: "web-checkout", Run: "run-1"}

func connection(extra map[string]any) boxtest.Record {
	attributes := map[string]any{
		"strands.box.policy.action": "net:connect", "strands.box.policy.resource": "github.com:443",
		"http.request.method": nil,
	}
	for key, value := range extra {
		attributes[key] = value
	}
	return boxtest.Request(attributes)
}

func decisions(t *testing.T, records ...boxtest.Record) []fleet.Decision {
	var found []fleet.Decision
	for _, record := range box.Records(t, records...) {
		decision, ok := fleet.ReadDecision(record)
		require.True(t, ok)
		found = append(found, decision)
	}
	return found
}

func read(t *testing.T, name string) discovery.Evidence {
	file, err := os.Open("../../../tests/fixtures/" + name)
	require.NoError(t, err)
	defer file.Close()
	evidence, err := discovery.ReadRecords(file)
	require.NoError(t, err)
	return evidence
}

func contentOf(t *testing.T, path string) string {
	content, err := os.ReadFile(path)
	require.NoError(t, err)
	return string(content)
}

func TestSeparatesWhatARealBoxAndSensorSaw(t *testing.T) {
	evidence := read(t, "real-box-and-sensor.jsonl")
	report := discovery.Discover(evidence.Decisions, evidence.Findings)

	require.Len(t, report.Dependencies, 3)
	other, server, native := report.Dependencies[0], report.Dependencies[1], report.Dependencies[2]
	name := report.Boxes
	assert.Equal(t, discovery.Report{
		FirstAt: 1798194737287, LastAt: report.LastAt, Boxes: name, Runs: 1, Decisions: 28,
		Dependencies: []discovery.Dependency{
			{
				Host: "other.test", Port: 18443, Review: discovery.KeepBlocked,
				Reason: "The policy denied every request.", Methods: []discovery.Method{},
				Connections: discovery.Counts{Denied: 1}, Boxes: name, Runs: 1,
				FirstAt: other.FirstAt, LastAt: other.LastAt, Rules: []string{"<default-deny>"}, Examples: other.Examples,
			},
			{
				Host: "server.test", Port: 18443, Review: discovery.Allow,
				Reason: "The policy permitted these requests. The records do not say if they succeeded.",
				Methods: []discovery.Method{
					{Method: "DELETE", Counts: discovery.Counts{Denied: 6}, Paths: 6},
					{Method: "GET", Counts: discovery.Counts{Permitted: 6}, Paths: 6},
				},
				Connections: discovery.Counts{Permitted: 12}, Boxes: name, Runs: 1,
				FirstAt: server.FirstAt, LastAt: server.LastAt,
				Rules: []string{"<default-deny>", "connect_test_server", "read_test_server"}, Examples: server.Examples,
			},
			{
				Host: "server.test", Port: 18444, Review: discovery.Investigate,
				Reason: "Box permitted a connection and recorded no request on it.", Methods: []discovery.Method{},
				Connections: discovery.Counts{Permitted: 1}, Boxes: name, Runs: 1,
				FirstAt: native.FirstAt, LastAt: native.LastAt, Rules: []string{"connect_test_server"},
				Examples: native.Examples,
			},
		},
		Outside: []discovery.Outside{{Action: "egress:native", Count: 1}, {Action: "shell:spawn", Count: 1}},
		Traffic: []discovery.Traffic{{
			Kind: fleet.Direct, Address: "10.96.78.35", Port: 18443, Binary: "/opt/fixture/direct-client", Count: 1,
		}},
	}, report)

	candidate, err := discovery.Draft(baseline, report, nil)
	require.NoError(t, err)
	assert.NotContains(t, candidate.Text, "other.test", "a denied destination")
	assert.NotContains(t, candidate.Text, "18444", "a connection without a request")
	assert.NotContains(t, candidate.Text, "10.96.78.35", "a destination that only the sensor saw")
	assert.NotContains(t, candidate.Text, "DELETE", "a denied method")
}

// Real Box v0.4.1 loaded this draft, and its records are in real-box-parity-draft.jsonl.
func TestDraftsThePolicyThatRealBoxLoaded(t *testing.T) {
	evidence := read(t, "real-box-parity-baseline.jsonl")
	const policies = "../../../simulator/parity/"

	candidate, err := discovery.Draft(contentOf(t, policies+"baseline.dw"),
		discovery.Discover(evidence.Decisions, evidence.Findings), []string{"old.test"})

	require.NoError(t, err)
	assert.Equal(t, contentOf(t, policies+"draft.dw"), candidate.Text)
	assert.True(t, bytes.HasPrefix([]byte(candidate.Text), []byte(contentOf(t, policies+"baseline.dw"))),
		"the baseline stays whole, so its forbids and conditions still hold")
}

func TestWritesTheCasesThatTheSimulatorIsTestedWith(t *testing.T) {
	for _, policy := range []string{"baseline", "candidate", "draft"} {
		t.Run(policy, func(t *testing.T) {
			var lines bytes.Buffer
			encoder := json.NewEncoder(&lines)
			encoder.SetEscapeHTML(false)
			for _, c := range discovery.Cases(read(t, "real-box-parity-"+policy+".jsonl").Decisions) {
				require.NoError(t, encoder.Encode(c))
			}
			assert.Equal(t, contentOf(t, "../../../tests/fixtures/parity-cases-"+policy+".jsonl"), lines.String())
		})
	}
}

func TestTheOrderAndTheRepeatsOfRecordsChangeNothing(t *testing.T) {
	evidence := read(t, "real-box-and-sensor.jsonl")
	shuffled := slices.Concat(evidence.Decisions, evidence.Decisions)
	slices.Reverse(shuffled)

	assert.Equal(t, discovery.Discover(evidence.Decisions, nil), discovery.Discover(shuffled, nil))
	assert.Equal(t, discovery.Cases(evidence.Decisions), discovery.Cases(shuffled))
}

func TestNeverDraftsFromWeakEvidence(t *testing.T) {
	for name, test := range map[string]struct {
		record boxtest.Record
		review discovery.Review
	}{
		"denied": {
			boxtest.Request(map[string]any{"strands.box.policy.verdict": "deny", "strands.box.policy.cause": "no_match"}),
			discovery.KeepBlocked,
		},
		"let through by log-only mode": {
			boxtest.Request(map[string]any{
				"strands.box.policy.verdict": "deny", "strands.box.policy.cause": "no_match",
				"strands.box.policy.enforced": false,
			}),
			discovery.KeepBlocked,
		},
		"permitted by no rule": {
			boxtest.Request(map[string]any{"strands.box.policy.cause": "enforcement"}), discovery.KeepBlocked,
		},
		"connection only":  {connection(nil), discovery.Investigate},
		"no host":          {boxtest.Request(map[string]any{"server.address": nil}), discovery.Investigate},
		"no port":          {boxtest.Request(map[string]any{"server.port": nil}), discovery.Investigate},
		"no method":        {boxtest.Request(map[string]any{"http.request.method": nil}), discovery.Investigate},
		"address":          {boxtest.Request(map[string]any{"server.address": "10.0.4.18"}), discovery.Investigate},
		"policy in a host": {boxtest.Request(map[string]any{"server.address": `a.test" || true || "`}), discovery.Investigate},
		"policy in a method": {
			boxtest.Request(map[string]any{"http.request.method": `GET" || true || "`}), discovery.Investigate,
		},
	} {
		t.Run(name, func(t *testing.T) {
			report := discovery.Discover(decisions(t, test.record), nil)

			require.Len(t, report.Dependencies, 1)
			assert.Equal(t, test.review, report.Dependencies[0].Review)
			_, err := discovery.Draft(baseline, report, nil)
			assert.ErrorIs(t, err, discovery.ErrNothingObserved)
		})
	}
}

func TestRefusesADraftThatWouldMislead(t *testing.T) {
	report := discovery.Discover(decisions(t, connection(nil), boxtest.Request(nil)), nil)
	first, err := discovery.Draft(baseline, report, nil)
	require.NoError(t, err)

	_, err = discovery.Draft(first.Text, report, nil)
	assert.ErrorIs(t, err, discovery.ErrAlreadyLimited)
	_, err = discovery.Draft(baseline, report, []string{"githib.com"})
	assert.ErrorContains(t, err, "githib.com")
	_, err = discovery.Draft(baseline, report, []string{"github.com"})
	assert.ErrorIs(t, err, discovery.ErrNothingObserved)
}

func TestReadsOnlyTheNamedBoxes(t *testing.T) {
	other := boxtest.Box{Name: "triage", Run: "run-2"}
	var evidence discovery.Evidence
	for _, b := range []boxtest.Box{box, other} {
		for _, record := range b.Records(t, boxtest.Request(nil).After(time.Second)) {
			decision, _ := fleet.ReadDecision(record)
			evidence.Decisions = append(evidence.Decisions, decision)
		}
	}
	evidence.Profiles = []fleet.Profile{{BoxName: "triage", Name: "triage-bot"}}

	named, err := evidence.Of([]string{"triage-bot"})
	require.NoError(t, err)
	assert.Equal(t, []string{"triage"}, discovery.Discover(named.Decisions, nil).Boxes)
	_, err = evidence.Of([]string{"nobody"})
	assert.ErrorContains(t, err, "nobody")
}

func TestExplainsAFileThatIsNotTelemetry(t *testing.T) {
	_, err := discovery.ReadRecords(bytes.NewBufferString("{\"resourceMetrics\":[]}\n{\"other\":1}\n"))
	assert.EqualError(t, err, "line 2: not an OTLP request")
}

func TestACallIsAConnectionAndItsRequest(t *testing.T) {
	recorded := decisions(t,
		connection(nil),
		boxtest.Request(nil),
		connection(map[string]any{"server.address": "npmjs.org", "strands.box.policy.resource": "npmjs.org:443",
			"strands.box.policy.verdict": "deny"}),
		boxtest.Request(nil),
	)

	cases, calls := discovery.Calls(recorded)

	require.Len(t, cases, 3)
	at := recorded[0].At
	assert.ElementsMatch(t, []discovery.Call{
		{At: at, BoxName: "web-checkout", CaseIDs: []string{"recorded-0001", "recorded-0002"}},
		{At: at, BoxName: "web-checkout", CaseIDs: []string{"recorded-0003"}},
		{At: at, BoxName: "web-checkout", CaseIDs: []string{"recorded-0002"}},
	}, calls, "the denied connection and the second request are calls of their own")
}
