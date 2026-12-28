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
	reportsEvery   = 10 * time.Second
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
	// Reports reads what the Box Operator says each box loaded, or is nil in a hub without one.
	Reports func(context.Context) ([]policy.Report, error)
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
	if h.options.Reports != nil {
		go h.followReports(ctx)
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

// followReports asks again and again, because a guard that another program writes changes the
// policy file of a box with no word to the hub.
func (h *Hub) followReports(ctx context.Context) {
	ticker := time.NewTicker(reportsEvery)
	defer ticker.Stop()
	failure := ""
	for {
		reports, err := h.options.Reports(ctx)
		switch {
		case err == nil:
			failure = ""
			h.mu.Lock()
			h.fleet.Report(reports)
			h.mu.Unlock()
		case ctx.Err() == nil && err.Error() != failure:
			failure = err.Error()
			log.Printf("cannot read the box reports, so a box with a guard of another program shows as pending: %v", err)
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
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
	return discovery.Evidence{
		Decisions: h.fleet.Recorded(), Findings: h.fleet.Snapshot().Findings, Revision: revision,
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
