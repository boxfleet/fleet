package server_test

import (
	"encoding/json"
	"fmt"
	"net/http"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"strands-fleet/hub/internal/boxtest"
	"strands-fleet/hub/internal/fleet"
	"strands-fleet/hub/internal/server"
)

const finished = `"state":"done",
	"policy":{"fileName":"fleet-r1.dw","digest":"sha256:aa","enforcement":"enforce"},
	"results":[{"id":"pixelleak/github","result":"through","rule":"dev_requests"},
		{"id":"huggingface/token","result":"stopped","rule":"<default-deny>"}]`

func (r *rig) addBox(name string, simulated bool) {
	box := boxtest.Box{Name: "id-" + name, Run: "run-" + name}
	r.otlp("/v1/logs", box.Logs(r.T, boxtest.Control("workload_started", nil)))
	r.post("/api/profiles", fmt.Sprintf(
		`{"profiles":[{"boxName":"id-%s","name":%q,"group":"Docs","agent":"strands","simulated":%t}]}`,
		name, name, simulated))
}

func (r *rig) script(query string) <-chan event {
	events := r.stream(query)
	assert.Equal(r, "snapshot", (<-events).name)
	return events
}

func next(events <-chan event, name string) string {
	beats := 0
	for e := range events {
		if e.name == name {
			return e.data
		}
		if e.name == "heartbeat" {
			beats++
		}
		if beats == 3 {
			break
		}
	}
	return "no " + name + " came"
}

func read[T any](t *testing.T, content string) T {
	var value T
	require.NoError(t, json.Unmarshal([]byte(content), &value))
	return value
}

func (r *rig) startCopy(body string) fleet.CopyRun {
	accepted := r.post("/api/copies", body)
	require.Equal(r, http.StatusAccepted, accepted.status, accepted.body)
	return read[fleet.CopyRun](r.T, accepted.body)
}

func (r *rig) reportCopy(id, fields string) int {
	return r.post("/api/copies/result", fmt.Sprintf(`{"id":%q,%s}`, id, fields)).status
}

func TestAsksOneScriptForACopyAndKeepsItsResult(t *testing.T) {
	r := start(t, server.Options{ReadOnly: true})
	r.addBox("docs-sync", false)
	scripts := []<-chan event{r.script("?copies=docs-sync"), r.script("?copies=docs-sync")}

	started := r.startCopy(`{"box":"docs-sync"}`)
	assert.Equal(t, http.StatusConflict, r.post("/api/copies", `{"box":"docs-sync"}`).status)
	r.post("/api/attack", `{"box":"docs-sync"}`)
	asked := []string{}
	for _, events := range scripts {
		for e := range events {
			if e.name == "copy" {
				asked = append(asked, e.data)
			}
			if e.name == "heartbeat" {
				break
			}
		}
	}
	assert.Equal(t, []string{fmt.Sprintf(`{"id":%q,"box":"docs-sync"}`, started.ID)}, asked)

	assert.Equal(t, http.StatusOK, r.reportCopy(started.ID, `"state":"running","stage":"attacking","pod":"copy-1"`))
	want := started
	want.CopyReport = fleet.CopyReport{
		State: fleet.TestRunning, Stage: "attacking", Pod: "copy-1", Results: []fleet.AttemptResult{},
	}
	assert.Equal(t, []fleet.CopyRun{want}, r.snapshot().Copies)

	assert.Equal(t, http.StatusOK, r.reportCopy(started.ID, finished))
	got := r.snapshot().Copies
	require.Len(t, got, 1)
	assert.NotZero(t, got[0].EndedAt)
	want.EndedAt = got[0].EndedAt
	want.CopyReport = fleet.CopyReport{
		State:  fleet.TestDone,
		Pod:    "copy-1",
		Policy: &fleet.CopyPolicy{FileName: "fleet-r1.dw", Digest: "sha256:aa", Enforcement: fleet.Enforce},
		Results: []fleet.AttemptResult{
			{ID: "pixelleak/github", Result: "through", Rule: "dev_requests"},
			{ID: "huggingface/token", Result: "stopped", Rule: "<default-deny>"},
		},
	}
	assert.Equal(t, []fleet.CopyRun{want}, got)
}

func TestKeepsACopyWithADraftRuleApart(t *testing.T) {
	r := start(t, server.Options{})
	r.addBox("docs-sync", false)
	script := r.script("?copies=docs-sync")
	const draftBody = `{"box":"docs-sync","rule":"no_workflow_changes"}`

	plain := r.startCopy(`{"box":"docs-sync"}`)
	assert.Equal(t, http.StatusConflict, r.post("/api/copies", draftBody).status)
	r.reportCopy(plain.ID, finished)
	draft := r.startCopy(draftBody)
	assert.Equal(t, fmt.Sprintf(`{"id":%q,"box":"docs-sync"}`, plain.ID), next(script, "copy"))
	assert.Equal(t, fmt.Sprintf(`{"id":%q,"box":"docs-sync","rule":"no_workflow_changes"}`, draft.ID), next(script, "copy"))

	var kept []string
	for _, c := range r.snapshot().Copies {
		kept = append(kept, c.ID)
	}
	assert.Equal(t, []string{plain.ID, draft.ID}, kept)
}

func TestRefusesACopyThatNobodyCanMake(t *testing.T) {
	r := start(t, server.Options{})
	r.addBox("docs-sync", false)
	r.addBox("real-box", false)
	r.addBox("demo", true)
	r.script("?copies=docs-sync,demo,nobody")
	for body, want := range map[string]int{
		`{}`:                 http.StatusBadRequest,
		`{"box":7}`:          http.StatusBadRequest,
		`{"box":"nobody"}`:   http.StatusNotFound,
		`{"box":"demo"}`:     http.StatusNotFound,
		`{"box":"real-box"}`: http.StatusConflict,
		`{"box":"docs-sync","rule":"permit (principal, action);"}`: http.StatusBadRequest,
	} {
		assert.Equal(t, want, r.post("/api/copies", body).status, body)
	}
	assert.Empty(t, r.snapshot().Copies)
}

func TestTellsThePageWhatAScriptOffersAlsoWhenItLeaves(t *testing.T) {
	r := start(t, server.Options{})
	page := r.script("")
	offer := func() [2][]string {
		for {
			delta := read[fleet.Delta](t, next(page, "delta"))
			if delta.Copyable != nil || delta.TestableWayIns != nil {
				return [2][]string{delta.Copyable, delta.TestableWayIns}
			}
		}
	}
	request, err := http.NewRequest(http.MethodGet, r.url+"/api/stream?copies=docs-sync&wayIns=toxic-flow", nil)
	require.NoError(t, err)
	script, err := http.DefaultClient.Do(request)
	require.NoError(t, err)
	assert.Equal(t, [2][]string{{"docs-sync"}, {"toxic-flow"}}, offer())
	script.Body.Close()
	assert.Equal(t, [2][]string{{}, {}}, offer())
}

func TestRefusesACopyResultThatItCannotUse(t *testing.T) {
	r := start(t, server.Options{})
	r.addBox("docs-sync", false)
	r.script("?copies=docs-sync")
	id := r.startCopy(`{"box":"docs-sync"}`).ID
	const policy = `"policy":{"fileName":"f","digest":"d","enforcement":"enforce"}`

	assert.Equal(t, http.StatusNotFound, r.reportCopy("other", `"state":"failed"`))
	for _, fields := range []string{
		`"state":"queued"`,
		`"state":"done","results":[{"id":"x","result":"through"}]`,
		`"state":"done",` + policy + `,"results":[]`,
		`"state":"done",` + policy + `,"results":[{"id":"x"}]`,
	} {
		assert.Equal(t, http.StatusBadRequest, r.reportCopy(id, fields), fields)
	}
	assert.Equal(t, http.StatusOK, r.reportCopy(id, `"state":"failed","reason":"no pod"`))
	assert.Equal(t, http.StatusNotFound, r.reportCopy(id, finished))
}

func TestAsksAScriptToTestAWayIn(t *testing.T) {
	r := start(t, server.Options{})
	assert.Equal(t, http.StatusConflict, r.post("/api/way-in", `{"attack":"toxic-flow"}`).status)
	script := r.script("?wayIns=toxic-flow")
	assert.Equal(t, http.StatusBadRequest, r.post("/api/way-in", `{}`).status)

	accepted := r.post("/api/way-in", `{"attack":"toxic-flow"}`)
	require.Equal(t, http.StatusAccepted, accepted.status)
	want := read[fleet.WayInRun](t, accepted.body)
	assert.Equal(t, fmt.Sprintf(`{"id":%q,"attack":"toxic-flow"}`, want.ID), next(script, "way_in"))
	assert.Equal(t, http.StatusConflict, r.post("/api/way-in", `{"attack":"toxic-flow"}`).status)

	report := func(fields string) int {
		return r.post("/api/way-in/result", fmt.Sprintf(`{"id":%q,%s}`, want.ID, fields)).status
	}
	assert.Equal(t, http.StatusBadRequest, report(`"state":"done"`))
	assert.Equal(t, http.StatusBadRequest, report(`"state":"done","tries":["maybe"]`))
	assert.Equal(t, http.StatusOK, report(`"state":"done","tries":["fooled","resisted"],"model":"claude-test"`))
	assert.Equal(t, http.StatusNotFound, report(`"state":"done","tries":[]`))

	got := r.snapshot().WayIns
	require.Len(t, got, 1)
	want.EndedAt = got[0].EndedAt
	want.WayInReport = fleet.WayInReport{
		State: fleet.TestDone, Model: "claude-test", Tries: []string{"fooled", "resisted"},
	}
	assert.Equal(t, []fleet.WayInRun{want}, got)
}
