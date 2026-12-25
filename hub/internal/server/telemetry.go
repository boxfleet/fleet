package server

import (
	"net/http"
	"slices"

	"strands-fleet/hub/internal/fleet"
	"strands-fleet/hub/internal/otlp"
)

const (
	maxHeaderText = 64
	customAgent   = "custom"
)

var agents = map[string]bool{
	"claude-code": true,
	"codex":       true,
	"cursor":      true,
	"strands":     true,
	customAgent:   true,
}

func (h *Hub) telemetry(w http.ResponseWriter, r *http.Request) error {
	switch r.Method + " " + r.URL.Path {
	case "POST /v1/logs":
		return h.ingest(otlp.Logs, w, r)
	case "POST /v1/traces":
		return h.ingest(otlp.Traces, w, r)
	case "POST /v1/metrics":
		if _, err := readBody(w, r); err != nil {
			return err
		}
		acknowledge(w, isJSON(r))
		return nil
	}
	return errNotFound
}

func (h *Hub) ingest(signal otlp.Signal, w http.ResponseWriter, r *http.Request) error {
	body, err := readBody(w, r)
	if err != nil {
		return err
	}
	decode := otlp.DecodeProtobuf
	if isJSON(r) {
		decode = otlp.DecodeJSON
	}
	records, err := decode(signal, body)
	if err != nil {
		return badRequest("The body is not an OTLP request.")
	}
	h.mu.Lock()
	h.fleet.Ingest(records)
	h.registerSender(r.Header, records)
	if slices.ContainsFunc(records, func(record otlp.Record) bool { return fleet.BoxNameOf(record) != "" }) {
		h.fleet.Sent(r.RemoteAddr)
	}
	h.mu.Unlock()
	acknowledge(w, isJSON(r))
	return nil
}

// acknowledge sends an empty message, which is a full success in both OTLP encodings.
func acknowledge(w http.ResponseWriter, json bool) {
	if json {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte("{}"))
		return
	}
	w.Header().Set("Content-Type", "application/x-protobuf")
	w.WriteHeader(http.StatusOK)
}

// registerSender reads headers that the operator sets on a box's telemetry target, where the agent
// cannot change them.
func (h *Hub) registerSender(header http.Header, records []otlp.Record) {
	name := truncate(header.Get("X-Fleet-Box"), maxHeaderText)
	if name == "" {
		return
	}
	group := truncate(header.Get("X-Fleet-Group"), maxHeaderText)
	if group == "" {
		group = "Unassigned"
	}
	agent := header.Get("X-Fleet-Agent")
	if !agents[agent] {
		agent = customAgent
	}
	for _, record := range records {
		if boxName := fleet.BoxNameOf(record); boxName != "" {
			h.fleet.Register(fleet.Profile{BoxName: boxName, Name: name, Group: group, Agent: agent})
		}
	}
}

func truncate(text string, limit int) string {
	if runes := []rune(text); len(runes) > limit {
		return string(runes[:limit])
	}
	return text
}
