package server

import (
	"net/http"
	"slices"
	"strings"

	"strands-fleet/hub/internal/fleet"
	"strands-fleet/hub/internal/policy"
)

const (
	maxPolicy = 256 << 10
	maxReason = 1000
)

func (h *Hub) control(w http.ResponseWriter, r *http.Request) error {
	if err := requireLocalCaller(r); err != nil {
		return err
	}
	switch r.Method + " " + r.URL.Path {
	case "GET /api/stream":
		return h.stream(w, r)
	case "GET /api/fleet":
		h.mu.Lock()
		snapshot := h.fleet.Snapshot()
		h.mu.Unlock()
		return send(w, http.StatusOK, snapshot)
	case "POST /api/profiles":
		return h.registerProfiles(w, r)
	case "POST /api/refusals":
		return h.recordRefusal(w, r)
	case "POST /api/block":
		return h.changePolicy(w, r, block)
	case "POST /api/unblock":
		return h.changePolicy(w, r, unblock)
	case "POST /api/policy":
		return h.changePolicy(w, r, replaceBase)
	}
	if h.options.UI != nil && !strings.HasPrefix(r.URL.Path, "/api/") {
		return h.serveUI(w, r)
	}
	return errNotFound
}

func (h *Hub) registerProfiles(w http.ResponseWriter, r *http.Request) error {
	const usage = "A profile needs `boxName`, `name`, `group` and a known `agent`."
	type profile struct {
		BoxName   *string `json:"boxName"`
		Name      *string `json:"name"`
		Group     *string `json:"group"`
		Agent     string  `json:"agent"`
		Simulated bool    `json:"simulated"`
	}
	body, err := readJSON[struct {
		Profiles *[]profile `json:"profiles"`
	}](w, r, usage)
	if err != nil {
		return err
	}
	if body.Profiles == nil {
		return badRequest("Send `profiles`, a list.")
	}
	profiles := make([]fleet.Profile, 0, len(*body.Profiles))
	for _, p := range *body.Profiles {
		if p.BoxName == nil || p.Name == nil || p.Group == nil || !agents[p.Agent] {
			return badRequest(usage)
		}
		profiles = append(profiles, fleet.Profile{
			BoxName: *p.BoxName, Name: *p.Name, Group: *p.Group, Agent: p.Agent, Simulated: p.Simulated,
		})
	}
	h.mu.Lock()
	for _, p := range profiles {
		h.fleet.Register(p)
	}
	h.mu.Unlock()
	return send(w, http.StatusOK, map[string]int{"registered": len(profiles)})
}

func (h *Hub) recordRefusal(w http.ResponseWriter, r *http.Request) error {
	const usage = "Send `box`, `fileName` and `reason`."
	body, err := readJSON[struct {
		Box      *string `json:"box"`
		FileName string  `json:"fileName"`
		Reason   *string `json:"reason"`
	}](w, r, usage)
	if err != nil {
		return err
	}
	if body.Box == nil || body.Reason == nil {
		return badRequest(usage)
	}
	recorded := 0
	// A late report about an earlier policy says nothing about the current one.
	if body.FileName == h.source.Current().FileName {
		h.mu.Lock()
		recorded = h.fleet.Refuse(*body.Box, body.FileName, truncate(*body.Reason, maxReason))
		h.mu.Unlock()
	}
	return send(w, http.StatusOK, map[string]int{"recorded": recorded})
}

type edit = func(current policy.Revision) policy.Draft

func (h *Hub) changePolicy(
	w http.ResponseWriter, r *http.Request, read func(http.ResponseWriter, *http.Request) (edit, error),
) error {
	if h.options.ReadOnly {
		return &httpError{http.StatusForbidden, "This hub is read-only."}
	}
	change, err := read(w, r)
	if err != nil {
		return err
	}
	revision, err := h.source.Update(r.Context(), change)
	if err != nil {
		return err
	}
	return send(w, http.StatusCreated, revision)
}

func block(w http.ResponseWriter, r *http.Request) (edit, error) {
	hosts, err := readHosts(w, r)
	return func(current policy.Revision) policy.Draft {
		blocked := slices.Clone(current.BlockedHosts)
		for _, host := range hosts {
			if !slices.Contains(blocked, host) {
				blocked = append(blocked, host)
			}
		}
		return policy.Draft{
			Base: current.Base, BlockedHosts: blocked, Note: "Block " + strings.Join(hosts, ", "),
		}
	}, err
}

func unblock(w http.ResponseWriter, r *http.Request) (edit, error) {
	hosts, err := readHosts(w, r)
	return func(current policy.Revision) policy.Draft {
		blocked := slices.DeleteFunc(slices.Clone(current.BlockedHosts), func(host string) bool {
			return slices.Contains(hosts, host)
		})
		return policy.Draft{
			Base: current.Base, BlockedHosts: blocked, Note: "Allow " + strings.Join(hosts, ", "),
		}
	}, err
}

func replaceBase(w http.ResponseWriter, r *http.Request) (edit, error) {
	const usage = "Send `text`, the policy, up to 256 KiB."
	body, err := readJSON[struct {
		Text string `json:"text"`
		Note string `json:"note"`
	}](w, r, usage)
	if err != nil {
		return nil, err
	}
	if strings.TrimSpace(body.Text) == "" || len(body.Text) > maxPolicy {
		return nil, badRequest(usage)
	}
	if body.Note == "" {
		body.Note = "Edit policy"
	}
	return func(current policy.Revision) policy.Draft {
		return policy.Draft{Base: body.Text, BlockedHosts: current.BlockedHosts, Note: body.Note}
	}, nil
}

func readHosts(w http.ResponseWriter, r *http.Request) ([]string, error) {
	const usage = "Send `hosts`, a list of host names."
	body, err := readJSON[struct {
		Hosts []string `json:"hosts"`
	}](w, r, usage)
	if err != nil {
		return nil, err
	}
	if len(body.Hosts) == 0 {
		return nil, badRequest(usage)
	}
	for _, host := range body.Hosts {
		if !policy.IsBlockableHost(host) {
			return nil, badRequest("Not a host name: " + host)
		}
	}
	return body.Hosts, nil
}
