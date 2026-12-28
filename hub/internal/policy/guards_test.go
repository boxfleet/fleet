package policy

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

const noSlack = `@id("no_slack")
forbid (principal, action == Box::Action::"http:request", resource)
when { context.input.host == "slack.com" };`

var atlas = BoxRef{Namespace: "research", Name: "atlas"}

func openGuards(t *testing.T, directory string) (*GuardStore, *fakeCluster) {
	t.Helper()
	fake := &fakeCluster{}
	api := httptest.NewServer(fake)
	t.Cleanup(api.Close)
	cluster := &Cluster{URL: api.URL, Client: api.Client(), Token: func() (string, error) { return "hub-token", nil }}
	store, err := OpenGuards(context.Background(), directory, cluster, "fleet")
	require.NoError(t, err)
	return store, fake
}

func TestComposeWritesTheFileOfTheBoxOperator(t *testing.T) {
	one := []Part{{"fleet", `@id("a") permit (principal, action, resource);` + "\n"}}
	assert.Equal(t, one[0].Text, Compose(one), "a single policy does not change")

	two := append(one, Part{"fleet-a-boxes", `@id("a") forbid (principal, action, resource);`})
	assert.Equal(t, one[0].Text+"\n"+`@id("fleet_a_boxes__a") forbid (principal, action, resource);`, Compose(two))
}

func TestABoxMustLoadTheFleetPolicyThenItsGuardsByName(t *testing.T) {
	revision := Revision{Rev: 3, Text: "permit (principal, action, resource);\n"}
	guards := []Guard{
		{Name: "fleet-b-namespaces", Text: `@id("b") forbid (principal, action, resource);`, Namespaces: []string{"research"}},
		{Name: "fleet-a-boxes", Text: `@id("a") forbid (principal, action, resource);`, Boxes: []BoxRef{atlas}},
	}

	wanted, ok := ForBox(revision, guards, atlas)
	require.True(t, ok)
	assert.Equal(t, revision.Text+"\n"+guards[1].Text+"\n"+guards[0].Text, wanted.Text)
	assert.Equal(t, DigestOf(wanted.Text), wanted.Digest)
	assert.Equal(t, []string{DigestOf(revision.Text), DigestOf(guards[1].Text), DigestOf(guards[0].Text)}, wanted.Parts)
	assert.Equal(t, 3, wanted.Rev)

	inNamespace, ok := ForBox(revision, guards, BoxRef{Namespace: "research", Name: "nova"})
	require.True(t, ok)
	assert.Equal(t, revision.Text+"\n"+guards[0].Text, inNamespace.Text)

	_, ok = ForBox(revision, guards, BoxRef{Namespace: "support", Name: "atlas"})
	assert.False(t, ok, "a box that no guard reaches loads the fleet policy")
}

func TestARuleForSomeBoxesIsOneBoxPolicyThatNamesThem(t *testing.T) {
	store, fake := openGuards(t, t.TempDir())

	require.NoError(t, store.Set(context.Background(), "no_slack", noSlack, []BoxRef{atlas}, []string{"support"}))

	require.Len(t, fake.applied, 2)
	boxes, namespaces := fake.applied[0], fake.applied[1]
	assert.Equal(t, "/apis/box.strandsagents.com/v1alpha2/boxpolicies/fleet-no-slack-boxes", fake.requests[0].URL.Path)
	assert.Equal(t, noSlack, boxes.Spec.Policy)
	assert.Equal(t, []BoxRef{atlas}, boxes.Spec.Boxes)
	assert.Equal(t, "no_slack", boxes.Metadata.Annotations["strands-fleet/rule"])
	assert.Equal(t, "fleet-no-slack-namespaces", namespaces.Metadata.Name)
	selector := namespaces.Spec.NamespaceSelector.MatchExpressions
	require.Len(t, selector, 1)
	assert.Equal(t, "kubernetes.io/metadata.name", selector[0].Key)
	assert.Equal(t, []string{"support"}, selector[0].Values)
	assert.Nil(t, namespaces.Spec.Boxes)
	assert.Len(t, store.All(), 2)
}

func TestARuleThatNoBoxHasLeavesTheCluster(t *testing.T) {
	store, fake := openGuards(t, t.TempDir())
	require.NoError(t, store.Set(context.Background(), "no_slack", noSlack, []BoxRef{atlas}, nil))

	require.NoError(t, store.Set(context.Background(), "no_slack", noSlack, nil, nil))

	last := fake.requests[len(fake.requests)-2:]
	assert.Equal(t, http.MethodDelete, last[0].Method)
	assert.Equal(t, "/apis/box.strandsagents.com/v1alpha2/boxpolicies/fleet-no-slack-boxes", last[0].URL.Path)
	assert.Equal(t, http.MethodDelete, last[1].Method)
	assert.Empty(t, store.All())
	assert.NotNil(t, store.All())
}

func TestAHubThatStartsAgainWritesItsGuardsAgain(t *testing.T) {
	directory := t.TempDir()
	store, _ := openGuards(t, directory)
	require.NoError(t, store.Set(context.Background(), "no_slack", noSlack, []BoxRef{atlas}, nil))

	again, fake := openGuards(t, directory)

	require.Len(t, fake.applied, 1)
	assert.Equal(t, "fleet-no-slack-boxes", fake.applied[0].Metadata.Name)
	assert.Equal(t, store.All(), again.All())
}

func TestAGuardThatTheClusterRefusesIsAnErrorAndIsNotKept(t *testing.T) {
	store, fake := openGuards(t, t.TempDir())
	fake.fail(http.StatusForbidden)

	err := store.Set(context.Background(), "no_slack", noSlack, []BoxRef{atlas}, nil)

	require.ErrorContains(t, err, "403")
	assert.Empty(t, store.All())
}

func TestOnlyARuleThatForbidsCanGuard(t *testing.T) {
	assert.True(t, CanGuard(noSlack))
	assert.False(t, CanGuard("@id(\"open\")\npermit (principal, action, resource);"))
}
