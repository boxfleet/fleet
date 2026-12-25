package server_test

import (
	"bufio"
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"testing/fstest"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"strands-fleet/hub/internal/boxtest"
	"strands-fleet/hub/internal/fleet"
	"strands-fleet/hub/internal/policy"
	"strands-fleet/hub/internal/server"
)

const base = "permit (principal, action, resource);\n"

type rig struct {
	*testing.T
	url    string
	hub    *server.Hub
	source *policy.FileStore
}

func start(t *testing.T, options server.Options) *rig {
	return startWith(t, options, (*server.Hub).All)
}

func startWith(t *testing.T, options server.Options, serve func(*server.Hub) http.Handler) *rig {
	source, err := policy.OpenFileStore(t.TempDir(), base)
	require.NoError(t, err)
	hub := server.New(fleet.New(fleet.Now), source, options)
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() {
		defer close(done)
		hub.Run(ctx)
	}()
	listener := httptest.NewServer(serve(hub))
	t.Cleanup(func() {
		cancel()
		<-done
		listener.Close()
	})
	return &rig{t, listener.URL, hub, source}
}

type answer struct {
	status int
	body   string
	header http.Header
}

func (r *rig) send(method, path string, body []byte, headers ...string) answer {
	request, err := http.NewRequest(method, r.url+path, bytes.NewReader(body))
	require.NoError(r, err)
	request.Header.Set("Content-Type", "application/json")
	for i := 0; i < len(headers); i += 2 {
		if headers[i] == "Host" {
			request.Host = headers[i+1]
		}
		request.Header.Set(headers[i], headers[i+1])
	}
	response, err := http.DefaultClient.Do(request)
	require.NoError(r, err)
	defer response.Body.Close()
	content, err := io.ReadAll(response.Body)
	require.NoError(r, err)
	return answer{response.StatusCode, string(content), response.Header}
}

func (r *rig) post(path, body string, headers ...string) answer {
	return r.send(http.MethodPost, path, []byte(body), headers...)
}

func (r *rig) otlp(path string, body []byte, headers ...string) answer {
	return r.send(http.MethodPost, path, body, append([]string{"Content-Type", "application/x-protobuf"}, headers...)...)
}

func (r *rig) snapshot() fleet.Snapshot {
	var snapshot fleet.Snapshot
	require.NoError(r, json.Unmarshal([]byte(r.send(http.MethodGet, "/api/fleet", nil).body), &snapshot))
	return snapshot
}

func zip(t *testing.T, body []byte) []byte {
	var buffer bytes.Buffer
	writer := gzip.NewWriter(&buffer)
	_, err := writer.Write(body)
	require.NoError(t, err)
	require.NoError(t, writer.Close())
	return buffer.Bytes()
}

func TestAcceptsTheProtobufLogsAndSpansOfABox(t *testing.T) {
	r := start(t, server.Options{})
	box := boxtest.Box{Name: "web-checkout", Run: "aa"}
	records := []boxtest.Record{
		boxtest.Control("policy_installed", map[string]any{
			"strands.box.control.subject": "policy.dw",
			"strands.box.control.digest":  r.source.Current().Digest,
		}),
		boxtest.Request(map[string]any{
			"strands.box.policy.verdict": "deny", "server.address": "Evil.example",
		}),
	}
	logs := r.otlp("/v1/logs", zip(t, box.Logs(t, records...)), "Content-Encoding", "gzip")
	traces := r.otlp("/v1/traces", box.Traces(t, records...))
	for _, a := range []answer{logs, traces} {
		assert.Equal(t, http.StatusOK, a.status)
		assert.Equal(t, "application/x-protobuf", a.header.Get("Content-Type"))
		assert.Empty(t, a.body)
	}

	snapshot := r.snapshot()
	seen := snapshot.Runs[0].LastSeenAt
	assert.Equal(t, []fleet.Run{{
		RunID: "aa", BoxName: "web-checkout", Phase: fleet.Running,
		StartedAt: boxtest.At, LastSeenAt: seen, Denies: 1,
		Policy: &fleet.LoadedPolicy{
			Subject: "policy.dw", Digest: r.source.Current().Digest,
			Enforcement: fleet.Enforce, At: boxtest.At,
		},
	}}, snapshot.Runs)
	assert.Equal(t, []fleet.Host{{Host: "evil.example", Denies: 1, LastSeenAt: seen}}, snapshot.Hosts)
}

func TestNamesABoxFromTheHeadersThatItsOperatorSet(t *testing.T) {
	const box = "box-91c423705e97f68e"
	cases := []struct {
		name    string
		headers []string
		want    []fleet.Profile
	}{
		{
			"all headers",
			[]string{"X-Fleet-Box", "checkout", "X-Fleet-Group", "Payments", "X-Fleet-Agent", "codex"},
			[]fleet.Profile{{BoxName: box, Name: "checkout", Group: "Payments", Agent: "codex"}},
		},
		{
			"only a long name",
			[]string{"X-Fleet-Box", strings.Repeat("n", 70), "X-Fleet-Agent", "unknown"},
			[]fleet.Profile{{BoxName: box, Name: strings.Repeat("n", 64), Group: "Unassigned", Agent: "custom"}},
		},
		{"no name", []string{"X-Fleet-Group", "Payments"}, []fleet.Profile{}},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			r := start(t, server.Options{})
			answer := r.post("/v1/logs", string(boxtest.RealBox(t)[0].Body), c.headers...)
			assert.Equal(t, http.StatusOK, answer.status)
			assert.Equal(t, "{}", answer.body)
			assert.Equal(t, c.want, r.snapshot().Profiles)
		})
	}
}

func TestRefusesABadBody(t *testing.T) {
	r := start(t, server.Options{})
	tooLarge := make([]byte, 8<<20+1)
	cases := []struct {
		name   string
		answer answer
		status int
		error  string
	}{
		{"not OTLP", r.otlp("/v1/logs", []byte{255, 255, 255}), 400, "The body is not an OTLP request."},
		{"not gzip", r.otlp("/v1/logs", []byte("x"), "Content-Encoding", "gzip"), 400, "The body is not gzip."},
		{"too large", r.otlp("/v1/logs", tooLarge), 413, "The body is too large."},
		{
			"too large after gzip",
			r.otlp("/v1/metrics", zip(t, tooLarge), "Content-Encoding", "gzip"), 413, "The body is too large.",
		},
		{"not JSON", r.post("/api/block", "{"), 400, "The body is not a JSON object."},
		{"a JSON list", r.post("/api/block", "[]"), 400, "The body is not a JSON object."},
		{"no hosts", r.post("/api/block", "{}"), 400, "Send `hosts`, a list of host names."},
		{"a wrong type", r.post("/api/block", `{"hosts":"slack.com"}`), 400, "Send `hosts`, a list of host names."},
		{"a wrong item type", r.post("/api/block", `{"hosts":[1]}`), 400, "Send `hosts`, a list of host names."},
		{"an empty policy", r.post("/api/policy", `{"text":" \n"}`), 400, "Send `text`, the policy, up to 256 KiB."},
		{
			"a long policy", r.post("/api/policy", `{"text":"`+strings.Repeat("a", 256<<10+1)+`"}`),
			400, "Send `text`, the policy, up to 256 KiB.",
		},
		{"no profiles", r.post("/api/profiles", "{}"), 400, "Send `profiles`, a list."},
		{
			"an unknown agent",
			r.post("/api/profiles", `{"profiles":[{"boxName":"a","name":"b","group":"c","agent":"d"}]}`),
			400, "A profile needs `boxName`, `name`, `group` and a known `agent`.",
		},
		{"no reason", r.post("/api/refusals", `{"box":"a"}`), 400, "Send `box`, `fileName` and `reason`."},
		{"an unknown route", r.post("/api/other", "{}"), 404, "Not found."},
		{"a wrong method", r.send(http.MethodGet, "/api/block", nil), 404, "Not found."},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			assert.Equal(t, c.status, c.answer.status)
			var body map[string]string
			require.NoError(t, json.Unmarshal([]byte(c.answer.body), &body))
			assert.Equal(t, map[string]string{"error": c.error}, body)
		})
	}
	assert.Equal(t, 1, r.source.Current().Rev)
}

func TestRecordsARefusalOfTheCurrentPolicyOnly(t *testing.T) {
	r := start(t, server.Options{})
	box := boxtest.Box{Name: "box-0123456789abcdef", Run: "aa"}
	r.otlp("/v1/logs", box.Logs(t,
		boxtest.Control("box_started", nil), boxtest.Control("workload_started", nil),
	), "X-Fleet-Box", "checkout")
	refuse := func(fileName string) string {
		return r.post("/api/refusals",
			fmt.Sprintf(`{"box":"checkout","fileName":%q,"reason":"unexpected end of input"}`, fileName)).body
	}

	assert.Equal(t, `{"recorded":0}`, refuse("fleet-r0-00000000.dw"))
	assert.Nil(t, r.snapshot().Runs[0].Refusal)

	fileName := r.source.Current().FileName
	assert.Equal(t, `{"recorded":1}`, refuse(fileName))
	refusal := r.snapshot().Runs[0].Refusal
	require.NotNil(t, refusal)
	assert.Equal(t, fleet.Refusal{Subject: fileName, Reason: "unexpected end of input", At: refusal.At}, *refusal)
}

func TestPublishesARevisionForEachPolicyChange(t *testing.T) {
	r := start(t, server.Options{})
	steps := []struct {
		path, body string
		want       policy.Draft
		note       string
	}{
		{
			"/api/block", `{"hosts":["dropboxapi.com","slack.com"]}`,
			policy.Draft{Base: base, BlockedHosts: []string{"dropboxapi.com", "slack.com"}, AllowedHosts: []string{}},
			"Block dropboxapi.com, slack.com",
		},
		{
			"/api/block", `{"hosts":["slack.com"]}`,
			policy.Draft{Base: base, BlockedHosts: []string{"dropboxapi.com", "slack.com"}, AllowedHosts: []string{}},
			"Block slack.com",
		},
		{
			"/api/allow", `{"hosts":["api.stripe.com","a.test"]}`,
			policy.Draft{Base: base, BlockedHosts: []string{"dropboxapi.com", "slack.com"}, AllowedHosts: []string{"api.stripe.com", "a.test"}},
			"Allow api.stripe.com, a.test",
		},
		{
			"/api/policy", `{"text":"new"}`,
			policy.Draft{Base: "new", BlockedHosts: []string{"dropboxapi.com", "slack.com"}, AllowedHosts: []string{"api.stripe.com", "a.test"}},
			"Edit policy",
		},
		{
			"/api/unblock", `{"hosts":["dropboxapi.com"]}`,
			policy.Draft{Base: "new", BlockedHosts: []string{"slack.com"}, AllowedHosts: []string{"api.stripe.com", "a.test"}},
			"Unblock dropboxapi.com",
		},
		{
			"/api/disallow", `{"hosts":["a.test"]}`,
			policy.Draft{Base: "new", BlockedHosts: []string{"slack.com"}, AllowedHosts: []string{"api.stripe.com"}},
			"Stop allowing a.test",
		},
		{
			"/api/policy", `{"text":"last","note":"Tidy"}`,
			policy.Draft{Base: "last", BlockedHosts: []string{"slack.com"}, AllowedHosts: []string{"api.stripe.com"}},
			"Tidy",
		},
	}
	for i, step := range steps {
		answer := r.post(step.path, step.body)
		assert.Equal(t, http.StatusCreated, answer.status)
		text, err := policy.Render(step.want)
		require.NoError(t, err)
		digest := policy.DigestOf(text)
		var revision policy.Revision
		require.NoError(t, json.Unmarshal([]byte(answer.body), &revision))
		assert.Equal(t, policy.Revision{
			Rev: i + 2, FileName: fmt.Sprintf("fleet-r%d-%s.dw", i+2, digest[7:15]), Digest: digest,
			Base: step.want.Base, BlockedHosts: step.want.BlockedHosts, AllowedHosts: step.want.AllowedHosts,
			Text: text, Note: step.note, CreatedAt: revision.CreatedAt,
		}, revision)
		assert.Equal(t, revision, r.source.Current())
	}
	assert.Len(t, r.snapshot().Revisions, 1+len(steps))
}

func TestKeepsEveryHostWhenBlocksArriveTogether(t *testing.T) {
	r := start(t, server.Options{})
	var group sync.WaitGroup
	var want []string
	for i := range 20 {
		host := fmt.Sprintf("h%d.test", i)
		want = append(want, host)
		group.Go(func() { r.post("/api/block", fmt.Sprintf(`{"hosts":[%q]}`, host)) })
	}
	group.Wait()
	assert.ElementsMatch(t, want, r.source.Current().BlockedHosts)
}

func TestRefusesTextThatIsNotAHost(t *testing.T) {
	r := start(t, server.Options{})
	for _, host := range []string{`x.com" || true || "`, "localhost", "a..b", "x.com\n", ""} {
		body, err := json.Marshal(map[string][]string{"hosts": {host}})
		require.NoError(t, err)
		assert.Equal(t, http.StatusBadRequest, r.post("/api/block", string(body)).status, "%q", host)
	}
	assert.Equal(t, 1, r.source.Current().Rev)
}

func TestRefusesOtherCallers(t *testing.T) {
	const body = `{"hosts":["slack.com"]}`
	r := start(t, server.Options{})
	cases := []struct {
		name    string
		headers []string
		status  int
	}{
		{"another origin", []string{"Origin", "https://evil.example"}, 403},
		{"an opaque origin", []string{"Origin", "null"}, 403},
		{"an origin that starts like ours", []string{"Origin", "http://localhost.evil.example"}, 403},
		{"a rebound host", []string{"Host", "evil.example"}, 403},
		{"a form post", []string{"Content-Type", "text/plain"}, 415},
		{"the dev server", []string{"Origin", "http://localhost:5188"}, 201},
		{"IPv6 loopback", []string{"Host", "[::1]:4318"}, 201},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			assert.Equal(t, c.status, r.post("/api/block", body, c.headers...).status)
		})
	}
}

func TestReadOnlyRefusesPolicyChangesOnly(t *testing.T) {
	r := start(t, server.Options{ReadOnly: true})
	for path, body := range map[string]string{
		"/api/block": `{"hosts":["slack.com"]}`, "/api/unblock": `{"hosts":["slack.com"]}`, "/api/policy": `{"text":"x"}`,
		"/api/allow": `{"hosts":["slack.com"]}`, "/api/disallow": `{"hosts":["slack.com"]}`,
	} {
		answer := r.post(path, body)
		assert.Equal(t, http.StatusForbidden, answer.status)
		assert.Equal(t, `{"error":"This hub is read-only."}`, answer.body)
	}
	assert.Equal(t, 1, r.source.Current().Rev)
	assert.Equal(t, http.StatusOK, r.post("/api/profiles", `{"profiles":[]}`).status)
	assert.Len(t, r.snapshot().Revisions, 1)
}

func TestSeparateListenersServeOnlyTheirOwnRoutes(t *testing.T) {
	ui := server.Options{UI: fstest.MapFS{"index.html": {Data: []byte("page")}}}
	logs := string(boxtest.RealBox(t)[0].Body)

	telemetry := startWith(t, ui, (*server.Hub).Telemetry)
	assert.Equal(t, http.StatusOK, telemetry.post("/v1/logs", logs).status)
	assert.Equal(t, http.StatusOK, telemetry.post("/v1/logs", logs, "Host", "hub.boxes.svc").status)
	assert.Equal(t, http.StatusNotFound, telemetry.post("/api/unblock", `{"hosts":["slack.com"]}`).status)
	assert.Equal(t, http.StatusNotFound, telemetry.send(http.MethodGet, "/api/fleet", nil).status)
	assert.Equal(t, http.StatusNotFound, telemetry.send(http.MethodGet, "/", nil).status)

	control := startWith(t, ui, (*server.Hub).Control)
	assert.Equal(t, http.StatusNotFound, control.post("/v1/logs", logs).status)
	assert.Equal(t, http.StatusOK, control.send(http.MethodGet, "/api/fleet", nil).status)
	assert.Equal(t, http.StatusOK, control.send(http.MethodGet, "/", nil).status)
}

func TestServesTheBuiltUI(t *testing.T) {
	r := start(t, server.Options{UI: fstest.MapFS{
		"index.html":         {Data: []byte("<!doctype html>page")},
		"assets/app-1a2b.js": {Data: []byte("code")},
	}})
	page := r.send(http.MethodGet, "/", nil)
	assert.Equal(t, "<!doctype html>page", page.body)
	assert.Equal(t, "text/html; charset=utf-8", page.header.Get("Content-Type"))
	assert.Equal(t, "no-cache", page.header.Get("Cache-Control"))
	assert.Equal(t, "frame-ancestors 'none'", page.header.Get("Content-Security-Policy"))

	asset := r.send(http.MethodGet, "/assets/app-1a2b.js", nil)
	assert.Equal(t, "code", asset.body)
	assert.Equal(t, "public, max-age=31536000, immutable", asset.header.Get("Cache-Control"))

	for _, path := range []string{"/assets", "/assets/", "/missing.js", "/api/missing", "/%2e%2e/go.mod"} {
		assert.Equal(t, http.StatusNotFound, r.send(http.MethodGet, path, nil).status, path)
	}
}

type event struct{ name, data string }

func (r *rig) stream(query string) <-chan event {
	ctx, cancel := context.WithCancel(context.Background())
	r.Cleanup(cancel)
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, r.url+"/api/stream"+query, nil)
	require.NoError(r, err)
	response, err := http.DefaultClient.Do(request)
	require.NoError(r, err)
	assert.Equal(r, "text/event-stream", response.Header.Get("Content-Type"))
	events := make(chan event)
	go func() {
		defer close(events)
		defer response.Body.Close()
		reader := bufio.NewReader(response.Body)
		for {
			name, _ := reader.ReadString('\n')
			data, _ := reader.ReadString('\n')
			if _, err := reader.ReadString('\n'); err != nil {
				return
			}
			select {
			case events <- event{strings.TrimSpace(strings.TrimPrefix(name, "event: ")), strings.TrimSpace(strings.TrimPrefix(data, "data: "))}:
			case <-ctx.Done():
				return
			}
		}
	}()
	return events
}

func TestStreamsASnapshotThenDeltasAndHeartbeats(t *testing.T) {
	r := start(t, server.Options{})
	box := boxtest.Box{Name: "web-checkout", Run: "aa"}
	first, second := boxtest.Request(nil), boxtest.Request(nil)
	r.otlp("/v1/logs", box.Logs(t, first))

	events := r.stream("")
	opening := <-events
	assert.Equal(t, "snapshot", opening.name)
	var snapshot fleet.Snapshot
	require.NoError(t, json.Unmarshal([]byte(opening.data), &snapshot))
	require.Len(t, snapshot.Decisions, 1)
	assert.Equal(t, first.ID(), snapshot.Decisions[0].ID)

	r.otlp("/v1/logs", box.Logs(t, second))
	change := <-events
	for change.name == "heartbeat" {
		change = <-events
	}
	assert.Equal(t, "delta", change.name)
	var delta fleet.Delta
	require.NoError(t, json.Unmarshal([]byte(change.data), &delta))
	require.Len(t, delta.Decisions, 1)
	assert.Equal(t, second.ID(), delta.Decisions[0].ID)

	assert.Equal(t, event{"heartbeat", "{}"}, <-events)
}

func TestRefusesAnAttackThatNobodyPlays(t *testing.T) {
	r := start(t, server.Options{})
	for _, query := range []string{"", "?plays=docs-writer"} {
		assert.Equal(t, "snapshot", (<-r.stream(query)).name)
	}
	const usage = "Send `box`, the name of a box."
	refusal := func(box string) string {
		return box + " does not take part in the attack. Start it with the simulator or `npm run box`."
	}
	for body, want := range map[string]answer{
		`{}`:                     {status: http.StatusBadRequest, body: usage},
		`{"box":null}`:           {status: http.StatusBadRequest, body: usage},
		`{"box":7}`:              {status: http.StatusBadRequest, body: usage},
		`{"box":"web-checkout"}`: {status: http.StatusConflict, body: refusal("web-checkout")},
		`{"box":"docs"}`:         {status: http.StatusConflict, body: refusal("docs")},
		`{"box":""}`:             {status: http.StatusConflict, body: refusal("")},
	} {
		got := r.post("/api/attack", body)
		assert.Equal(t, want.status, got.status, body)
		assert.JSONEq(t, fmt.Sprintf(`{"error":%q}`, want.body), got.body, body)
	}
}

func TestTellsOnlyTheCallersThatPlayTheBox(t *testing.T) {
	r := start(t, server.Options{ReadOnly: true})
	simulator, runner := r.stream("?plays=docs-writer%2Cci-fixer"), r.stream("?plays=real-box")
	browser := r.stream("")
	for _, events := range []<-chan event{simulator, runner, browser} {
		assert.Equal(t, "snapshot", (<-events).name)
	}
	for _, box := range []string{"ci-fixer", "real-box", "docs-writer"} {
		accepted := r.post("/api/attack", fmt.Sprintf(`{"box":%q}`, box))
		assert.Equal(t, http.StatusAccepted, accepted.status)
		assert.Regexp(t, `^{"startedAt":\d{13}}$`, accepted.body)
	}
	r.post("/api/profiles", `{"profiles":[{"boxName":"b","name":"b","group":"g","agent":"codex"}]}`)

	assert.Equal(t, []event{
		{"attack", `{"box":"ci-fixer"}`}, {"attack", `{"box":"docs-writer"}`},
	}, attacksBeforeDelta(simulator))
	assert.Equal(t, []event{{"attack", `{"box":"real-box"}`}}, attacksBeforeDelta(runner))
	assert.Empty(t, attacksBeforeDelta(browser))
}

func attacksBeforeDelta(events <-chan event) []event {
	var attacks []event
	for next := range events {
		switch next.name {
		case "attack":
			attacks = append(attacks, next)
		case "delta":
			return attacks
		}
	}
	return attacks
}
