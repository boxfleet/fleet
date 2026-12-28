package policy

import (
	"bytes"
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

// Report is what the Box Operator says a box loaded.
type Report struct {
	Box BoxRef
	// Digest is the digest of the whole policy file, as the box reports it.
	Digest string
	// Parts has the digest of each policy of that file.
	Parts []string
}

// Reports reads the report of every box.
func (c *Cluster) Reports(ctx context.Context) ([]Report, error) {
	var list struct {
		Items []struct {
			Spec struct {
				Box          BoxRef `json:"box"`
				LoadedDigest string `json:"loadedDigest"`
				Policies     []struct {
					Digest string `json:"digest"`
				} `json:"policies"`
			} `json:"spec"`
		} `json:"items"`
	}
	target := fmt.Sprintf("%s/apis/%s/boxreports", c.URL, boxPolicyAPI)
	if err := c.send(ctx, http.MethodGet, target, "", nil, "list BoxReports", &list); err != nil {
		return nil, err
	}
	reports := make([]Report, 0, len(list.Items))
	for _, item := range list.Items {
		report := Report{Box: item.Spec.Box, Digest: item.Spec.LoadedDigest}
		for _, part := range item.Spec.Policies {
			report.Parts = append(report.Parts, part.Digest)
		}
		reports = append(reports, report)
	}
	return reports, nil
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
	return c.send(ctx, http.MethodPatch, target, "application/apply-patch+yaml", body, "apply BoxPolicy "+name, nil)
}

// deletePolicy is done when the policy is not there.
func (c *Cluster) deletePolicy(ctx context.Context, api, name string) error {
	target := fmt.Sprintf("%s/apis/%s/boxpolicies/%s", c.URL, api, url.PathEscape(name))
	return c.send(ctx, http.MethodDelete, target, "", nil, "delete BoxPolicy "+name, nil)
}

// send decodes the answer into answer, when there is one.
func (c *Cluster) send(ctx context.Context, method, target, contentType string, body []byte, doing string, answer any) error {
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
	if answer != nil {
		return json.NewDecoder(response.Body).Decode(answer)
	}
	_, _ = io.Copy(io.Discard, response.Body)
	return nil
}
