package discovery

import (
	"bufio"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"slices"
	"strings"
	"time"

	"strands-fleet/hub/internal/fleet"
	"strands-fleet/hub/internal/otlp"
	"strands-fleet/hub/internal/policy"
)

const (
	maxLine     = 16 << 20
	maxSnapshot = 64 << 20
	hubTimeout  = 10 * time.Second

	// The hub waits this long for the records of Box and of a sensor to meet.
	settleSteps = 5
	settleStep  = int64(5 * time.Second / time.Millisecond)
)

// Evidence is what boxes and sensors reported.
type Evidence struct {
	Decisions []fleet.Decision
	Findings  []fleet.Finding
	Profiles  []fleet.Profile
	// Revision is the newest policy of the hub, or empty when the evidence comes from a file.
	Revision policy.Revision
	// Files has the policy file that the Box Operator wrote for a box, by the name of the box. It is
	// nil beside no operator, where every box has the newest revision.
	Files map[string]string
	// Policies has every policy of the cluster, or none beside no operator.
	Policies []policy.ClusterPolicy
}

// ReadRecords reads OTLP JSON lines, as Box writes them to a file target.
func ReadRecords(r io.Reader) (Evidence, error) {
	var records []otlp.Record
	lines := bufio.NewScanner(r)
	lines.Buffer(nil, maxLine)
	for number := 1; lines.Scan(); number++ {
		line := strings.TrimSpace(lines.Text())
		if line == "" {
			continue
		}
		var kind struct {
			ResourceLogs    json.RawMessage `json:"resourceLogs"`
			ResourceSpans   json.RawMessage `json:"resourceSpans"`
			ResourceMetrics json.RawMessage `json:"resourceMetrics"`
		}
		if err := json.Unmarshal([]byte(line), &kind); err != nil {
			return Evidence{}, fmt.Errorf("line %d: %w", number, err)
		}
		signal := otlp.Logs
		switch {
		case kind.ResourceLogs != nil:
		case kind.ResourceSpans != nil:
			signal = otlp.Traces
		case kind.ResourceMetrics != nil:
			continue
		default:
			return Evidence{}, fmt.Errorf("line %d: not an OTLP request", number)
		}
		decoded, err := otlp.DecodeJSON(signal, []byte(line))
		if err != nil {
			return Evidence{}, fmt.Errorf("line %d: %w", number, err)
		}
		records = append(records, decoded...)
	}
	if err := lines.Err(); err != nil {
		return Evidence{}, err
	}
	evidence := Evidence{Findings: findingsOf(records)}
	for _, record := range records {
		if decision, ok := fleet.ReadDecision(record); ok {
			evidence.Decisions = append(evidence.Decisions, decision)
		}
	}
	return evidence, nil
}

// findingsOf lets the hub's own logic compare the records of Box with those of a sensor.
func findingsOf(records []otlp.Record) []fleet.Finding {
	now := int64(math.MaxInt64)
	for _, record := range records {
		now = min(now, record.At)
	}
	state := fleet.New(func() int64 { return now })
	state.Ingest(records)
	for range settleSteps {
		now += settleStep
		state.TakeDelta()
	}
	return state.Snapshot().Findings
}

// ReadHub reads the decisions that a running hub still holds, which are only the newest ones.
func ReadHub(address string) (Evidence, error) {
	client := http.Client{Timeout: hubTimeout}
	response, err := client.Get(strings.TrimRight(address, "/") + "/api/fleet")
	if err != nil {
		return Evidence{}, err
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return Evidence{}, fmt.Errorf("the hub answered %s", response.Status)
	}
	var snapshot fleet.Snapshot
	if err := json.NewDecoder(io.LimitReader(response.Body, maxSnapshot)).Decode(&snapshot); err != nil {
		return Evidence{}, fmt.Errorf("the hub's answer: %w", err)
	}
	evidence := Evidence{Decisions: snapshot.Decisions, Findings: snapshot.Findings, Profiles: snapshot.Profiles}
	if len(snapshot.Revisions) > 0 {
		evidence.Revision = snapshot.Revisions[len(snapshot.Revisions)-1]
	}
	return evidence, nil
}

var errNoSuchBox = errors.New("no box has this name")

// Of keeps the evidence of the named boxes. A name is the one that Box generated or the one that an
// operator gave.
func (e Evidence) Of(names []string) (Evidence, error) {
	if len(names) == 0 {
		return e, nil
	}
	wanted := map[string]bool{}
	for _, name := range names {
		found := slices.ContainsFunc(e.Decisions, func(d fleet.Decision) bool { return d.BoxName == name })
		if found {
			wanted[name] = true
		}
		for _, profile := range e.Profiles {
			if profile.Name == name {
				wanted[profile.BoxName], found = true, true
			}
		}
		if !found {
			return Evidence{}, fmt.Errorf("%w: %s", errNoSuchBox, name)
		}
	}
	e.Decisions = slices.DeleteFunc(slices.Clone(e.Decisions), func(d fleet.Decision) bool { return !wanted[d.BoxName] })
	e.Findings = slices.DeleteFunc(slices.Clone(e.Findings), func(f fleet.Finding) bool { return !wanted[f.BoxName] })
	return e, nil
}
