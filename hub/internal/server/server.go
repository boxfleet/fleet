// Package server is the hub's HTTP surface: OTLP telemetry in, the control API and the UI out.
package server

import (
	"context"
	"encoding/json"
	"errors"
	"io/fs"
	"log"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"strands-fleet/hub/internal/discovery"
	"strands-fleet/hub/internal/fleet"
	"strands-fleet/hub/internal/policy"
)

const (
	flushEvery     = 100 * time.Millisecond
	heartbeatEvery = 2 * time.Second
	readFilesEvery = 10 * time.Second
)

type Options struct {
	// ReadOnly refuses every request that changes the policy.
	ReadOnly bool
	// UI holds the built web app, or is nil in a hub without one.
	UI fs.FS
	// Simulator is a program that compares two policies, or empty in a hub without one.
	Simulator string
	// Guards gives a rule to some boxes only, or is nil in a hub that writes no BoxPolicy.
	Guards *policy.GuardStore
	// PolicyFile reads the policy file that the Box Operator wrote for a box, or is nil in a hub
	// beside no operator.
	PolicyFile func(context.Context, policy.BoxRef) (string, bool, error)
	// Policies reads every policy of the cluster, or is nil in a hub beside no operator.
	Policies func(context.Context) ([]policy.ClusterPolicy, error)
}

type Hub struct {
	source  policy.Source
	options Options
	advisor *advisor

	// mu guards the fleet and the streams together, so that a new stream misses nothing between its
	// snapshot and its first delta. Never call source under mu: source calls back into the hub.
	mu      sync.Mutex
	fleet   *fleet.Fleet
	streams map[*stream]struct{}
}

func New(state *fleet.Fleet, source policy.Source, options Options) *Hub {
	hub := &Hub{
		source:  source,
		options: options,
		fleet:   state,
		streams: map[*stream]struct{}{},
	}
	hub.advisor = newAdvisor(hub.evidence, options.Simulator)
	if options.Guards != nil {
		state.SetGuards(options.Guards.All())
	}
	source.Follow(func(revision policy.Revision) {
		hub.mu.Lock()
		defer hub.mu.Unlock()
		hub.fleet.Publish(revision)
	})
	return hub
}

// Run sends changes and heartbeats to the open streams until ctx ends, and then closes them.
func (h *Hub) Run(ctx context.Context) {
	flush, heartbeat := time.NewTicker(flushEvery), time.NewTicker(heartbeatEvery)
	defer flush.Stop()
	defer heartbeat.Stop()
	if h.options.PolicyFile != nil || h.options.Policies != nil {
		go h.followFiles(ctx)
	}
	for {
		select {
		case <-ctx.Done():
			h.closeStreams()
			return
		case <-flush.C:
			h.flush()
		case <-heartbeat.C:
			h.beat()
		}
	}
}

// followFiles keeps the policy file of each box as the Box Operator wrote it. The operator owns
// what a box loads, so the hub reads the result and does not build it again.
func (h *Hub) followFiles(ctx context.Context) {
	ticker := time.NewTicker(readFilesEvery)
	defer ticker.Stop()
	problem := ""
	for {
		err := errors.Join(h.ReadFiles(ctx), h.ReadPolicies(ctx))
		if next := errorText(err); next != problem && ctx.Err() == nil {
			if problem = next; err != nil {
				log.Printf("cannot read the policies of the Box Operator: %v", err)
			}
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

func errorText(err error) string {
	if err == nil {
		return ""
	}
	return err.Error()
}

// ReadFiles keeps the files that it has when one cannot be read.
func (h *Hub) ReadFiles(ctx context.Context) error {
	if h.options.PolicyFile == nil {
		return nil
	}
	h.mu.Lock()
	boxes := h.fleet.RealBoxes()
	h.mu.Unlock()
	written := map[policy.BoxRef]string{}
	for _, box := range boxes {
		if _, known := written[box]; known || box.Namespace == "" || box.Name == "" {
			continue
		}
		file, ok, err := h.options.PolicyFile(ctx, box)
		if err != nil {
			return err
		}
		if ok {
			written[box] = file
		}
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	h.fleet.SetFiles(written)
	return nil
}

// ReadPolicies keeps the policies that it has when the cluster cannot be read.
func (h *Hub) ReadPolicies(ctx context.Context) error {
	if h.options.Policies == nil {
		return nil
	}
	policies, err := h.options.Policies(ctx)
	if err != nil {
		return err
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	h.fleet.SetPolicies(policies)
	return nil
}

func (h *Hub) Status() fleet.Status {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.fleet.Status()
}

func (h *Hub) evidence() (discovery.Evidence, error) {
	revision := h.source.Current()
	h.mu.Lock()
	defer h.mu.Unlock()
	snapshot := h.fleet.Snapshot()
	return discovery.Evidence{
		Decisions: h.fleet.Recorded(), Findings: snapshot.Findings, Profiles: snapshot.Profiles, Revision: revision,
		Files: h.fleet.FilesByBox(), Policies: h.fleet.Policies(),
	}, nil
}

// Telemetry serves only /v1/*, so that a box can reach it without reaching the policy API.
func (h *Hub) Telemetry() http.Handler { return handler(h.telemetry) }

// Control serves the API and the UI.
func (h *Hub) Control() http.Handler { return handler(h.control) }

// All serves telemetry and control on one address.
func (h *Hub) All() http.Handler {
	return handler(func(w http.ResponseWriter, r *http.Request) error {
		if strings.HasPrefix(r.URL.Path, "/v1/") {
			return h.telemetry(w, r)
		}
		return h.control(w, r)
	})
}

type httpError struct {
	status  int
	message string
}

func (e *httpError) Error() string { return e.message }

var errNotFound = &httpError{http.StatusNotFound, "Not found."}

func badRequest(message string) error {
	return &httpError{http.StatusBadRequest, message}
}

type handler func(http.ResponseWriter, *http.Request) error

func (serve handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	err := serve(w, r)
	if err == nil {
		return
	}
	var refused *httpError
	if !errors.As(err, &refused) {
		log.Printf("%s %s: %v", r.Method, r.URL.Path, err)
		refused = &httpError{http.StatusInternalServerError, "The hub failed."}
	}
	_ = send(w, refused.status, map[string]string{"error": refused.message})
}

func send(w http.ResponseWriter, status int, body any) error {
	content, err := json.Marshal(body)
	if err != nil {
		return err
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_, _ = w.Write(content)
	return nil
}

// requireLocalCaller stops a web page the operator visits from changing policy through this port.
func requireLocalCaller(r *http.Request) error {
	if !isLoopback("http://" + r.Host) {
		return &httpError{http.StatusForbidden, "The API answers on a loopback host name only."}
	}
	if origin := r.Header.Get("Origin"); origin != "" && !isLoopback(origin) {
		return &httpError{http.StatusForbidden, "The API refuses other origins."}
	}
	return nil
}

func isLoopback(address string) bool {
	parsed, err := url.Parse(address)
	if err != nil {
		return false
	}
	switch strings.ToLower(parsed.Hostname()) {
	case "localhost", "127.0.0.1", "::1":
		return true
	}
	return false
}
