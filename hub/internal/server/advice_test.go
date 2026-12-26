package server_test

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"strands-fleet/hub/internal/boxtest"
	"strands-fleet/hub/internal/discovery"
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
