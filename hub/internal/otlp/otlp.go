// Package otlp turns OTLP log and trace requests into flat records.
package otlp

import (
	"go.opentelemetry.io/collector/pdata/pcommon"
	"go.opentelemetry.io/collector/pdata/plog"
	"go.opentelemetry.io/collector/pdata/ptrace"
)

type Signal string

const (
	Logs   Signal = "logs"
	Traces Signal = "traces"
)

type Attributes = map[string]any

// Record is one log record or span, with its resource and scope folded in.
type Record struct {
	Resource   Attributes
	Scope      string
	TraceID    string
	SpanID     string
	At         int64
	AtNanos    int64
	Attributes Attributes
}

func DecodeProtobuf(signal Signal, body []byte) ([]Record, error) {
	if signal == Logs {
		logs, err := new(plog.ProtoUnmarshaler).UnmarshalLogs(body)
		if err != nil {
			return nil, err
		}
		return fromLogs(logs), nil
	}
	traces, err := new(ptrace.ProtoUnmarshaler).UnmarshalTraces(body)
	if err != nil {
		return nil, err
	}
	return fromTraces(traces), nil
}

func DecodeJSON(signal Signal, body []byte) ([]Record, error) {
	if signal == Logs {
		logs, err := new(plog.JSONUnmarshaler).UnmarshalLogs(body)
		if err != nil {
			return nil, err
		}
		return fromLogs(logs), nil
	}
	traces, err := new(ptrace.JSONUnmarshaler).UnmarshalTraces(body)
	if err != nil {
		return nil, err
	}
	return fromTraces(traces), nil
}

func fromLogs(logs plog.Logs) []Record {
	var records []Record
	for _, group := range logs.ResourceLogs().All() {
		resource := group.Resource().Attributes().AsRaw()
		for _, scoped := range group.ScopeLogs().All() {
			for _, log := range scoped.LogRecords().All() {
				records = append(records, Record{
					Resource:   resource,
					Scope:      scoped.Scope().Name(),
					TraceID:    log.TraceID().String(),
					SpanID:     log.SpanID().String(),
					At:         millis(log.Timestamp()),
					AtNanos:    int64(log.Timestamp()),
					Attributes: log.Attributes().AsRaw(),
				})
			}
		}
	}
	return records
}

func fromTraces(traces ptrace.Traces) []Record {
	var records []Record
	for _, group := range traces.ResourceSpans().All() {
		resource := group.Resource().Attributes().AsRaw()
		for _, scoped := range group.ScopeSpans().All() {
			for _, span := range scoped.Spans().All() {
				records = append(records, Record{
					Resource:   resource,
					Scope:      scoped.Scope().Name(),
					TraceID:    span.TraceID().String(),
					SpanID:     span.SpanID().String(),
					At:         millis(span.StartTimestamp()),
					AtNanos:    int64(span.StartTimestamp()),
					Attributes: span.Attributes().AsRaw(),
				})
			}
		}
	}
	return records
}

func millis(at pcommon.Timestamp) int64 {
	return int64(at / 1_000_000)
}
