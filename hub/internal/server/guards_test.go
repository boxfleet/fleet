package server_test

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"strands-fleet/hub/internal/fleet"
	"strands-fleet/hub/internal/policy"
	"strands-fleet/hub/internal/server"
)

const (
	noGuests     = `@id(\"no_outside_slack_guests\")\nforbid (principal, action, resource);`
	noGuestsText = "@id(\"no_outside_slack_guests\")\nforbid (principal, action, resource);"
	twoBoxes     = `{"profiles":[
		{"boxName":"box-1","name":"atlas","group":"research","agent":"codex"},
		{"boxName":"box-2","name":"echo","group":"support","agent":"codex"}]}`
)

func guards(t *testing.T) *policy.GuardStore {
	t.Helper()
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write([]byte("{}")) }))
	t.Cleanup(api.Close)
	cluster := &policy.Cluster{URL: api.URL, Client: api.Client(), Token: func() (string, error) { return "token", nil }}
	store, err := policy.OpenGuards(context.Background(), t.TempDir(), cluster, "fleet")
	require.NoError(t, err)
	return store
}

func TestGivesARuleToTheBoxesOfTheRequestOnly(t *testing.T) {
	r := start(t, server.Options{Guards: guards(t)})
	require.Equal(t, http.StatusOK, r.post("/api/profiles", twoBoxes).status)
	before := r.snapshot()
	assert.NotNil(t, before.Guards, "a hub that can guard says so")
	assert.Empty(t, before.BoxPolicies)

	answer := r.post("/api/guards",
		`{"rule":"no_outside_slack_guests","text":"`+noGuests+`","boxes":[{"namespace":"research","name":"atlas"}]}`)

	require.Equal(t, http.StatusOK, answer.status, answer.body)
	snapshot := r.snapshot()
	require.Len(t, snapshot.Guards, 1)
	assert.Equal(t, "fleet-no-outside-slack-guests-boxes", snapshot.Guards[0].Name)
	fleetPolicy := r.source.Current()
	wanted := policy.BoxFile{Revision: fleetPolicy, Parts: []string{fleetPolicy.Digest, policy.DigestOf(noGuestsText)}}
	wanted.Text += "\n" + noGuestsText
	wanted.Digest = policy.DigestOf(wanted.Text)
	assert.Equal(t, []fleet.BoxPolicy{{Box: "box-1", BoxFile: wanted}}, snapshot.BoxPolicies)
	assert.Equal(t, 1, r.source.Current().Rev, "the fleet policy does not change")

	require.Equal(t, http.StatusOK, r.post("/api/guards",
		`{"rule":"no_outside_slack_guests","text":"`+noGuests+`","namespaces":["support"]}`).status)
	snapshot = r.snapshot()
	require.Len(t, snapshot.BoxPolicies, 1)
	assert.Equal(t, "box-2", snapshot.BoxPolicies[0].Box, "the request names every box that keeps the rule")
}

func TestRefusesAGuardThatNoBoxWouldGet(t *testing.T) {
	const usage = "Send `rule`, the ID of a known rule, its `text`, and the `boxes` and `namespaces` that get it."
	r := start(t, server.Options{Guards: guards(t)})
	cases := []struct {
		name, body, want string
	}{
		{"an unknown rule", `{"rule":"mine","text":"@id(\"mine\") forbid (principal, action, resource);"}`, usage},
		{"text of another rule", `{"rule":"no_outside_slack_guests","text":"forbid (principal, action, resource);"}`, usage},
		{
			"a rule that permits", `{"rule":"no_outside_slack_guests","text":"@id(\"no_outside_slack_guests\")\npermit (principal, action, resource);"}`,
			"A rule for some boxes can only forbid.",
		},
		{
			"a name that Kubernetes refuses", `{"rule":"no_outside_slack_guests","text":"` + noGuests + `","namespaces":["Research team"]}`,
			"A box and a namespace have a Kubernetes name: small letters, digits, `-` and `.`.",
		},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			answer := r.post("/api/guards", c.body)
			assert.Equal(t, http.StatusBadRequest, answer.status)
			assert.Contains(t, answer.body, c.want)
		})
	}
	assert.Empty(t, r.snapshot().Guards)
}

func TestOnlyAHubThatWritesBoxPoliciesCanGuard(t *testing.T) {
	body := `{"rule":"no_outside_slack_guests","text":"` + noGuests + `","namespaces":["support"]}`

	plain := start(t, server.Options{})
	assert.Equal(t, http.StatusConflict, plain.post("/api/guards", body).status)
	assert.Nil(t, plain.snapshot().Guards)

	readOnly := start(t, server.Options{ReadOnly: true, Guards: guards(t)})
	assert.Equal(t, http.StatusForbidden, readOnly.post("/api/guards", body).status)
}

func TestTellsThePageWhenANewBoxComesUnderAGuard(t *testing.T) {
	r := start(t, server.Options{Guards: guards(t)})
	require.Equal(t, http.StatusOK, r.post("/api/guards",
		`{"rule":"no_outside_slack_guests","text":"`+noGuests+`","namespaces":["research"]}`).status)
	assert.Empty(t, r.snapshot().BoxPolicies)

	require.Equal(t, http.StatusOK, r.post("/api/profiles", twoBoxes).status)

	policies := r.snapshot().BoxPolicies
	require.Len(t, policies, 1)
	assert.Equal(t, "box-1", policies[0].Box)
}
