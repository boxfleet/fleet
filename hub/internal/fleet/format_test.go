package fleet

import (
	"encoding/json"
	"os"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestReadsOnlyNamesThatBoxDefines(t *testing.T) {
	attributes := []string{
		actionKey, categoryKey, resourceKey, verdictKey, causeKey, enforcedKey, ruleKey, reasonKey,
		descriptionKey, wouldDenyKey, hostKey, portKey, methodKey, fileKey, commandKey, commandArgsKey,
		operationKey, outcomeKey, subjectKey, enforcementKey, controlReasonKey,
	}
	operations := []string{boxStarted, workloadStarted, boxStopped, policyInstalled, policyRefused}

	for _, box := range []struct {
		ref           string
		reportsDigest bool
	}{{"5da8a80", true}, {"v0.4.1", false}} {
		t.Run(box.ref, func(t *testing.T) {
			content, err := os.ReadFile("../../../tests/fixtures/box-format-" + box.ref + ".json")
			require.NoError(t, err)
			var format struct{ Attributes, Operations, Scopes []string }
			require.NoError(t, json.Unmarshal(content, &format))

			assert.Subset(t, format.Attributes, attributes)
			assert.Subset(t, format.Operations, operations)
			assert.Subset(t, format.Scopes, []string{policyScope, controlScope})
			if box.reportsDigest {
				assert.Contains(t, format.Attributes, digestKey)
			} else {
				assert.NotContains(t, format.Attributes, digestKey)
			}
		})
	}
}
