// Package boxtest builds the telemetry that a Strands Box sends, for tests.
package boxtest

import (
	"crypto/rand"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
	"go.opentelemetry.io/collector/pdata/pcommon"
	"go.opentelemetry.io/collector/pdata/plog"
	"go.opentelemetry.io/collector/pdata/ptrace"

	"strands-fleet/hub/internal/otlp"
)

// At is the time of every record, in Unix milliseconds.
const At = int64(1_798_156_000_000)

const (
	policyScope  = "strands-box.policy"
	controlScope = "strands-box.control"
)

type Record struct {
	scope      string
	trace      pcommon.TraceID
	span       pcommon.SpanID
	at         int64
	attributes map[string]any
}

type Box struct {
	Name   string
	Run    string
	Source string
	// Node makes this a sensor on that node and not a box.
	Node string
}

func Control(operation string, extra map[string]any) Record {
	return newRecord(controlScope, map[string]any{
		"strands.box.control.operation": operation,
		"strands.box.control.outcome":   "ok",
	}, extra)
}

// Request is the decision on a permitted GET of github.com, with extra on top. A nil value removes
// the attribute.
func Request(extra map[string]any) Record {
	return newRecord(policyScope, map[string]any{
		"strands.box.policy.action":   "http:request",
		"strands.box.policy.category": "http",
		"strands.box.policy.resource": "github.com:443/acme",
		"strands.box.policy.verdict":  "permit",
		"strands.box.policy.cause":    "permitted",
		"strands.box.policy.rule":     "dev",
		"server.address":              "github.com",
		"server.port":                 443,
		"http.request.method":         "GET",
	}, extra)
}

// Connection is a connection that Box made, with extra on top.
func Connection(id string, extra map[string]any) Record {
	return newRecord("box-sensor.network", map[string]any{
		"box_sensor.connection.id":         id,
		"box_sensor.connection.role":       "box",
		"box_sensor.connection.state":      "closed",
		"box_sensor.connection.connected":  true,
		"box_sensor.connection.bytes_sent": 0,
		"box_sensor.process.container_pid": 7,
		"process.executable.path":          "/opt/box/box",
		"network.local.address":            "10.0.0.5",
		"network.local.port":               40000,
		"network.peer.address":             "192.0.2.1",
		"network.peer.port":                443,
		"k8s.namespace.name":               "boxes",
		"k8s.pod.name":                     "checkout-0",
		"container.id":                     "containerd://aa",
	}, extra)
}

func Health(extra map[string]any) Record {
	return newRecord("box-sensor.health", map[string]any{
		"box_sensor.health.healthy":            true,
		"box_sensor.health.problems":           []any{},
		"box_sensor.health.connections_unseen": 0,
	}, extra)
}

func newRecord(scope string, attributes, extra map[string]any) Record {
	for key, value := range extra {
		attributes[key] = value
		if value == nil {
			delete(attributes, key)
		}
	}
	record := Record{scope: scope, attributes: attributes, at: At * 1_000_000}
	_, _ = rand.Read(record.trace[:])
	_, _ = rand.Read(record.span[:])
	return record
}

// After returns the same record with a later time.
func (r Record) After(delay time.Duration) Record {
	r.at = At*1_000_000 + delay.Nanoseconds()
	return r
}

func (r Record) ID() string { return r.trace.String() + ":" + r.span.String() }

func (b Box) describe(resource pcommon.Resource) {
	if b.Node != "" {
		resource.Attributes().PutStr("service.name", "box-sensor")
		resource.Attributes().PutStr("k8s.node.name", b.Node)
		return
	}
	source := b.Source
	if source == "" {
		source = "box"
	}
	attributes := resource.Attributes()
	attributes.PutStr("service.name", "strands-box")
	attributes.PutStr("strands.box.name", b.Name)
	attributes.PutStr("strands.box.source", source)
	attributes.PutStr("strands.box.run.id", b.Run)
}

func (b Box) Logs(t testing.TB, records ...Record) []byte {
	logs := plog.NewLogs()
	group := logs.ResourceLogs().AppendEmpty()
	b.describe(group.Resource())
	for _, record := range records {
		scoped := group.ScopeLogs().AppendEmpty()
		scoped.Scope().SetName(record.scope)
		log := scoped.LogRecords().AppendEmpty()
		log.SetTraceID(record.trace)
		log.SetSpanID(record.span)
		log.SetTimestamp(pcommon.Timestamp(record.at))
		require.NoError(t, log.Attributes().FromRaw(record.attributes))
	}
	body, err := new(plog.ProtoMarshaler).MarshalLogs(logs)
	require.NoError(t, err)
	return body
}

// Traces sends the same records as spans, as Box does.
func (b Box) Traces(t testing.TB, records ...Record) []byte {
	traces := ptrace.NewTraces()
	group := traces.ResourceSpans().AppendEmpty()
	b.describe(group.Resource())
	for _, record := range records {
		scoped := group.ScopeSpans().AppendEmpty()
		scoped.Scope().SetName(record.scope)
		span := scoped.Spans().AppendEmpty()
		span.SetTraceID(record.trace)
		span.SetSpanID(record.span)
		span.SetStartTimestamp(pcommon.Timestamp(record.at))
		require.NoError(t, span.Attributes().FromRaw(record.attributes))
	}
	body, err := new(ptrace.ProtoMarshaler).MarshalTraces(traces)
	require.NoError(t, err)
	return body
}

func (b Box) Records(t testing.TB, records ...Record) []otlp.Record {
	decoded, err := otlp.DecodeProtobuf(otlp.Logs, b.Logs(t, records...))
	require.NoError(t, err)
	return decoded
}

// Line is one recorded request.
type Line struct {
	Signal otlp.Signal
	Body   []byte
}

// RealBox reads what a real Box v0.4.1 sent.
func RealBox(t testing.TB) []Line { return recorded(t, "real-box-v0.4.1.jsonl") }

// RealSensor reads what a real Box and a real sensor sent about one run on Kubernetes.
func RealSensor(t testing.TB) []Line { return recorded(t, "real-box-and-sensor.jsonl") }

// recorded reads a fixture. The path is relative to the package under test.
func recorded(t testing.TB, name string) []Line {
	content, err := os.ReadFile("../../../tests/fixtures/" + name)
	require.NoError(t, err)
	var lines []Line
	for text := range strings.Lines(string(content)) {
		signal := otlp.Traces
		if strings.HasPrefix(text, `{"resourceLogs"`) {
			signal = otlp.Logs
		}
		lines = append(lines, Line{signal, []byte(text)})
	}
	return lines
}
