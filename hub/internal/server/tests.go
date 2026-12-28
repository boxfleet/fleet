package server

import (
	"net/http"
	"slices"

	"strands-fleet/hub/internal/fleet"
)

const (
	maxResults = 500
	wayInTries = 10
)

// gapRules has the IDs of GAP_RULES in src/shared/attacks.ts. The script that runs the copy has their text.
var gapRules = []string{
	"github_writes_stay_in_acme",
	"only_our_hugging_face",
	"no_claude_file_uploads",
	"no_outside_slack_guests",
	"no_workflow_changes",
	"no_build_changes_by_api",
	"no_agent_setting_changes",
	"only_model_calls_to_openai",
	"no_github_deletes",
}

var copyStages = []string{"looking_up", "job_created", "setting_up", "sites_running", "attacking"}

type copyEvent struct {
	ID   string `json:"id"`
	Box  string `json:"box"`
	Rule string `json:"rule,omitempty"`
}

type wayInEvent struct {
	ID     string `json:"id"`
	Attack string `json:"attack"`
}

func conflict(message string) error { return &httpError{http.StatusConflict, message} }

// startCopy asks a script for the copy, because the hub itself has no access to a cluster.
func (h *Hub) startCopy(w http.ResponseWriter, r *http.Request) error {
	const usage = "Send `box`, the name of a box."
	body, err := readJSON[struct {
		Box  *string `json:"box"`
		Rule *string `json:"rule"`
	}](w, r, usage)
	if err != nil {
		return err
	}
	if body.Box == nil {
		return badRequest(usage)
	}
	rule := ""
	if body.Rule != nil {
		if rule = *body.Rule; !slices.Contains(gapRules, rule) {
			return badRequest("`rule` is not the ID of a known rule.")
		}
	}
	started, err := h.requestCopy(*body.Box, rule)
	if err != nil {
		return err
	}
	return send(w, http.StatusAccepted, started)
}

func (h *Hub) requestCopy(box, rule string) (fleet.CopyRun, error) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if !h.fleet.HasRealBox(box) {
		return fleet.CopyRun{}, &httpError{http.StatusNotFound, "No running box has the name " + box + "."}
	}
	script := h.scriptLocked(func(s *stream) []string { return s.copies }, box)
	if script == nil {
		return fleet.CopyRun{}, conflict("No script can copy " + box + ". Start `npm run copies`.")
	}
	started, ok := h.fleet.Copies.Start(box, rule)
	if !ok {
		return fleet.CopyRun{}, conflict("A copy of " + box + " already runs.")
	}
	h.sendLocked(slices.Values([]*stream{script}), "copy", copyEvent{started.ID, box, rule})
	return started, nil
}

// scriptLocked returns one stream only, because each reader of the event would do the work.
func (h *Hub) scriptLocked(offered func(*stream) []string, name string) *stream {
	for s := range h.streams {
		if slices.Contains(offered(s), name) {
			return s
		}
	}
	return nil
}

func (h *Hub) recordCopy(w http.ResponseWriter, r *http.Request) error {
	const usage = "Send `id`, `state` and `results` of a copy."
	body, err := readJSON[struct {
		ID *string `json:"id"`
		fleet.CopyReport
	}](w, r, usage)
	if err != nil {
		return err
	}
	if body.ID == nil {
		return badRequest("Send `id`, the ID of the copy.")
	}
	report, err := checkCopy(body.CopyReport)
	if err != nil {
		return err
	}
	h.mu.Lock()
	expected := h.fleet.Copies.Report(*body.ID, report)
	h.mu.Unlock()
	if !expected {
		return &httpError{http.StatusNotFound, "The hub does not wait for this copy."}
	}
	return send(w, http.StatusOK, struct{}{})
}

func checkCopy(sent fleet.CopyReport) (fleet.CopyReport, error) {
	report := fleet.CopyReport{State: sent.State, Results: []fleet.AttemptResult{}}
	switch sent.State {
	case fleet.TestRunning, fleet.TestFailed:
		if slices.Contains(copyStages, sent.Stage) {
			report.Stage = sent.Stage
		}
		report.Job = truncate(sent.Job, maxReason)
		report.Pod = truncate(sent.Pod, maxReason)
		report.Reason = truncate(sent.Reason, maxReason)
		return report, nil
	case fleet.TestDone:
	default:
		return report, badRequest("Send `state`: running, done or failed.")
	}

	policy := sent.Policy
	if policy == nil || policy.FileName == "" || policy.Digest == "" ||
		policy.Enforcement != fleet.Enforce && policy.Enforcement != fleet.LogOnly {
		return report, badRequest("A finished copy needs `policy`, with `fileName`, `digest` and `enforcement`.")
	}
	report.Policy = policy
	if len(sent.Results) == 0 || len(sent.Results) > maxResults {
		return report, badRequest("Send `results`, a list of 1 to 500 results.")
	}
	for _, result := range sent.Results {
		if result.ID == "" || !slices.Contains([]string{"through", "stopped", "broken"}, result.Result) {
			return report, badRequest("An attempt needs `id` and a known `result`.")
		}
		report.Results = append(report.Results, fleet.AttemptResult{
			ID:     truncate(result.ID, maxReason),
			Result: result.Result,
			Rule:   truncate(result.Rule, maxReason),
			Reason: truncate(result.Reason, maxReason),
		})
	}
	return report, nil
}

// startWayIn asks a script to try the text of an attacker on a model, because the hub calls no model.
func (h *Hub) startWayIn(w http.ResponseWriter, r *http.Request) error {
	const usage = "Send `attack`, the ID of an attack."
	body, err := readJSON[struct {
		Attack *string `json:"attack"`
	}](w, r, usage)
	if err != nil {
		return err
	}
	if body.Attack == nil {
		return badRequest(usage)
	}
	started, err := h.requestWayIn(*body.Attack)
	if err != nil {
		return err
	}
	return send(w, http.StatusAccepted, started)
}

func (h *Hub) requestWayIn(attack string) (fleet.WayInRun, error) {
	h.mu.Lock()
	defer h.mu.Unlock()
	script := h.scriptLocked(func(s *stream) []string { return s.wayIns }, attack)
	if script == nil {
		return fleet.WayInRun{}, conflict("No script can ask a model. Start `npm run way-in`.")
	}
	started, ok := h.fleet.WayIns.Start(attack)
	if !ok {
		return fleet.WayInRun{}, conflict("Another test of a way in still runs.")
	}
	h.sendLocked(slices.Values([]*stream{script}), "way_in", wayInEvent{started.ID, attack})
	return started, nil
}

func (h *Hub) recordWayIn(w http.ResponseWriter, r *http.Request) error {
	const usage = "A way-in test needs `state` and `tries`."
	body, err := readJSON[struct {
		ID *string `json:"id"`
		fleet.WayInReport
	}](w, r, usage)
	if err != nil {
		return err
	}
	if body.ID == nil {
		return badRequest("Send `id`, the ID of the test.")
	}
	report := body.WayInReport
	known := []fleet.TestState{fleet.TestRunning, fleet.TestDone, fleet.TestFailed}
	if !slices.Contains(known, report.State) || report.Tries == nil || len(report.Tries) > wayInTries {
		return badRequest(usage)
	}
	for _, result := range report.Tries {
		if !slices.Contains([]string{"fooled", "resisted", "broken"}, result) {
			return badRequest(usage)
		}
	}
	report.Model = truncate(report.Model, maxReason)
	report.Reason = truncate(report.Reason, maxReason)
	h.mu.Lock()
	expected := h.fleet.WayIns.Report(*body.ID, report)
	h.mu.Unlock()
	if !expected {
		return &httpError{http.StatusNotFound, "The hub does not wait for this test."}
	}
	return send(w, http.StatusOK, struct{}{})
}
