package main

import (
	"os"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestTheBuiltInPolicyIsTheRepositoryPolicy(t *testing.T) {
	content, err := os.ReadFile("../policy/base.dw")
	require.NoError(t, err)
	assert.Equal(t, string(content), defaultBase, "run `make base.dw` in hub/")
}

func TestParseConfig(t *testing.T) {
	cases := []struct {
		name string
		args []string
		env  map[string]string
		want config
	}{
		{"defaults", nil, nil, config{telemetry: "127.0.0.1:4318", control: "127.0.0.1:4318", data: "data"}},
		{
			"the variables of the first hub", nil,
			map[string]string{"HUB_HOST": "::1", "HUB_PORT": "4400", "HUB_DATA": "/tmp/fleet"},
			config{telemetry: "[::1]:4400", control: "[::1]:4400", data: "/tmp/fleet"},
		},
		{
			"flags over variables",
			[]string{"-control", "127.0.0.1:4319", "-read-only=false"},
			map[string]string{"HUB_TELEMETRY_ADDR": ":4318", "HUB_CONTROL_ADDR": ":1", "HUB_READ_ONLY": "true"},
			config{telemetry: ":4318", control: "127.0.0.1:4319", data: "data"},
		},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			got, err := parseConfig(c.args, func(key string) string { return c.env[key] })
			require.NoError(t, err)
			assert.Equal(t, c.want, got)
		})
	}
	named, err := parseConfig(nil, func(key string) string { return map[string]string{"HUB_BOX_POLICY": "fleet"}[key] })
	require.NoError(t, err)
	assert.Equal(t, "fleet", named.boxPolicy)
	_, err = parseConfig(nil, func(key string) string { return map[string]string{"HUB_READ_ONLY": "maybe"}[key] })
	assert.Error(t, err)
}
