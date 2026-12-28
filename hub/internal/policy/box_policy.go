package policy

import (
	"bytes"
	"cmp"
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	boxPolicyAPI   = "box.strandsagents.com/v1alpha1"
	fieldManager   = "strands-fleet"
	serviceAccount = "/var/run/secrets/kubernetes.io/serviceaccount"
	applyTimeout   = 15 * time.Second
	maxAnswer      = 16 << 20
	maxErrorText   = 2048
)

// Cluster is the Kubernetes API as the hub's own service account reaches it.
type Cluster struct {
	URL    string
	Client *http.Client
	// Token is read for each request, because Kubernetes replaces the file.
	Token func() (string, error)
}

// InCluster returns the API of the cluster that this pod runs in.
func InCluster(env func(string) string) (*Cluster, error) {
	host, port := env("KUBERNETES_SERVICE_HOST"), env("KUBERNETES_SERVICE_PORT")
	if host == "" || port == "" {
		return nil, errors.New("not in a pod: KUBERNETES_SERVICE_HOST and KUBERNETES_SERVICE_PORT are not set")
	}
	authority, err := os.ReadFile(filepath.Join(serviceAccount, "ca.crt"))
	if err != nil {
		return nil, err
	}
	roots := x509.NewCertPool()
	if !roots.AppendCertsFromPEM(authority) {
		return nil, errors.New("the service account holds no certificate authority")
	}
	return &Cluster{
		URL: "https://" + net.JoinHostPort(host, port),
		Client: &http.Client{
			Timeout:   applyTimeout,
			Transport: &http.Transport{TLSClientConfig: &tls.Config{RootCAs: roots, MinVersion: tls.VersionTLS12}},
		},
		Token: func() (string, error) {
			token, err := os.ReadFile(filepath.Join(serviceAccount, "token"))
			return strings.TrimSpace(string(token)), err
		},
	}, nil
}

// PolicyFile returns the policy file that the Box Operator wrote for a box: its policy, then its
// guards, of any owner. It is false for a box that the operator does not run.
func (c *Cluster) PolicyFile(ctx context.Context, box BoxRef) (string, bool, error) {
	var config struct {
		Data map[string]string `json:"data"`
	}
	target := fmt.Sprintf("%s/api/v1/namespaces/%s/configmaps/%s-box",
		c.URL, url.PathEscape(box.Namespace), url.PathEscape(box.Name))
	found, err := c.read(ctx, target, "read the policy file of "+box.Namespace+"/"+box.Name, &config)
	if err != nil || !found {
		return "", false, err
	}
	file, ok := config.Data["policy.dw"]
	return file, ok, nil
}

// ClusterPolicy is one BoxPolicy of the cluster, of any owner.
type ClusterPolicy struct {
	Name string `json:"name"`
	Text string `json:"text"`
	// Guard is true for a policy that reaches agents with no choice of theirs. It can only forbid.
	Guard bool `json:"guard"`
	// Fleet is true for a policy that this hub writes.
	Fleet bool `json:"fleet"`
	// Agents have the policy in the file that they loaded, as the Box Operator reports it.
	Agents []BoxRef `json:"agents"`
}

// Policies returns every BoxPolicy of the cluster by name. The Box Operator says in its BoxReports
// which agents loaded each one, so the hub does not work out again whom a policy reaches.
func (c *Cluster) Policies(ctx context.Context) ([]ClusterPolicy, error) {
	var stored struct {
		Items []struct {
			Metadata struct {
				Name          string `json:"name"`
				ManagedFields []struct {
					Manager string `json:"manager"`
				} `json:"managedFields"`
			} `json:"metadata"`
			Spec struct {
				Policy            string          `json:"policy"`
				NamespaceSelector json.RawMessage `json:"namespaceSelector"`
				Boxes             json.RawMessage `json:"boxes"`
			} `json:"spec"`
		} `json:"items"`
	}
	var reports struct {
		Items []struct {
			Spec struct {
				Box      BoxRef `json:"box"`
				Policies []struct {
					Name string `json:"name"`
				} `json:"policies"`
			} `json:"spec"`
		} `json:"items"`
	}
	lists := []struct {
		path, doing string
		into        any
	}{
		{guardAPI + "/boxpolicies", "list the policies", &stored},
		{boxPolicyAPI + "/boxreports", "list the reports of the agents", &reports},
	}
	for _, list := range lists {
		if found, err := c.read(ctx, c.URL+"/apis/"+list.path, list.doing, list.into); err != nil {
			return nil, err
		} else if !found {
			return nil, fmt.Errorf("%s: the cluster does not serve %s", list.doing, list.path)
		}
	}
	agents := map[string][]BoxRef{}
	for _, report := range reports.Items {
		for _, loaded := range report.Spec.Policies {
			agents[loaded.Name] = append(agents[loaded.Name], report.Spec.Box)
		}
	}
	policies := make([]ClusterPolicy, 0, len(stored.Items))
	for _, item := range stored.Items {
		name := item.Metadata.Name
		reached := append([]BoxRef{}, agents[name]...)
		slices.SortFunc(reached, func(a, b BoxRef) int {
			return cmp.Or(strings.Compare(a.Namespace, b.Namespace), strings.Compare(a.Name, b.Name))
		})
		fleet := false
		for _, field := range item.Metadata.ManagedFields {
			fleet = fleet || field.Manager == fieldManager
		}
		policies = append(policies, ClusterPolicy{
			Name: name, Text: item.Spec.Policy, Fleet: fleet, Agents: reached,
			Guard: isSet(item.Spec.NamespaceSelector) || isSet(item.Spec.Boxes),
		})
	}
	slices.SortFunc(policies, func(a, b ClusterPolicy) int { return strings.Compare(a.Name, b.Name) })
	return policies, nil
}

func isSet(field json.RawMessage) bool { return len(field) > 0 && string(field) != "null" }

// read is false when the cluster does not have the object.
func (c *Cluster) read(ctx context.Context, target, doing string, into any) (bool, error) {
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, target, nil)
	if err != nil {
		return false, err
	}
	token, err := c.Token()
	if err != nil {
		return false, err
	}
	request.Header.Set("Authorization", "Bearer "+token)
	response, err := c.Client.Do(request)
	if err != nil {
		return false, err
	}
	defer func() { _ = response.Body.Close() }()
	if response.StatusCode == http.StatusNotFound {
		return false, nil
	}
	if response.StatusCode != http.StatusOK {
		reason, _ := io.ReadAll(io.LimitReader(response.Body, maxErrorText))
		return false, fmt.Errorf("%s: %s: %s", doing, response.Status, strings.TrimSpace(string(reason)))
	}
	return true, json.NewDecoder(io.LimitReader(response.Body, maxAnswer)).Decode(into)
}

// BoxPolicySource publishes the newest revision of another source as one BoxPolicy. The Box
// Operator loads that policy into each running box that names it, so no box restarts.
type BoxPolicySource struct {
	Source
	cluster *Cluster
	name    string

	mu sync.Mutex
}

var _ Source = (*BoxPolicySource)(nil)

// PublishAsBoxPolicy applies the current revision at once, so a hub that starts with a full store
// and an empty cluster agrees with it.
func PublishAsBoxPolicy(ctx context.Context, source Source, cluster *Cluster, name string) (*BoxPolicySource, error) {
	published := &BoxPolicySource{Source: source, cluster: cluster, name: name}
	if err := published.apply(ctx); err != nil {
		return nil, err
	}
	return published, nil
}

func (s *BoxPolicySource) Update(ctx context.Context, note string, edit func(*Draft)) (Revision, error) {
	revision, err := s.Source.Update(ctx, note, edit)
	if err != nil {
		return Revision{}, err
	}
	if err := s.apply(ctx); err != nil {
		return revision, fmt.Errorf("revision %d is saved, but the boxes did not get it: %w", revision.Rev, err)
	}
	return revision, nil
}

// apply sends the newest revision and not the one a caller made, so two changes at one time
// cannot leave the older one in the cluster.
func (s *BoxPolicySource) apply(ctx context.Context) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	revision := s.Current()
	// The text goes in with no change: a box reports the digest of the text it loaded, and the
	// hub compares that digest with the revision's.
	return s.cluster.applyPolicy(ctx, boxPolicyAPI, s.name, map[string]string{
		"strands-fleet/revision": strconv.Itoa(revision.Rev),
		"strands-fleet/digest":   revision.Digest,
		"strands-fleet/note":     revision.Note,
	}, map[string]any{"policy": revision.Text})
}

func (c *Cluster) applyPolicy(ctx context.Context, api, name string, annotations map[string]string, spec map[string]any) error {
	body, err := json.Marshal(map[string]any{
		"apiVersion": api,
		"kind":       "BoxPolicy",
		"metadata":   map[string]any{"name": name, "annotations": annotations},
		"spec":       spec,
	})
	if err != nil {
		return err
	}
	target := fmt.Sprintf("%s/apis/%s/boxpolicies/%s?fieldManager=%s&force=true",
		c.URL, api, url.PathEscape(name), fieldManager)
	return c.send(ctx, http.MethodPatch, target, "application/apply-patch+yaml", body, "apply BoxPolicy "+name)
}

// deletePolicy is done when the policy is not there.
func (c *Cluster) deletePolicy(ctx context.Context, api, name string) error {
	target := fmt.Sprintf("%s/apis/%s/boxpolicies/%s", c.URL, api, url.PathEscape(name))
	return c.send(ctx, http.MethodDelete, target, "", nil, "delete BoxPolicy "+name)
}

func (c *Cluster) send(ctx context.Context, method, target, contentType string, body []byte, doing string) error {
	request, err := http.NewRequestWithContext(ctx, method, target, bytes.NewReader(body))
	if err != nil {
		return err
	}
	token, err := c.Token()
	if err != nil {
		return err
	}
	request.Header.Set("Authorization", "Bearer "+token)
	if contentType != "" {
		request.Header.Set("Content-Type", contentType)
	}
	response, err := c.Client.Do(request)
	if err != nil {
		return err
	}
	defer func() { _ = response.Body.Close() }()
	if method == http.MethodDelete && response.StatusCode == http.StatusNotFound {
		return nil
	}
	if response.StatusCode/100 != 2 {
		reason, _ := io.ReadAll(io.LimitReader(response.Body, maxErrorText))
		return fmt.Errorf("%s: %s: %s", doing, response.Status, strings.TrimSpace(string(reason)))
	}
	_, _ = io.Copy(io.Discard, response.Body)
	return nil
}
