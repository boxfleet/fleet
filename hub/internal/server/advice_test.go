package server_test

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"strands-fleet/hub/internal/boxtest"
	"strands-fleet/hub/internal/discovery"
	"strands-fleet/hub/internal/policy"
	"strands-fleet/hub/internal/server"
)

const observedLimits = `
@id("observed_connections")
@description("This agent did not use this destination while it was observed.")
forbid (principal, action == Box::Action::"net:connect", resource)
unless {
  (context.input.host == "github.com" && context.input.port == 443)
};

@id("observed_requests")
@description("This agent did not make this kind of request while it was observed.")
forbid (principal, action == Box::Action::"http:request", resource)
unless {
  (context.input.host == "github.com" && context.input.port == 443 && context.input.method == "GET")
};
`

// simulator writes a program that keeps its input, prints output and ends with code.
func simulator(t *testing.T, output, problem string, code string) (program, input string) {
	directory := t.TempDir()
	program, input = filepath.Join(directory, "simulate"), filepath.Join(directory, "input.json")
	script := "#!/bin/sh\n[ \"$*\" = --stdin ] || exit 9\ncat > '" + input + "'\n" +
		"cat <<'END'\n" + output + "\nEND\ncat >&2 <<'END'\n" + problem + "\nEND\nexit " + code + "\n"
	require.NoError(t, os.WriteFile(program, []byte(script), 0o700))
	return program, input
}

func (r *rig) record(records ...boxtest.Record) {
	box := boxtest.Box{Name: "web-checkout", Run: "run-1"}
	require.Equal(r, http.StatusOK, r.otlp("/v1/logs", box.Logs(r.T, records...)).status)
}

func encoded(t *testing.T, value any) string {
	text, err := json.Marshal(value)
	require.NoError(t, err)
	return string(text)
}

func TestDraftsFromWhatTheBoxesRecorded(t *testing.T) {
	r := start(t, server.Options{ReadOnly: true})
	r.record(boxtest.Request(nil))

	draft := r.post("/api/change/draft", `{"leaveOut":[]}`)
	require.Equal(t, http.StatusOK, draft.status, draft.body)
	var found struct {
		Report  discovery.Report
		Rev     int
		Base    string
		Problem string
	}
	require.NoError(t, json.Unmarshal([]byte(draft.body), &found))
	assert.Equal(t, 1, found.Report.Decisions)
	assert.Equal(t, base+observedLimits, found.Base)
	assert.Equal(t, 1, r.source.Current().Rev, "a draft is not published")

	nothing := r.post("/api/change/draft", `{"leaveOut":["github.com"]}`)
	assert.Contains(t, nothing.body, "a draft would block everything")
	unknown := r.post("/api/change/draft", `{"leaveOut":["githib.com"]}`)
	assert.Equal(t, http.StatusBadRequest, unknown.status)
}

func TestReplaysWholeCallsWithTheNewPolicy(t *testing.T) {
	program, input := simulator(t, `{"boxVersion":"0.4.1","cases":[
		{"caseId":"recorded-0001","input":{"host":"github.com","port":443},"observed":{"verdict":"permit"},
			"change":"newly_denied","candidate":{"rules":["observed_connections"]}},
		{"caseId":"recorded-0002","input":{"host":"github.com","port":443,"method":"GET","path":"/a"},
			"observed":{"verdict":"permit"},"change":"unknown","unknownBecause":"the candidate reads the body"},
		{"caseId":"recorded-0003","input":{"host":"npmjs.org","port":443,"method":"PUT","path":"/a"},
			"observed":{"verdict":"deny"},"change":"still_denied"}]}`, "", "0")
	r := start(t, server.Options{Simulator: program})
	r.record(
		boxtest.Request(map[string]any{"strands.box.policy.action": "net:connect", "http.request.method": nil,
			"strands.box.policy.resource": "github.com:443"}),
		boxtest.Request(map[string]any{"strands.box.request.id": "2", "strands.box.policy.resource": "github.com:443/a"}),
		boxtest.Request(map[string]any{"strands.box.request.id": "3", "strands.box.policy.resource": "npmjs.org:443/a",
			"server.address": "npmjs.org", "http.request.method": "PUT", "strands.box.policy.verdict": "deny"}),
	)
	require.Equal(t, http.StatusCreated, r.post("/api/block", `{"hosts":["slack.com"]}`).status)

	replay := r.post("/api/change/replay", encoded(t, map[string]string{"text": "// draft\n"}))

	require.Equal(t, http.StatusOK, replay.status, replay.body)
	var got struct {
		Calls [][3]int64 `json:"calls"`
	}
	require.NoError(t, json.Unmarshal([]byte(replay.body), &got))
	require.Len(t, got.Calls, 2, "a connection and its request are one call")
	assert.JSONEq(t, fmt.Sprintf(`{"boxVersion":"0.4.1","rev":2,"boxes":["web-checkout"],"kinds":[
		{"host":"github.com","port":443,"method":"GET","path":"/a","before":"permit","after":"deny",
			"rule":"observed_connections"},
		{"host":"npmjs.org","port":443,"method":"PUT","path":"/a","before":"deny","after":"deny"}],
		"calls":[[%d,0,0],[%d,0,1]]}`, got.Calls[0][0], got.Calls[1][0]), replay.body)
	content, err := os.ReadFile(input)
	require.NoError(t, err)
	var job struct{ Baseline, Candidate string }
	require.NoError(t, json.Unmarshal(content, &job))
	assert.Equal(t, r.source.Current().Text, job.Baseline)
	assert.Contains(t, job.Candidate, "// draft")
	assert.Contains(t, job.Candidate, "fleet_block_slack_com", "a block from the map stays in the tested policy")
}

func TestExplainsWhyAPolicyIsNotTested(t *testing.T) {
	refusing, _ := simulator(t, "", "box-policy-simulate: Box refuses this policy\ndraft:1:3: unexpected token", "2")
	broken, _ := simulator(t, "", "secret detail", "125")
	const text = `{"text":"permit (principal, action, resource);"}`
	for name, test := range map[string]struct {
		simulator string
		recorded  bool
		body      string
		status    int
		message   string
	}{
		"no simulator":     {"", true, text, http.StatusNotImplemented, "This hub has no simulator. Start it with HUB_SIMULATOR."},
		"no policy":        {refusing, true, `{"text":" "}`, http.StatusBadRequest, "Send `text`, the base policy, up to 256 KiB."},
		"nothing recorded": {refusing, false, text, http.StatusConflict, "No box has recorded a connection or a request yet."},
		"refused by Box": {refusing, true, text, http.StatusUnprocessableEntity,
			"Box refuses this policy\ndraft:1:3: unexpected token"},
		"broken simulator": {broken, true, text, http.StatusInternalServerError, "The hub failed."},
	} {
		t.Run(name, func(t *testing.T) {
			r := start(t, server.Options{Simulator: test.simulator})
			if test.recorded {
				r.record(boxtest.Request(nil))
			}
			got := r.post("/api/change/replay", test.body)
			assert.Equal(t, test.status, got.status)
			assert.JSONEq(t, encoded(t, map[string]string{"error": test.message}), got.body)
		})
	}
}

func TestAdviceBesideAHubAnswersLocalCallersOnly(t *testing.T) {
	evidence := func() (discovery.Evidence, error) { return discovery.Evidence{}, nil }
	listener := httptest.NewServer(server.Advice(evidence, ""))
	t.Cleanup(listener.Close)
	r := &rig{T: t, url: listener.URL}

	assert.Equal(t, http.StatusOK, r.post("/api/change/draft", `{}`).status)
	assert.Equal(t, http.StatusForbidden, r.post("/api/change/draft", `{}`, "Origin", "https://evil.example").status)
	assert.Equal(t, http.StatusNotFound, r.post("/api/policy", `{"text":"x"}`).status)
}

// everySimulation keeps the job of each run, one JSON object on a line, and changes no call.
func everySimulation(t *testing.T) (program string, jobs func() []struct{ Baseline, Candidate string }) {
	directory := t.TempDir()
	program, input := filepath.Join(directory, "simulate"), filepath.Join(directory, "input.jsonl")
	script := "#!/bin/sh\ncat >> '" + input + "'\necho >> '" + input + "'\ncat <<'END'\n" +
		`{"boxVersion":"0.4.1","cases":[{"caseId":"recorded-0001","input":{"host":"github.com","port":443,` +
		`"method":"GET","path":"/acme"},"observed":{"verdict":"permit"},"change":"still_permitted"}]}` + "\nEND\n"
	require.NoError(t, os.WriteFile(program, []byte(script), 0o700))
	return program, func() []struct{ Baseline, Candidate string } {
		content, err := os.ReadFile(input)
		require.NoError(t, err)
		var found []struct{ Baseline, Candidate string }
		for _, line := range strings.Split(strings.TrimSpace(string(content)), "\n") {
			var job struct{ Baseline, Candidate string }
			require.NoError(t, json.Unmarshal([]byte(line), &job))
			found = append(found, job)
		}
		return found
	}
}

func TestTestsAPolicyOnTheFileOfEachAgentThatHasIt(t *testing.T) {
	program, jobs := everySimulation(t)
	files := map[policy.BoxRef]string{}
	var policies []policy.ClusterPolicy
	r := start(t, server.Options{
		Simulator: program,
		PolicyFile: func(_ context.Context, box policy.BoxRef) (string, bool, error) {
			file, ok := files[box]
			return file, ok, nil
		},
		Policies: func(context.Context) ([]policy.ClusterPolicy, error) { return policies, nil },
	})
	fleetText := r.source.Current().Text
	agents := []policy.BoxRef{
		{Namespace: "research", Name: "atlas"}, {Namespace: "support", Name: "echo"},
		{Namespace: "ai-agents", Name: "scout"}, {Namespace: "lab", Name: "twice"},
	}
	files[agents[0]] = fleetText
	files[agents[1]] = fleetText + "\nguard of another tool"
	files[agents[2]] = "the policy of scout"
	files[agents[3]] = "another policy\nscout with a rule that the operator renamed"
	policies = []policy.ClusterPolicy{
		{Name: "fleet", Text: fleetText, Fleet: true, Agents: agents[:2]},
		{Name: "scout", Text: "the policy of scout", Agents: agents[2:]},
		{Name: "a-guard", Text: "guard of another tool", Guard: true, Agents: agents[1:2]},
	}
	profiles := []map[string]string{}
	for i, agent := range agents {
		name := fmt.Sprintf("box-%d", i+1)
		profiles = append(profiles, map[string]string{"boxName": name, "name": agent.Name, "group": agent.Namespace, "agent": "codex"})
		box := boxtest.Box{Name: name, Run: "run-" + name}
		require.Equal(t, http.StatusOK, r.otlp("/v1/logs", box.Logs(t, boxtest.Request(nil))).status)
	}
	require.Equal(t, http.StatusOK, r.post("/api/profiles", encoded(t, map[string]any{"profiles": profiles})).status)
	require.NoError(t, r.hub.ReadFiles(context.Background()))
	require.NoError(t, r.hub.ReadPolicies(context.Background()))
	type tested struct {
		Boxes    []string
		Untested []string
		Calls    [][3]int64
	}
	replay := func(body map[string]string) (found tested) {
		answer := r.post("/api/change/replay", encoded(t, body))
		require.Equal(t, http.StatusOK, answer.status, answer.body)
		require.NoError(t, json.Unmarshal([]byte(answer.body), &found))
		return found
	}

	fleet := replay(map[string]string{"text": "// draft\n"})

	assert.ElementsMatch(t, []string{"box-1", "box-2"}, fleet.Boxes, "only the agents that have the fleet policy")
	assert.Len(t, fleet.Calls, 2)
	assert.Empty(t, fleet.Untested)
	run := jobs()
	require.Len(t, run, 2, "one run for each policy file")
	assert.Equal(t, fleetText, run[0].Baseline)
	assert.Equal(t, "// draft\n", run[0].Candidate)
	assert.Equal(t, fleetText+"\nguard of another tool", run[1].Baseline)
	assert.Equal(t, "// draft\n\nguard of another tool", run[1].Candidate, "the guard stays in the tested file")

	scout := replay(map[string]string{"text": "a draft of scout", "policy": "scout"})

	assert.Equal(t, []string{"box-3"}, scout.Boxes)
	assert.Equal(t, []string{"twice"}, scout.Untested, "the hub cannot find the policy in the file of this agent")
	run = jobs()
	require.Len(t, run, 3)
	assert.Equal(t, "the policy of scout", run[2].Baseline)
	assert.Equal(t, "a draft of scout", run[2].Candidate, "the hosts of the map belong to the fleet policy only")

	for _, name := range []string{"a-guard", "gone"} {
		answer := r.post("/api/change/replay", encoded(t, map[string]string{"text": "x", "policy": name}))
		assert.Equal(t, http.StatusBadRequest, answer.status, name)
	}

	draft := r.post("/api/change/draft", `{"leaveOut":[],"policy":"scout"}`)
	require.Equal(t, http.StatusOK, draft.status, draft.body)
	var made struct {
		Report discovery.Report
		Base   string
	}
	require.NoError(t, json.Unmarshal([]byte(draft.body), &made))
	assert.Equal(t, 1, made.Report.Decisions, "the draft comes from the calls of the agents of the policy")
	assert.True(t, strings.HasPrefix(made.Base, "the policy of scout"), made.Base)
}
