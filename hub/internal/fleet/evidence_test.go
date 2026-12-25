package fleet_test

import (
	"fmt"
	"maps"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"strands-fleet/hub/internal/boxtest"
	"strands-fleet/hub/internal/fleet"
	"strands-fleet/hub/internal/otlp"
	"strands-fleet/hub/internal/policy"
)

var (
	sensor = boxtest.Box{Node: "node-1"}
	pod    = fleet.Network{Node: "node-1", Namespace: "boxes", Pod: "checkout-0"}
)

// call is one outbound call of a box. Box makes its connection 30 microseconds after the decision.
type call struct {
	at      time.Duration
	host    string
	verdict string // of the request
	bytes   int
	extra   map[string]any // of the connection
}

func (c call) requestID() string { return fmt.Sprintf("egress-7-1-%d", c.at.Nanoseconds()) }

func (c call) decisions() []boxtest.Record {
	common := map[string]any{"strands.box.request.id": c.requestID(), "server.address": c.host}
	connect := maps.Clone(common)
	connect["strands.box.policy.action"], connect["http.request.method"] = "net:connect", nil
	request := maps.Clone(common)
	request["strands.box.policy.verdict"] = c.verdict
	return []boxtest.Record{boxtest.Request(connect).After(c.at), boxtest.Request(request).After(c.at + time.Millisecond)}
}

func (c call) connection() boxtest.Record {
	extra := map[string]any{
		"box_sensor.connection.started_at": startedAt(c.at + 30*time.Microsecond),
		"box_sensor.connection.bytes_sent": c.bytes,
	}
	maps.Copy(extra, c.extra)
	return boxtest.Connection("c-"+c.requestID(), extra)
}

func startedAt(at time.Duration) int64 { return boxtest.At*1_000_000 + at.Nanoseconds() }

// linked returns a fleet that already knows the pod of the box from three calls.
func linked(t *testing.T, healthy bool) (*fleet.Fleet, *clock) {
	f, c := newFleet()
	f.Ingest(sensor.Records(t, boxtest.Health(map[string]any{"box_sensor.health.healthy": healthy})))
	for i := range 3 {
		send(t, f, call{at: time.Duration(i) * time.Second, host: "github.com", verdict: "permit", bytes: 100})
	}
	c.advance(6 * time.Second)
	f.TakeDelta()
	require.Equal(t, &pod, f.Snapshot().Runs[0].Network)
	return f, c
}

func send(t *testing.T, f *fleet.Fleet, calls ...call) {
	for _, one := range calls {
		f.Ingest(checkout.Records(t, one.decisions()...))
		f.Ingest(sensor.Records(t, one.connection()))
	}
}

func settle(f *fleet.Fleet, c *clock) fleet.Snapshot {
	for range 5 {
		c.advance(5 * time.Second)
		f.TakeDelta()
	}
	return f.Snapshot()
}

func finding(kind fleet.FindingKind, at time.Duration, bytes int64, host string) fleet.Finding {
	id := fmt.Sprintf("%s containerd://aa /opt/box/box 192.0.2.1:443 %s", kind, host)
	ms := boxtest.At + at.Milliseconds()
	return fleet.Finding{
		ID: id, Kind: kind, FirstAt: ms, LastAt: ms, Count: 1, BytesSent: bytes, Network: pod,
		BoxName: "web-checkout", Binary: "/opt/box/box", Address: "192.0.2.1", Port: 443, Host: host,
	}
}

func withoutInternals(findings []fleet.Finding) []fleet.Finding {
	public := []fleet.Finding{}
	for _, f := range findings {
		public = append(public, fleet.Finding{
			ID: f.ID, Kind: f.Kind, FirstAt: f.FirstAt, LastAt: f.LastAt, Count: f.Count, BytesSent: f.BytesSent,
			Network: f.Network, BoxName: f.BoxName, Binary: f.Binary, Address: f.Address, Port: f.Port,
			Host: f.Host, Declared: f.Declared, Program: f.Program,
		})
	}
	return public
}

func TestFindsWhatBoxDoesNotReport(t *testing.T) {
	const at = 10 * time.Second
	denied := call{at: at, host: "evil.test", verdict: "deny"}
	leaked := denied
	leaked.bytes = 70
	open := denied
	open.extra = map[string]any{"box_sensor.connection.state": "open"}
	second := call{at: at + 10*time.Microsecond, host: "github.com", verdict: "permit", bytes: 100}
	unrecorded := func(extra map[string]any) func(*testing.T, *fleet.Fleet) {
		return func(t *testing.T, f *fleet.Fleet) {
			attributes := map[string]any{
				"box_sensor.connection.started_at": startedAt(at),
				"box_sensor.connection.bytes_sent": 50,
			}
			maps.Copy(attributes, extra)
			f.Ingest(sensor.Records(t, boxtest.Connection("x", attributes)))
		}
	}
	sends := func(calls ...call) func(*testing.T, *fleet.Fleet) {
		return func(t *testing.T, f *fleet.Fleet) { send(t, f, calls...) }
	}
	cases := []struct {
		name      string
		unhealthy bool
		act       func(*testing.T, *fleet.Fleet)
		findings  []fleet.Finding
		proof     *fleet.Proof
	}{
		{"a denial that held", false, sends(denied), nil, &fleet.Proof{Held: 1}},
		{"a denial that a faulty sensor saw", true, sends(denied), nil, &fleet.Proof{Unclear: 1}},
		{"a denial with an open connection", false, sends(open), nil, nil},
		{
			"data after a denial", false, sends(leaked),
			[]fleet.Finding{finding(fleet.AfterDenial, at, 70, "evil.test")}, &fleet.Proof{Sent: 1},
		},
		{"data that can belong to another call", false, sends(leaked, second), nil, &fleet.Proof{Unclear: 1}},
		{
			"traffic with no decision", false, unrecorded(nil),
			[]fleet.Finding{finding(fleet.Unrecorded, at, 50, "")}, nil,
		},
		{"a connection with no data", false, unrecorded(map[string]any{"box_sensor.connection.bytes_sent": 0}), nil, nil},
		{
			"telemetry", false, func(t *testing.T, f *fleet.Fleet) {
				f.Sent("10.0.0.5:40000")
				unrecorded(nil)(t, f)
			}, nil, nil,
		},
		{
			"a second address of the same host", false, func(t *testing.T, f *fleet.Fleet) {
				refused := call{at: at - time.Second, host: "github.com", verdict: "permit"}
				refused.extra = map[string]any{"box_sensor.connection.connected": false}
				send(t, f, refused)
				unrecorded(nil)(t, f)
			}, nil, nil,
		},
		{
			"a record that an agent sent through Box", false, func(t *testing.T, f *fleet.Fleet) {
				agent := boxtest.Box{Name: "web-checkout", Run: "run-1", Source: "agent"}
				f.Ingest(agent.Records(t, boxtest.Connection("x", map[string]any{
					"box_sensor.connection.role": "direct", "box_sensor.connection.bytes_sent": 50,
				})))
			}, nil, nil,
		},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			f, now := linked(t, !c.unhealthy)
			c.act(t, f)
			snapshot := settle(f, now)
			want := c.findings
			if want == nil {
				want = []fleet.Finding{}
			}
			assert.Equal(t, want, withoutInternals(snapshot.Findings))
			var proof *fleet.Proof
			for _, denial := range snapshot.Denials {
				proof = denial.Proof
			}
			assert.Equal(t, c.proof, proof)
		})
	}
}

func TestFindsTrafficToAHostThatTheNewestPolicyBlocks(t *testing.T) {
	f, c := linked(t, true)
	f.Publish(policy.Revision{Rev: 2, BlockedHosts: []string{"late.test"}, CreatedAt: boxtest.At + 20_000})
	send(t, f,
		call{at: 19 * time.Second, host: "late.test", verdict: "permit", bytes: 10},
		call{at: 21 * time.Second, host: "api.late.test", verdict: "permit", bytes: 30},
		call{at: 22 * time.Second, host: "notlate.test", verdict: "permit", bytes: 40},
	)
	assert.Equal(t,
		[]fleet.Finding{finding(fleet.BlockedHost, 21*time.Second, 30, "api.late.test")},
		withoutInternals(settle(f, c).Findings))
}

func TestCountsRepeatedAndGrowingConnectionsOnce(t *testing.T) {
	f, c := newFleet()
	direct := func(id string, bytes int, state string) boxtest.Record {
		return boxtest.Connection(id, map[string]any{
			"box_sensor.connection.role": "direct", "process.executable.path": "/usr/bin/nc",
			"box_sensor.connection.started_at": startedAt(0),
			"box_sensor.connection.bytes_sent": bytes, "box_sensor.connection.state": state,
		})
	}
	for _, record := range []boxtest.Record{
		direct("a", 10, "open"), direct("a", 25, "open"), direct("a", 25, "open"), direct("b", 5, "closed"),
		direct("a", 40, "closed"), direct("a", 10, "open"),
	} {
		f.Ingest(sensor.Records(t, record))
		c.advance(time.Hour / 2)
		f.TakeDelta()
	}
	assert.Equal(t, []fleet.Finding{{
		ID:   "direct containerd://aa /usr/bin/nc 192.0.2.1:443 ",
		Kind: fleet.Direct, FirstAt: boxtest.At, LastAt: boxtest.At, Count: 2, BytesSent: 45,
		Network: pod, Binary: "/usr/bin/nc", Address: "192.0.2.1", Port: 443,
	}}, withoutInternals(f.Snapshot().Findings))
}

func TestNamesAProgramOnlyWhenBoxStartedIt(t *testing.T) {
	cases := []struct{ name, started, binary, want string }{
		{"the same file", "/opt/tool", "/opt/tool", "/opt/tool"},
		{"a file in the home folder", "~/bin/tool", "/home/agent/bin/tool", "~/bin/tool"},
		{"a file of root", "~/bin/tool", "/root/bin/tool", "~/bin/tool"},
		{"a system file with the same ending", "~/bin/tool", "/usr/bin/tool", ""},
		{"another file", "/opt/tool", "/opt/other", ""},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			f, c := linked(t, true)
			f.Ingest(checkout.Records(t, boxtest.Request(map[string]any{
				"strands.box.policy.action": "shell:spawn", "strands.box.policy.resource": tc.started,
				"server.address": nil, "http.request.method": nil,
			}).After(9*time.Second)))
			f.Ingest(sensor.Records(t, boxtest.Connection("d", map[string]any{
				"box_sensor.connection.role": "direct", "process.executable.path": tc.binary,
				"box_sensor.connection.started_at": startedAt(10 * time.Second), "box_sensor.connection.bytes_sent": 9,
			})))
			want := finding(fleet.Direct, 10*time.Second, 9, "")
			want.ID, want.Binary, want.Program = "direct containerd://aa "+tc.binary+" 192.0.2.1:443 ", tc.binary, tc.want
			assert.Equal(t, []fleet.Finding{want}, withoutInternals(settle(f, c).Findings))
		})
	}
}

func TestAcceptsOldRecordsAgainAfterASensorRestart(t *testing.T) {
	f, c := linked(t, true)
	denied := call{at: 10 * time.Second, host: "evil.test", verdict: "deny"}
	allowed := call{at: 11 * time.Second, host: "github.com", verdict: "permit", bytes: 100}
	send(t, f, denied, allowed)
	want := settle(f, c)
	c.advance(time.Hour)
	f.TakeDelta()

	f.Ingest(sensor.Records(t, denied.connection(), allowed.connection()))
	got := settle(f, c)
	assert.Equal(t, want.Findings, got.Findings)
	assert.Equal(t, want.Denials, got.Denials)
}

func TestFindsABoxThatReportsNothing(t *testing.T) {
	cases := []struct {
		name string
		act  func(*fleet.Fleet)
		want int
	}{
		{"no telemetry", func(*fleet.Fleet) {}, 1},
		{"a decision of a box with no known pod", func(f *fleet.Fleet) {
			f.Ingest(checkout.Records(t, call{host: "github.com", verdict: "permit"}.decisions()...))
		}, 0},
		{"telemetry only", func(f *fleet.Fleet) { f.Sent("10.0.0.5:40000") }, 0},
		{"a failed connection just before", func(f *fleet.Fleet) {
			failed := call{at: -time.Second, extra: map[string]any{"box_sensor.connection.connected": false}}
			f.Ingest(sensor.Records(t, failed.connection()))
		}, 0},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			f, now := newFleet()
			f.Ingest(sensor.Records(t, call{bytes: 50}.connection()))
			c.act(f)
			want := []fleet.Finding{}
			if c.want == 1 {
				one := finding(fleet.Unrecorded, 0, 50, "")
				one.BoxName = ""
				want = append(want, one)
			}
			assert.Equal(t, want, withoutInternals(settle(f, now).Findings))
		})
	}
}

func TestABoxThatEndsLeavesNoFinding(t *testing.T) {
	f, c := linked(t, true)
	settle(f, c)
	f.Ingest(checkout.Records(t, boxtest.Control("box_stopped", nil)))
	for range 4 {
		settle(f, c)
	}
	s := f.Snapshot()
	assert.Equal(t, []any{[]fleet.Run{}, []fleet.Finding{}}, []any{s.Runs, withoutInternals(s.Findings)})

	const later = 5 * time.Minute
	f.Ingest(sensor.Records(t, call{at: later, bytes: 100}.connection()))
	unknown := finding(fleet.Unrecorded, later, 100, "")
	unknown.BoxName = ""
	assert.Equal(t, []fleet.Finding{unknown}, withoutInternals(settle(f, c).Findings))
}

func TestIgnoresConnectionsFromBeforeTheHubStarted(t *testing.T) {
	c := &clock{boxtest.At + 1}
	f := fleet.New(c.read)
	f.Ingest(sensor.Records(t, call{bytes: 50}.connection()))
	assert.Equal(t, []fleet.Finding{}, settle(f, c).Findings)
}

func TestDoesNotGuessThePodOfABox(t *testing.T) {
	f, c := newFleet()
	for i := range 5 {
		one := call{at: time.Duration(i) * time.Second, host: "github.com", verdict: "permit", bytes: 100}
		send(t, f, one)
		twin := one
		twin.extra = map[string]any{
			"box_sensor.connection.id": "twin-" + one.requestID(), "container.id": "containerd://bb", "k8s.pod.name": "other-0",
		}
		f.Ingest(sensor.Records(t, twin.connection()))
	}
	snapshot := settle(f, c)
	assert.Nil(t, snapshot.Runs[0].Network)
	assert.Equal(t, []fleet.Finding{}, snapshot.Findings)
}

func TestReportsTheHealthOfASensor(t *testing.T) {
	f, _ := newFleet()
	f.Ingest(sensor.Records(t, boxtest.Health(nil)))
	f.Ingest(sensor.Records(t, boxtest.Health(map[string]any{
		"box_sensor.health.healthy": false, "box_sensor.health.problems": []any{"Tetragon stopped."},
		"box_sensor.health.connections_unseen": 3,
	})))
	assert.Equal(t, []fleet.Sensor{{
		Node: "node-1", Problems: []string{"Tetragon stopped."}, Unseen: 3, LastSeenAt: start,
	}}, f.Snapshot().Sensors)
}

func TestChecksARealBoxWithARealSensor(t *testing.T) {
	f, c := newFleet()
	for _, line := range boxtest.RealSensor(t) {
		records, err := otlp.DecodeJSON(line.Signal, line.Body)
		require.NoError(t, err)
		f.Ingest(records)
	}
	snapshot := settle(f, c)

	network := fleet.Network{Node: "box-sensor-control-plane", Namespace: "boxes", Pod: "box-0"}
	require.Len(t, snapshot.Runs, 1)
	assert.Equal(t, &network, snapshot.Runs[0].Network)
	require.Len(t, snapshot.Findings, 1)
	assert.Equal(t, []fleet.Finding{{
		ID: snapshot.Findings[0].ID, Kind: fleet.Direct, FirstAt: 1798194738272, LastAt: 1798194738272,
		Count: 1, BytesSent: 1795, Network: network, BoxName: snapshot.Runs[0].BoxName,
		Binary: "/opt/fixture/direct-client", Address: "10.96.78.35", Port: 18443, Declared: true,
		Program: "/opt/fixture/direct-client",
	}}, withoutInternals(snapshot.Findings))
	proofs := map[string]fleet.Proof{}
	for _, denial := range snapshot.Denials {
		require.NotNil(t, denial.Proof)
		proofs[denial.Latest.Action+" "+denial.Latest.Host] = *denial.Proof
	}
	assert.Equal(t, map[string]fleet.Proof{
		"net:connect other.test":   {Held: 1},
		"http:request server.test": {Held: 6},
	}, proofs)
}
