package server

import (
	"encoding/json"
	"fmt"
	"iter"
	"log"
	"maps"
	"net/http"
	"strings"
	"time"
)

const (
	streamBacklog = 32
	writeTimeout  = 10 * time.Second
)

type stream struct {
	events chan []byte
	// plays names the boxes that the reader can attack for the demo.
	plays []string
}

func eventOf(name string, data any) ([]byte, error) {
	content, err := json.Marshal(data)
	if err != nil {
		return nil, err
	}
	return fmt.Appendf(nil, "event: %s\ndata: %s\n\n", name, content), nil
}

func (h *Hub) stream(w http.ResponseWriter, r *http.Request) error {
	s := &stream{events: make(chan []byte, streamBacklog)}
	if query := r.URL.Query(); query.Has("plays") {
		s.plays = strings.Split(query.Get("plays"), ",")
	}

	h.mu.Lock()
	// A change that is still waiting is in the snapshot too, so the older streams get it first.
	h.flushLocked()
	snapshot := h.fleet.Snapshot()
	h.streams[s] = struct{}{}
	h.mu.Unlock()
	defer h.drop(s)

	first, err := eventOf("snapshot", snapshot)
	if err != nil {
		return err
	}
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-store")
	control := http.NewResponseController(w)
	write := func(event []byte) bool {
		_ = control.SetWriteDeadline(time.Now().Add(writeTimeout))
		if _, err := w.Write(event); err != nil {
			return false
		}
		return control.Flush() == nil
	}
	if !write(first) {
		return nil
	}
	for {
		select {
		case <-r.Context().Done():
			return nil
		case event, open := <-s.events:
			if !open || !write(event) {
				return nil
			}
		}
	}
}

func (h *Hub) flush() {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.flushLocked()
}

func (h *Hub) flushLocked() {
	delta, changed := h.fleet.TakeDelta()
	if changed {
		h.sendLocked(maps.Keys(h.streams), "delta", delta)
	}
}

func (h *Hub) beat() {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.sendLocked(maps.Keys(h.streams), "heartbeat", struct{}{})
}

func (h *Hub) sendLocked(to iter.Seq[*stream], name string, data any) {
	event, err := eventOf(name, data)
	if err != nil {
		log.Printf("cannot send a %s: %v", name, err)
		return
	}
	for s := range to {
		select {
		case s.events <- event:
		default:
			// The browser connects again and gets a new snapshot, so a slow reader loses nothing.
			h.dropLocked(s)
		}
	}
}

func (h *Hub) drop(s *stream) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.dropLocked(s)
}

func (h *Hub) dropLocked(s *stream) {
	if _, open := h.streams[s]; open {
		delete(h.streams, s)
		close(s.events)
	}
}

func (h *Hub) closeStreams() {
	h.mu.Lock()
	defer h.mu.Unlock()
	for s := range h.streams {
		h.dropLocked(s)
	}
}
