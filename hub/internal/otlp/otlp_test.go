package otlp

import (
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestReadsALineOfBoxFileTarget(t *testing.T) {
	line := `{"resourceLogs":[{
		"resource":{"attributes":[{"key":"strands.box.source","value":{"stringValue":"box"}}]},
		"scopeLogs":[{"scope":{"name":"strands-box.policy"},"logRecords":[{
			"timeUnixNano":"1766610000123456789",
			"traceId":"0AF7651916CD43DD8448EB211C80319C",
			"spanId":"b7ad6b7169203331",
			"attributes":[
				{"key":"server.port","value":{"intValue":"443"}},
				{"key":"strands.box.policy.enforced","value":{"boolValue":false}},
				{"key":"strands.box.policy.determining.ids","value":{"arrayValue":{"values":[{"stringValue":"a"}]}}}
			]}]}]}]}`
	records, err := DecodeJSON(Logs, []byte(line))
	require.NoError(t, err)
	assert.Equal(t, []Record{{
		Resource: Attributes{"strands.box.source": "box"},
		Scope:    "strands-box.policy",
		TraceID:  "0af7651916cd43dd8448eb211c80319c",
		SpanID:   "b7ad6b7169203331",
		At:       1766610000123,
		AtNanos:  1766610000123456789,
		Attributes: Attributes{
			"server.port":                        int64(443),
			"strands.box.policy.enforced":        false,
			"strands.box.policy.determining.ids": []any{"a"},
		},
	}}, records)
}

func TestRefusesOtherBodies(t *testing.T) {
	for _, signal := range []Signal{Logs, Traces} {
		_, err := DecodeProtobuf(signal, []byte{255, 255, 255})
		assert.Error(t, err)
		for _, body := range []string{"", "{", "[]", `"text"`} {
			_, err := DecodeJSON(signal, []byte(body))
			assert.Error(t, err, "%s %q", signal, body)
		}
	}
}
