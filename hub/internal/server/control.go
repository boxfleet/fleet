package server

import (
	"cmp"
	"net/http"
	"regexp"
	"slices"
	"strings"

	"strands-fleet/hub/internal/fleet"
	"strands-fleet/hub/internal/policy"
)

const (
	maxPolicy = 256 << 10
	maxReason = 1000
)

var clusterName = regexp.MustCompile(`^[a-z0-9]([-a-z0-9.]{0,251}[a-z0-9])?$`)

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
	case "POST /api/allow":
		return h.changePolicy(w, r, allow)
	case "POST /api/disallow":
		return h.changePolicy(w, r, disallow)
	case "POST /api/attack":
		return h.startAttack(w, r)
	case "POST /api/copies":
		return h.startCopy(w, r)
	case "POST /api/copies/result":
		return h.recordCopy(w, r)
	case "POST /api/way-in":
		return h.startWayIn(w, r)
	case "POST /api/way-in/result":
		return h.recordWayIn(w, r)
	case "POST /api/policy":
		return h.changePolicy(w, r, replaceBase)
	case "POST /api/guards":
		return h.setGuard(w, r)
	case "POST " + draftPath, "POST " + replayPath:
		return h.advisor.serve(w, r)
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

// startAttack asks the simulator or the runner that plays the box to attack it for the demo.
func (h *Hub) startAttack(w http.ResponseWriter, r *http.Request) error {
	const usage = "Send `box`, the name of a box."
	body, err := readJSON[struct {
		Box *string `json:"box"`
	}](w, r, usage)
	if err != nil {
		return err
	}
	if body.Box == nil {
		return badRequest(usage)
	}
	if !h.attack(*body.Box) {
		return &httpError{http.StatusConflict, *body.Box +
			" does not take part in the attack. Start it with the simulator or `npm run box`."}
	}
	return send(w, http.StatusAccepted, map[string]int64{"startedAt": fleet.Now()})
}

func (h *Hub) attack(box string) bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	var players []*stream
	for s := range h.streams {
		if slices.Contains(s.plays, box) {
			players = append(players, s)
		}
	}
	h.sendLocked(slices.Values(players), "attack", map[string]string{"box": box})
	return len(players) > 0
}

type change struct {
	note string
	edit func(*policy.Draft)
}

func (h *Hub) changePolicy(
	w http.ResponseWriter, r *http.Request, read func(http.ResponseWriter, *http.Request) (change, error),
) error {
	if h.options.ReadOnly {
		return &httpError{http.StatusForbidden, "This hub is read-only."}
	}
	next, err := read(w, r)
	if err != nil {
		return err
	}
	revision, err := h.source.Update(r.Context(), next.note, next.edit)
	if err != nil {
		return err
	}
	return send(w, http.StatusCreated, revision)
}

// setGuard gives a known rule to the boxes and namespaces of the request, and to no other. A box
// that does not exist yet gets the rule when it starts.
func (h *Hub) setGuard(w http.ResponseWriter, r *http.Request) error {
	const usage = "Send `rule`, the ID of a known rule, its `text`, and the `boxes` and `namespaces` that get it."
	if h.options.ReadOnly {
		return &httpError{http.StatusForbidden, "This hub is read-only."}
	}
	if h.options.Guards == nil {
		return conflict("This hub writes no BoxPolicy, so a rule reaches every box. Start it with `-box-policy`.")
	}
	body, err := readJSON[struct {
		Rule       string          `json:"rule"`
		Text       string          `json:"text"`
		Boxes      []policy.BoxRef `json:"boxes"`
		Namespaces []string        `json:"namespaces"`
	}](w, r, usage)
	if err != nil {
		return err
	}
	if !slices.Contains(gapRules, body.Rule) || len(body.Text) > maxPolicy ||
		!strings.Contains(body.Text, `@id("`+body.Rule+`")`) {
		return badRequest(usage)
	}
	if !policy.CanGuard(body.Text) {
		return badRequest("A rule for some boxes can only forbid.")
	}
	names := slices.Clone(body.Namespaces)
	for _, box := range body.Boxes {
		names = append(names, box.Namespace, box.Name)
	}
	if slices.ContainsFunc(names, func(name string) bool { return !clusterName.MatchString(name) }) {
		return badRequest("A box and a namespace have a Kubernetes name: small letters, digits, `-` and `.`.")
	}
	err = h.options.Guards.Set(r.Context(), body.Rule, body.Text, body.Boxes, body.Namespaces)
	// A failure can leave one of the two policies of the rule written, so the page gets them also then.
	guards := h.options.Guards.All()
	h.mu.Lock()
	h.fleet.SetGuards(guards)
	h.mu.Unlock()
	if err != nil {
		return err
	}
	return send(w, http.StatusOK, map[string]any{"guards": guards})
}

// changeHosts reads a list of hosts and names the change after them.
func changeHosts(verb string, edit func(draft *policy.Draft, hosts []string)) func(http.ResponseWriter, *http.Request) (change, error) {
	return func(w http.ResponseWriter, r *http.Request) (change, error) {
		hosts, err := readHosts(w, r)
		if err != nil {
			return change{}, err
		}
		return change{
			note: verb + " " + strings.Join(hosts, ", "),
			edit: func(draft *policy.Draft) { edit(draft, hosts) },
		}, nil
	}
}

var (
	block = changeHosts("Block", func(draft *policy.Draft, hosts []string) {
		draft.BlockedHosts = with(draft.BlockedHosts, hosts)
	})
	unblock = changeHosts("Unblock", func(draft *policy.Draft, hosts []string) {
		draft.BlockedHosts = without(draft.BlockedHosts, hosts)
	})
	allow = changeHosts("Allow", func(draft *policy.Draft, hosts []string) {
		draft.AllowedHosts = with(draft.AllowedHosts, hosts)
	})
	disallow = changeHosts("Stop allowing", func(draft *policy.Draft, hosts []string) {
		draft.AllowedHosts = without(draft.AllowedHosts, hosts)
	})
)

func with(hosts, added []string) []string {
	for _, host := range added {
		if !slices.Contains(hosts, host) {
			hosts = append(hosts, host)
		}
	}
	return hosts
}

func without(hosts, removed []string) []string {
	return slices.DeleteFunc(hosts, func(host string) bool { return slices.Contains(removed, host) })
}

func replaceBase(w http.ResponseWriter, r *http.Request) (change, error) {
	const usage = "Send `text`, the policy, up to 256 KiB."
	body, err := readJSON[struct {
		Text string `json:"text"`
		Note string `json:"note"`
	}](w, r, usage)
	if err != nil {
		return change{}, err
	}
	if strings.TrimSpace(body.Text) == "" || len(body.Text) > maxPolicy {
		return change{}, badRequest(usage)
	}
	return change{
		note: cmp.Or(body.Note, "Edit policy"),
		edit: func(draft *policy.Draft) { draft.Base = body.Text },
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
