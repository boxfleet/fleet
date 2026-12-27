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
	body, err := json.Marshal(map[string]any{
		"apiVersion": boxPolicyAPI,
		"kind":       "BoxPolicy",
		"metadata": map[string]any{
			"name": s.name,
			"annotations": map[string]string{
				"strands-fleet/revision": strconv.Itoa(revision.Rev),
				"strands-fleet/digest":   revision.Digest,
				"strands-fleet/note":     revision.Note,
			},
		},
		// The text goes in with no change: a box reports the digest of the text it loaded, and the
		// hub compares that digest with the revision's.
		"spec": map[string]any{"policy": revision.Text},
	})
	if err != nil {
		return err
	}
	target := fmt.Sprintf("%s/apis/%s/boxpolicies/%s?fieldManager=%s&force=true",
		s.cluster.URL, boxPolicyAPI, url.PathEscape(s.name), fieldManager)
	request, err := http.NewRequestWithContext(ctx, http.MethodPatch, target, bytes.NewReader(body))
	if err != nil {
		return err
	}
	token, err := s.cluster.Token()
	if err != nil {
		return err
	}
	request.Header.Set("Authorization", "Bearer "+token)
	request.Header.Set("Content-Type", "application/apply-patch+yaml")
	response, err := s.cluster.Client.Do(request)
	if err != nil {
		return err
	}
	defer func() { _ = response.Body.Close() }()
	if response.StatusCode/100 != 2 {
		reason, _ := io.ReadAll(io.LimitReader(response.Body, maxErrorText))
		return fmt.Errorf("apply BoxPolicy %s: %s: %s", s.name, response.Status, strings.TrimSpace(string(reason)))
	}
	_, _ = io.Copy(io.Discard, response.Body)
	return nil
}
