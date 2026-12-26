package fleet

import (
	"cmp"
	"maps"
	"slices"
	"strconv"
	"strings"
	"time"

	"strands-fleet/hub/internal/otlp"
)

const (
	networkScope = "box-sensor.network"
	healthScope  = "box-sensor.health"

	roleBox    = "box"
	roleDirect = "direct"
)

const (
	maxObserved = 50_000
	maxAttempts = 1_000
	maxFindings = 500
	maxSensors  = 1_000
	maxSenders  = 4_000
	maxPrograms = 200

	evaluateEvery = int64(time.Second / time.Millisecond)
	// Box and the sensor send at different times, so each side waits for the other.
	settleAfter     = int64(5 * time.Second / time.Millisecond)
	unrecordedAfter = int64(15 * time.Second / time.Millisecond)
	keepEvidence    = int64(10 * time.Minute / time.Millisecond)
	keepOpen        = int64(24 * time.Hour / time.Millisecond)

	// Box opens a connection about 30 microseconds after it decides. The longest measured time was
	// 314 microseconds.
	linkWindow = int64(2 * time.Millisecond)
	pairWindow = int64(50 * time.Millisecond)
	// Box can try the next address of a host when the first one does not answer.
	retryWindow = int64(30 * time.Second)

	linkAfter   = 3
	unlinkAfter = 3
)

// observed is one connection that a sensor saw. Its times are Unix nanoseconds, and received is the
// hub's own clock in milliseconds.
type observed struct {
	id        string
	pid       int64
	binary    string
	closed    bool
	connected bool
	bytes     int64
	startedAt int64
	local     string
	address   string
	port      int64
	received  int64

	attempt *attempt
	flagged map[string]int64
	// examined and explained tell whether a decision of an unlinked box can cover the connection.
	examined  bool
	explained bool
}

// container holds what the sensors saw of one container.
type container struct {
	id     string
	place  Network
	run    string
	boxes  []*observed
	direct []*observed
	byID   map[string]*observed
}

// attempt is one outbound call of a box: its connection decision and then its request decision.
type attempt struct {
	pid      int64
	at       int64
	received int64
	connect  *Decision
	request  *Decision

	voted      bool
	missed     bool
	judged     bool
	uncertain  bool
	connection *observed
}

type trace struct {
	boxName    string
	attempts   *ordered[*attempt]
	candidates map[string]bool
	streak     int
	misses     int
	container  *container
	nativeAt   int64
	programs   map[string]bool
	firstAt    int64
	forgotAt   int64
}

// evidence compares what boxes report with what sensors saw. A sensor knows a pod and a box does
// not, so the hub learns which container a run is in from the times of its connections.
type evidence struct {
	containers map[string]*container
	traces     map[string]*trace
	senders    *set
	forgotten  *set
	count      int
	ignored    map[string]bool
	lastRun    int64
	since      int64
}

func newEvidence(since int64) *evidence {
	return &evidence{
		since:      since,
		containers: map[string]*container{},
		traces:     map[string]*trace{},
		senders:    newOrdered[struct{}](),
		forgotten:  newOrdered[struct{}](),
		ignored:    map[string]bool{},
	}
}

// fromSensor refuses a record with a Box source: Box adds one to everything that an agent sends.
func fromSensor(record otlp.Record) bool {
	_, relayed := record.Resource[boxSourceKey]
	return !relayed && (record.Scope == networkScope || record.Scope == healthScope)
}

func (f *Fleet) observe(record otlp.Record) {
	node := text(record.Resource["k8s.node.name"])
	if record.Scope == healthScope {
		f.checkUp(node, record.Attributes)
		return
	}
	a, e := record.Attributes, f.evidence
	id, containerID := text(a["box_sensor.connection.id"]), text(a["container.id"])
	if id == "" || containerID == "" {
		return
	}
	// A sensor sends old records again after it restarts.
	if _, old := e.forgotten.get(id); old {
		return
	}
	c, ok := e.containers[containerID]
	if !ok {
		c = &container{id: containerID, byID: map[string]*observed{}, place: Network{
			Node: node, Namespace: text(a["k8s.namespace.name"]), Pod: text(a["k8s.pod.name"]),
		}}
	}
	seen, known := c.byID[id]
	if !known {
		if e.count >= maxObserved {
			e.ignored[node] = true
			return
		}
		seen = &observed{
			id: id, pid: number(a["box_sensor.process.container_pid"]), binary: text(a["process.executable.path"]),
			startedAt: number(a["box_sensor.connection.started_at"]),
			local:     endpoint(text(a["network.local.address"]), number(a["network.local.port"])),
			address:   text(a["network.peer.address"]), port: number(a["network.peer.port"]),
			received: f.clock(), flagged: map[string]int64{},
		}
		switch text(a["box_sensor.connection.role"]) {
		case roleBox:
			c.boxes = append(c.boxes, seen)
		case roleDirect:
			c.direct = append(c.direct, seen)
		default:
			return
		}
		e.containers[containerID] = c
		c.byID[id] = seen
		e.count++
	}
	// A repeated record can be older than the last one, and no counter here goes down.
	seen.bytes = max(seen.bytes, number(a["box_sensor.connection.bytes_sent"]))
	seen.connected = seen.connected || a["box_sensor.connection.connected"] == true
	seen.closed = seen.closed || text(a["box_sensor.connection.state"]) == "closed"
}

func (f *Fleet) checkUp(node string, a otlp.Attributes) {
	if node == "" {
		return
	}
	sensor := Sensor{
		Node:       node,
		Healthy:    a["box_sensor.health.healthy"] == true,
		Problems:   texts(a["box_sensor.health.problems"]),
		Unseen:     number(a["box_sensor.health.connections_unseen"]),
		LastSeenAt: f.clock(),
	}
	if f.evidence.ignored[node] {
		delete(f.evidence.ignored, node)
		sensor.Healthy = false
		sensor.Problems = append(sensor.Problems, "The hub received more connections than it can check.")
	}
	f.sensors.renew(node, sensor, maxSensors)
	f.changedSensors.set(node, struct{}{})
}

// Sent notes where telemetry of a box came from, because that connection has no decision.
func (f *Fleet) Sent(from string) {
	f.evidence.senders.renew(from, struct{}{}, maxSenders)
}

func (f *Fleet) trace(run *Run, nanos int64) *trace {
	t, ok := f.evidence.traces[run.RunID]
	if !ok {
		t = &trace{
			boxName: run.BoxName, attempts: newOrdered[*attempt](), programs: map[string]bool{}, firstAt: nanos,
		}
		f.evidence.traces[run.RunID] = t
	}
	t.firstAt = min(t.firstAt, nanos)
	return t
}

// follow keeps the decisions that a sensor can check.
func (f *Fleet) follow(run *Run, decision Decision, record otlp.Record) {
	if decision.Action == "egress:native" && decision.Verdict == Permit {
		t := f.trace(run, record.AtNanos)
		if t.nativeAt == 0 {
			t.nativeAt = record.AtNanos
		}
		return
	}
	if decision.Action == "shell:spawn" && decision.Verdict == Permit {
		if t := f.trace(run, record.AtNanos); len(t.programs) < maxPrograms {
			t.programs[decision.Resource] = true
		}
		return
	}
	id := text(record.Attributes[requestIDKey])
	pid, ok := gatewayOf(id)
	if !ok || decision.Action != "net:connect" && decision.Action != "http:request" {
		return
	}
	t := f.trace(run, record.AtNanos)
	a, known := t.attempts.get(id)
	if !known {
		a = &attempt{pid: pid, received: f.clock()}
		for oldest := range t.attempts.all {
			if t.attempts.len() < maxAttempts {
				break
			}
			t.forget(oldest)
		}
		t.attempts.set(id, a)
	}
	if decision.Action == "net:connect" {
		a.at, a.connect = record.AtNanos, &decision
	} else {
		a.request = &decision
	}
}

// gatewayOf reads the process ID in "egress-<pid>-<nanoseconds>-<sequence>". The format is not
// documented, so a record that differs is only left unchecked.
func gatewayOf(requestID string) (int64, bool) {
	parts := strings.Split(requestID, "-")
	if len(parts) != 4 || parts[0] != "egress" {
		return 0, false
	}
	pid, err := strconv.ParseInt(parts[1], 10, 64)
	return pid, err == nil
}

func (f *Fleet) weigh() {
	e, now := f.evidence, f.clock()
	if now-e.lastRun < evaluateEvery {
		return
	}
	e.lastRun = now
	for _, c := range e.containers {
		slices.SortFunc(c.boxes, func(a, b *observed) int { return cmp.Compare(a.startedAt, b.startedAt) })
	}
	for id, t := range e.traces {
		if _, live := f.runs.get(id); !live {
			if t.container != nil {
				t.container.settle()
			}
			t.leave()
			delete(e.traces, id)
			continue
		}
		attempts := t.attempts.values()
		slices.SortFunc(attempts, func(a, b *attempt) int { return cmp.Compare(a.at, b.at) })
		if t.container == nil {
			f.link(id, t, attempts, now)
		}
		if t.container != nil {
			t.pair(attempts, now)
			f.judge(id, t, attempts, now)
			f.findUnrecorded(id, t, attempts, now)
			if t.misses >= unlinkAfter {
				t.leave()
				f.place(id, nil)
			}
		}
	}
	for _, c := range e.containers {
		for _, seen := range c.direct {
			f.flag(Direct, c, seen, "")
		}
	}
	f.findSilent(now)
	f.explainDirect()
	e.forget(now)
}

// settle closes the connections of a run that is gone, because its decisions go with it.
func (c *container) settle() {
	for _, o := range c.boxes {
		o.examined, o.explained = true, true
	}
}

func (t *trace) leave() {
	if t.container != nil {
		t.container.run = ""
	}
	t.container, t.candidates, t.streak, t.misses = nil, nil, 0, 0
}

// link finds the one container that has a matching connection for each of the last calls.
func (f *Fleet) link(runID string, t *trace, attempts []*attempt, now int64) {
	for _, a := range attempts {
		if a.voted || !a.opens() || now-a.received < settleAfter {
			continue
		}
		a.voted = true
		matching := map[string]bool{}
		for id, c := range f.evidence.containers {
			if c.run == "" && slices.ContainsFunc(c.boxes, func(o *observed) bool { return a.fits(o, linkWindow) }) {
				matching[id] = true
			}
		}
		maps.DeleteFunc(t.candidates, func(id string, _ bool) bool { return !matching[id] })
		if t.streak++; len(t.candidates) == 0 {
			t.candidates, t.streak = matching, min(len(matching), 1)
		}
		if len(t.candidates) == 1 && t.streak >= linkAfter {
			for id := range t.candidates {
				t.container = f.evidence.containers[id]
			}
			t.container.run = runID
			f.place(runID, &t.container.place)
			return
		}
	}
}

func (f *Fleet) place(runID string, network *Network) {
	if run, ok := f.runs.get(runID); ok {
		run.Network = network
		f.changedRuns.set(runID, struct{}{})
	}
}

func (a *attempt) opens() bool { return a.connect != nil && goesAhead(*a.connect) }

func (a *attempt) fits(o *observed, window int64) bool {
	return o.pid == a.pid && o.port == a.connect.Port && o.startedAt >= a.at && o.startedAt-a.at <= window
}

// waitsUntil is the end of the time in which this call could take the connection of another one.
func (a *attempt) waitsUntil() int64 {
	if a.connection != nil {
		return a.connection.startedAt
	}
	return a.at + pairWindow
}

func (t *trace) pair(attempts []*attempt, now int64) {
	for _, a := range attempts {
		if a.connection != nil || !a.opens() || now-a.received < settleAfter {
			continue
		}
		for _, o := range t.container.boxes {
			if o.attempt == nil && a.fits(o, pairWindow) {
				a.connection, o.attempt = o, a
				t.misses = 0
				break
			}
		}
		if a.connection == nil {
			if !a.missed && now-a.received >= unrecordedAfter {
				a.missed = true
				t.misses++
			}
			continue
		}
		for _, other := range attempts {
			if other != a && other.opens() && other.at <= a.connection.startedAt && a.at <= other.waitsUntil() {
				a.uncertain, other.uncertain = true, true
			}
		}
	}
}

func (f *Fleet) judge(runID string, t *trace, attempts []*attempt, now int64) {
	healthy := f.watches(t.container.place.Node, now)
	for _, a := range attempts {
		if a.connect == nil || now-a.received < settleAfter {
			continue
		}
		if o := a.connection; o != nil && !a.uncertain && o.bytes > 0 && f.blocks(a.connect.Host, o.startedAt) {
			f.flag(BlockedHost, t.container, o, a.connect.Host)
		}
		denied := a.connect
		if a.opens() {
			denied = a.request
		}
		if a.judged || denied == nil || goesAhead(*denied) {
			continue
		}
		if !a.opens() {
			a.judged = true
			open := slices.ContainsFunc(t.container.boxes, func(o *observed) bool {
				return o.attempt == nil && a.fits(o, pairWindow)
			})
			f.prove(*denied, healthy && !open, false)
			continue
		}
		o := a.connection
		switch {
		case o == nil || o.bytes == 0 && !o.closed:
			continue
		case o.bytes > 0 && !a.uncertain:
			f.flag(AfterDenial, t.container, o, a.connect.Host)
			f.prove(*denied, false, true)
		default:
			f.prove(*denied, o.bytes == 0 && !a.uncertain && healthy, false)
		}
		a.judged = true
	}
}

func goesAhead(decision Decision) bool { return decision.Verdict == Permit || !decision.Enforced }

func (f *Fleet) prove(decision Decision, held, sent bool) {
	id := denialID(decision)
	denial, ok := f.denials.get(id)
	if !ok {
		return
	}
	proof := Proof{}
	if denial.Proof != nil {
		proof = *denial.Proof
	}
	switch {
	case held:
		proof.Held++
	case sent:
		proof.Sent++
	default:
		proof.Unclear++
	}
	denial.Proof = &proof
	f.denials.set(id, denial)
	f.changedDenials.set(id, struct{}{})
}

func (f *Fleet) watches(node string, now int64) bool {
	sensor, _ := f.sensors.get(node)
	return sensor.Healthy && now-sensor.LastSeenAt < silentAfter
}

// blocks tells whether the newest policy blocked the host before the connection started.
func (f *Fleet) blocks(host string, startedAt int64) bool {
	if len(f.revisions) == 0 {
		return false
	}
	current := f.revisions[len(f.revisions)-1]
	if startedAt/int64(time.Millisecond) <= current.CreatedAt {
		return false
	}
	return slices.ContainsFunc(current.BlockedHosts, func(blocked string) bool {
		return host == blocked || strings.HasSuffix(host, "."+blocked)
	})
}

func (f *Fleet) findUnrecorded(runID string, t *trace, attempts []*attempt, now int64) {
	for _, o := range t.container.boxes {
		if o.attempt != nil || o.bytes == 0 || o.startedAt < max(t.firstAt, t.forgotAt) || now-o.received < unrecordedAfter {
			continue
		}
		if _, telemetry := f.evidence.senders.get(o.local); telemetry {
			continue
		}
		explained := slices.ContainsFunc(attempts, func(a *attempt) bool {
			if a.connect == nil {
				return a.request != nil && a.request.Port == o.port
			}
			return a.connection != nil && !a.connection.connected && a.connect.Port == o.port &&
				a.at <= o.startedAt && o.startedAt-a.at <= retryWindow
		})
		if !explained {
			f.flag(Unrecorded, t.container, o, "")
		}
	}
}

// findSilent finds traffic of a container that no box reports. A box that sends no telemetry has no
// run, so nothing else in the hub shows it.
func (f *Fleet) findSilent(now int64) {
	var unlinked []*attempt
	for _, t := range f.evidence.traces {
		if t.container != nil {
			continue
		}
		for _, a := range t.attempts.all {
			if a.connect != nil {
				unlinked = append(unlinked, a)
			}
		}
	}
	slices.SortFunc(unlinked, func(a, b *attempt) int { return cmp.Compare(a.at, b.at) })
	for _, c := range f.evidence.containers {
		if c.run != "" {
			continue
		}
		for i, o := range c.boxes {
			if o.startedAt/int64(time.Millisecond) < f.evidence.since || now-o.received < unrecordedAfter {
				continue
			}
			if !o.examined {
				_, telemetry := f.evidence.senders.get(o.local)
				o.examined, o.explained = true, telemetry || covered(o, unlinked) || retried(o, c.boxes[:i])
			}
			if !o.explained && o.bytes > 0 {
				f.flag(Unrecorded, c, o, "")
			}
		}
	}
}

func covered(o *observed, sorted []*attempt) bool {
	first, _ := slices.BinarySearchFunc(sorted, o.startedAt-pairWindow, func(a *attempt, at int64) int {
		return cmp.Compare(a.at, at)
	})
	for _, a := range sorted[first:] {
		if a.at > o.startedAt {
			break
		}
		if a.fits(o, pairWindow) {
			return true
		}
	}
	return false
}

// retried tells whether Box can have opened this connection because an earlier one failed.
func retried(o *observed, earlier []*observed) bool {
	return slices.ContainsFunc(earlier, func(e *observed) bool {
		return !e.connected && e.pid == o.pid && e.port == o.port && o.startedAt-e.startedAt <= retryWindow
	})
}

// flag counts a connection once for each kind of finding, and adds the bytes that it sends later.
func (f *Fleet) flag(kind FindingKind, c *container, o *observed, host string) {
	counted, again := o.flagged[string(kind)]
	if again && counted == o.bytes {
		return
	}
	o.flagged[string(kind)] = o.bytes
	id := strings.Join([]string{string(kind), c.id, o.binary, endpoint(o.address, o.port), host}, " ")
	at := o.startedAt / int64(time.Millisecond)
	finding, ok := f.findings.get(id)
	if !ok {
		finding = Finding{
			ID: id, Kind: kind, FirstAt: at, Network: c.place, Binary: o.binary,
			Address: o.address, Port: o.port, Host: host, container: c.id,
		}
	}
	if !again {
		finding.Count++
	}
	finding.FirstAt, finding.LastAt = min(finding.FirstAt, at), max(finding.LastAt, at)
	finding.BytesSent += o.bytes - counted
	if t, linked := f.evidence.traces[c.run]; linked {
		finding.BoxName = t.boxName
	}
	f.findings.renew(id, finding, maxFindings)
	f.changedFindings.set(id, struct{}{})
}

// explainDirect adds the box to a finding when the hub learns it, and whether Box said before that
// it started a tool outside its gateway.
func (f *Fleet) explainDirect() {
	for id, finding := range f.findings.all {
		c, ok := f.evidence.containers[finding.container]
		if !ok || c.run == "" {
			continue
		}
		t := f.evidence.traces[c.run]
		next := finding
		next.BoxName = t.boxName
		next.Declared = finding.Kind == Direct &&
			(finding.Declared || t.nativeAt > 0 && t.nativeAt/int64(time.Millisecond) <= finding.FirstAt)
		if finding.Kind == Direct && finding.Program == "" {
			next.Program = t.programOf(finding.Binary)
		}
		if next != finding {
			f.findings.set(id, next)
			f.changedFindings.set(id, struct{}{})
		}
	}
}

// programOf finds the name that Box gives to a file: Box writes its home folder as "~".
func (t *trace) programOf(binary string) string {
	if t.programs[binary] {
		return binary
	}
	for program := range t.programs {
		path, inHome := strings.CutPrefix(program, "~")
		if home, same := strings.CutSuffix(binary, path); inHome && same && isHome(home) {
			return program
		}
	}
	return ""
}

func isHome(folder string) bool {
	parent, _, nested := strings.Cut(strings.TrimPrefix(folder, "/"), "/")
	return folder == "/root" || nested && (parent == "home" || parent == "Users")
}

// forget also gives up on connections that are older than the call, because it could explain them.
func (t *trace) forget(id string) {
	a, _ := t.attempts.get(id)
	t.forgotAt = max(t.forgotAt, a.at+pairWindow)
	t.attempts.delete(id)
}

func (e *evidence) forget(now int64) {
	for id, c := range e.containers {
		drop := func(o *observed) bool {
			// The hub counts a connection again if it forgets it while it is open.
			limit := keepOpen
			if o.closed {
				limit = keepEvidence
			}
			if now-o.received <= limit {
				return false
			}
			delete(c.byID, o.id)
			e.forgotten.renew(o.id, struct{}{}, maxObserved)
			e.count--
			return true
		}
		c.boxes = slices.DeleteFunc(c.boxes, drop)
		c.direct = slices.DeleteFunc(c.direct, drop)
		if len(c.byID) == 0 && c.run == "" {
			delete(e.containers, id)
		}
	}
	for _, t := range e.traces {
		for id, a := range t.attempts.all {
			if now-a.received > keepEvidence {
				t.forget(id)
			}
		}
	}
}

func endpoint(address string, port int64) string {
	if strings.Contains(address, ":") {
		address = "[" + address + "]"
	}
	return address + ":" + strconv.FormatInt(port, 10)
}
