package server

import (
	"encoding/json"
	"fmt"
	"iter"
	"log"
	"maps"
	"net/http"
	"slices"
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
	// copies names the boxes that the reader can copy and attack.
	copies []string
	// wayIns names the attacks whose way in the reader can test on a model.
	wayIns []string
}

func namesIn(list string) []string {
	return slices.DeleteFunc(strings.Split(list, ","), func(name string) bool { return name == "" })
}

func eventOf(name string, data any) ([]byte, error) {
	content, err := json.Marshal(data)
	if err != nil {
		return nil, err
	}
	return fmt.Appendf(nil, "event: %s\ndata: %s\n\n", name, content), nil
}

func (h *Hub) stream(w http.ResponseWriter, r *http.Request) error {
	query := r.URL.Query()
	s := &stream{
		events: make(chan []byte, streamBacklog),
		plays:  namesIn(query.Get("plays")),
		copies: namesIn(query.Get("copies")),
		wayIns: namesIn(query.Get("wayIns")),
	}

	h.mu.Lock()
	// A change that is still waiting is in the snapshot too, so the older streams get it first.
	h.flushLocked()
	snapshot := h.fleet.Snapshot()
	h.streams[s] = struct{}{}
	h.updateOffersLocked()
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
		h.updateOffersLocked()
	}
}

func (h *Hub) updateOffersLocked() {
	var copies, wayIns []string
	for s := range h.streams {
		copies = append(copies, s.copies...)
		wayIns = append(wayIns, s.wayIns...)
	}
	h.fleet.Offer(copies, wayIns)
}

func (h *Hub) closeStreams() {
	h.mu.Lock()
	defer h.mu.Unlock()
	for s := range h.streams {
		h.dropLocked(s)
	}
}
