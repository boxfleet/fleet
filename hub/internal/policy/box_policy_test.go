package policy

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

type appliedPolicy struct {
	Metadata struct {
		Name        string
		Annotations map[string]string
	}
	Spec struct {
		Policy            string
		Boxes             []BoxRef
		NamespaceSelector struct {
			MatchExpressions []struct {
				Key, Operator string
				Values        []string
			}
		}
	}
}

type fakeCluster struct {
	mu       sync.Mutex
	status   int
	requests []*http.Request
	applied  []appliedPolicy
}

func (f *fakeCluster) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	f.mu.Lock()
	defer f.mu.Unlock()
	body, _ := io.ReadAll(r.Body)
	var policy appliedPolicy
	_ = json.Unmarshal(body, &policy)
	f.requests = append(f.requests, r)
	f.applied = append(f.applied, policy)
	if f.status != 0 {
		http.Error(w, "boxpolicies is forbidden", f.status)
		return
	}
	_, _ = w.Write([]byte("{}"))
}

func (f *fakeCluster) fail(status int) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.status = status
}

func publishedSource(t *testing.T) (*BoxPolicySource, *fakeCluster) {
	t.Helper()
	fake := &fakeCluster{}
	api := httptest.NewServer(fake)
	t.Cleanup(api.Close)
	store, err := OpenFileStore(t.TempDir(), "permit (principal, action, resource);\n")
	require.NoError(t, err)
	cluster := &Cluster{URL: api.URL, Client: api.Client(), Token: func() (string, error) { return "hub-token", nil }}
	source, err := PublishAsBoxPolicy(context.Background(), store, cluster, "fleet")
	require.NoError(t, err)
	return source, fake
}

func TestTheFirstRevisionReachesTheClusterAtTheStart(t *testing.T) {
	source, fake := publishedSource(t)

	require.Len(t, fake.applied, 1)
	request := fake.requests[0]
	assert.Equal(t, http.MethodPatch, request.Method)
	assert.Equal(t, "/apis/box.strandsagents.com/v1alpha1/boxpolicies/fleet", request.URL.Path)
	assert.Equal(t, "strands-fleet", request.URL.Query().Get("fieldManager"))
	assert.Equal(t, "true", request.URL.Query().Get("force"))
	assert.Equal(t, "Bearer hub-token", request.Header.Get("Authorization"))
	assert.Equal(t, "application/apply-patch+yaml", request.Header.Get("Content-Type"))
	assert.Equal(t, "fleet", fake.applied[0].Metadata.Name)
	assert.Equal(t, source.Current().Text, fake.applied[0].Spec.Policy)
}

func TestABoxThatLoadsThePolicyReportsTheRevisionDigest(t *testing.T) {
	source, fake := publishedSource(t)

	revision, err := source.Update(context.Background(), "Block example.com", func(draft *Draft) {
		draft.BlockedHosts = append(draft.BlockedHosts, "example.com")
	})
	require.NoError(t, err)

	require.Len(t, fake.applied, 2)
	applied := fake.applied[1]
	assert.Equal(t, revision.Digest, DigestOf(applied.Spec.Policy))
	assert.Equal(t, "2", applied.Metadata.Annotations["strands-fleet/revision"])
	assert.Equal(t, revision.Digest, applied.Metadata.Annotations["strands-fleet/digest"])
	assert.Equal(t, "Block example.com", applied.Metadata.Annotations["strands-fleet/note"])
}

func TestAChangeThatTheClusterRefusesIsAnErrorAndTheNextChangeCarriesIt(t *testing.T) {
	source, fake := publishedSource(t)
	fake.fail(http.StatusForbidden)

	_, err := source.Update(context.Background(), "Block example.com", func(draft *Draft) {
		draft.BlockedHosts = append(draft.BlockedHosts, "example.com")
	})
	require.ErrorContains(t, err, "403")
	require.ErrorContains(t, err, "boxpolicies is forbidden")

	fake.fail(0)
	revision, err := source.Update(context.Background(), "Block example.org", func(draft *Draft) {
		draft.BlockedHosts = append(draft.BlockedHosts, "example.org")
	})
	require.NoError(t, err)
	assert.Equal(t, []string{"example.com", "example.org"}, revision.BlockedHosts)
	assert.Equal(t, revision.Text, fake.applied[len(fake.applied)-1].Spec.Policy)
}

func TestInClusterNeedsAPod(t *testing.T) {
	_, err := InCluster(func(string) string { return "" })
	assert.ErrorContains(t, err, "not in a pod")
}

func TestReadsThePolicyFileThatTheOperatorWroteForABox(t *testing.T) {
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		assert.Equal(t, "Bearer token", r.Header.Get("Authorization"))
		switch r.URL.Path {
		case "/api/v1/namespaces/research/configmaps/atlas-box":
			_, _ = w.Write([]byte(`{"data":{"box.toml":"name = 'atlas'","policy.dw":"the file"}}`))
		case "/api/v1/namespaces/research/configmaps/other-box":
			_, _ = w.Write([]byte(`{"data":{"box.toml":"name = 'other'"}}`))
		case "/api/v1/namespaces/research/configmaps/closed-box":
			http.Error(w, "forbidden", http.StatusForbidden)
		default:
			http.NotFound(w, r)
		}
	}))
	defer api.Close()
	cluster := &Cluster{URL: api.URL, Client: api.Client(), Token: func() (string, error) { return "token", nil }}
	read := func(name string) (string, bool, error) {
		return cluster.PolicyFile(context.Background(), BoxRef{Namespace: "research", Name: name})
	}

	file, ok, err := read("atlas")
	require.NoError(t, err)
	assert.True(t, ok)
	assert.Equal(t, "the file", file)

	for _, name := range []string{"gone", "other"} {
		_, ok, err = read(name)
		require.NoError(t, err)
		assert.False(t, ok, name)
	}

	_, _, err = read("closed")
	assert.ErrorContains(t, err, "read the policy file of research/closed: 403 Forbidden: forbidden")
}

func TestListsEveryPolicyOfTheClusterWithTheAgentsThatLoadedIt(t *testing.T) {
	answers := map[string]string{
		"/apis/box.strandsagents.com/v1alpha2/boxpolicies": `{"items":[
			{"metadata":{"name":"scout","managedFields":[{"manager":"kubectl"}]},"spec":{"policy":"own"}},
			{"metadata":{"name":"native-egress","managedFields":[{"manager":"native-policy"}]},
			 "spec":{"policy":"guard","namespaceSelector":{"matchLabels":{"a":"b"}}}},
			{"metadata":{"name":"fleet-rule-boxes","managedFields":[{"manager":"strands-fleet"}]},
			 "spec":{"policy":"rule","boxes":[]}},
			{"metadata":{"name":"fleet","managedFields":[{"manager":"box-operator"},{"manager":"strands-fleet"}]},
			 "spec":{"policy":"fleet text","namespaceSelector":null}}]}`,
		"/apis/box.strandsagents.com/v1alpha1/boxreports": `{"items":[
			{"spec":{"box":{"namespace":"support","name":"echo"},"policies":[{"name":"fleet"},{"name":"native-egress"}]}},
			{"spec":{"box":{"namespace":"research","name":"atlas"},"policies":[{"name":"fleet"}]}},
			{"spec":{"box":{"namespace":"ai-agents","name":"scout"},"policies":[{"name":"scout"},{"name":"gone"}]}},
			{"spec":{"box":{"namespace":"lab","name":"new"}}}]}`,
	}
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		answer, ok := answers[r.URL.Path]
		if !ok {
			http.NotFound(w, r)
			return
		}
		_, _ = w.Write([]byte(answer))
	}))
	defer api.Close()
	cluster := &Cluster{URL: api.URL, Client: api.Client(), Token: func() (string, error) { return "token", nil }}

	policies, err := cluster.Policies(context.Background())

	require.NoError(t, err)
	assert.Equal(t, []ClusterPolicy{
		{Name: "fleet", Text: "fleet text", Fleet: true, Agents: []BoxRef{{"research", "atlas"}, {"support", "echo"}}},
		{Name: "fleet-rule-boxes", Text: "rule", Guard: true, Fleet: true, Agents: []BoxRef{}},
		{Name: "native-egress", Text: "guard", Guard: true, Agents: []BoxRef{{"support", "echo"}}},
		{Name: "scout", Text: "own", Agents: []BoxRef{{"ai-agents", "scout"}}},
	}, policies)

	delete(answers, "/apis/box.strandsagents.com/v1alpha1/boxreports")
	_, err = cluster.Policies(context.Background())
	assert.ErrorContains(t, err, "the cluster does not serve box.strandsagents.com/v1alpha1/boxreports")
}
