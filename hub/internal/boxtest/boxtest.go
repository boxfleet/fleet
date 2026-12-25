// Package boxtest builds the telemetry that a Strands Box sends, for tests.
package boxtest

import (
	"crypto/rand"
	"os"
	"strings"
	"testing"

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
	attributes map[string]any
}

type Box struct {
	Name   string
	Run    string
	Source string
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

func newRecord(scope string, attributes, extra map[string]any) Record {
	for key, value := range extra {
		attributes[key] = value
		if value == nil {
			delete(attributes, key)
		}
	}
	record := Record{scope: scope, attributes: attributes}
	_, _ = rand.Read(record.trace[:])
	_, _ = rand.Read(record.span[:])
	return record
}

func (r Record) ID() string { return r.trace.String() + ":" + r.span.String() }

func (b Box) describe(resource pcommon.Resource) {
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
		log.SetTimestamp(pcommon.Timestamp(At * 1_000_000))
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
		span.SetStartTimestamp(pcommon.Timestamp(At * 1_000_000))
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

// Line is one request that a real Box v0.4.1 sent.
type Line struct {
	Signal otlp.Signal
	Body   []byte
}

// RealBox reads the recorded requests. The path is relative to the package under test.
func RealBox(t testing.TB) []Line {
	content, err := os.ReadFile("../../../tests/fixtures/real-box-v0.4.1.jsonl")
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
