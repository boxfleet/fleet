package server_test

import (
	"context"
	"errors"
	"net/http"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"strands-fleet/hub/internal/policy"
	"strands-fleet/hub/internal/server"
)

func TestJudgesEachBoxByTheFileOfTheBoxOperator(t *testing.T) {
	written := map[policy.BoxRef]string{}
	var failure error
	r := start(t, server.Options{PolicyFile: func(_ context.Context, box policy.BoxRef) (string, bool, error) {
		file, ok := written[box]
		return file, ok, failure
	}})
	require.Equal(t, http.StatusOK, r.post("/api/profiles", `{"profiles":[
		{"boxName":"box-1","name":"atlas","group":"research","agent":"codex"},
		{"boxName":"box-2","name":"echo","group":"support","agent":"codex"},
		{"boxName":"box-3","name":"scout","group":"ai-agents","agent":"codex"},
		{"boxName":"box-4","name":"laptop","group":"","agent":"codex"}]}`).status)
	fleetText := r.source.Current().Text
	written[policy.BoxRef{Namespace: "research", Name: "atlas"}] = fleetText
	written[policy.BoxRef{Namespace: "support", Name: "echo"}] = fleetText + "\nguard of another tool"
	written[policy.BoxRef{Namespace: "ai-agents", Name: "scout"}] = "the policy of another team"

	require.NoError(t, r.hub.ReadFiles(context.Background()))

	texts := func() map[string]string {
		found := map[string]string{}
		for _, own := range r.snapshot().BoxPolicies {
			found[own.Box] = own.Text
		}
		return found
	}
	wanted := map[string]string{
		"box-2": fleetText + "\nguard of another tool",
		"box-3": "the policy of another team",
	}
	assert.Equal(t, wanted, texts())
	assert.Nil(t, r.snapshot().Guards, "reading the files does not let a hub guard")

	failure = errors.New("the cluster is away")
	require.Error(t, r.hub.ReadFiles(context.Background()))
	assert.Equal(t, wanted, texts(), "the files stay when the cluster cannot be read")
}

func TestShowsThePoliciesOfTheBoxOperator(t *testing.T) {
	policies := []policy.ClusterPolicy{{Name: "scout", Text: "own", Agents: []policy.BoxRef{}}}
	var failure error
	r := start(t, server.Options{Policies: func(context.Context) ([]policy.ClusterPolicy, error) {
		return policies, failure
	}})
	require.Equal(t, http.StatusOK, r.post("/api/profiles",
		`{"profiles":[{"boxName":"box-1","name":"scout","group":"ai-agents","agent":"codex"}]}`).status)

	require.NoError(t, r.hub.ReadFiles(context.Background()), "a hub can read the policies and no files")
	require.NoError(t, r.hub.ReadPolicies(context.Background()))
	assert.Equal(t, policies, r.snapshot().Policies)

	failure = errors.New("the cluster is away")
	require.Error(t, r.hub.ReadPolicies(context.Background()))
	assert.Equal(t, policies, r.snapshot().Policies, "the policies stay when the cluster cannot be read")
}
