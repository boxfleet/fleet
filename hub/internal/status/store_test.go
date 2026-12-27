package status_test

import (
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"strands-fleet/hub/internal/boxtest"
	"strands-fleet/hub/internal/fleet"
	"strands-fleet/hub/internal/status"
)

type rig struct {
	t         *testing.T
	directory string
	now       int64
}

func newRig(t *testing.T) *rig { return &rig{t: t, directory: t.TempDir(), now: boxtest.At} }

func (r *rig) clock() int64 { return r.now }

func (r *rig) open() *status.Store {
	store, err := status.Open(r.directory)
	require.NoError(r.t, err)
	return store
}

func (r *rig) restart(f *fleet.Fleet) *fleet.Fleet {
	require.NoError(r.t, r.open().Save(f.Status()))
	next := fleet.New(r.clock)
	next.Restore(r.open().Load())
	return next
}

func (r *rig) report(f *fleet.Fleet, name, run string, operations ...string) {
	var records []boxtest.Record
	for _, operation := range operations {
		var extra map[string]any
		if operation == "policy_installed" {
			extra = map[string]any{
				"strands.box.control.subject":     "fleet-r1-00000000.dw",
				"strands.box.control.enforcement": "enforce",
			}
		}
		records = append(records, boxtest.Control(operation, extra))
	}
	decoded := boxtest.Box{Name: name, Run: run}.Records(r.t, records...)
	for i := range decoded {
		decoded[i].At = r.now
	}
	f.Ingest(decoded)
}

func live() []string { return []string{"box_started", "policy_installed", "workload_started"} }

func runIDs(f *fleet.Fleet) []string {
	var ids []string
	for _, run := range f.Snapshot().Runs {
		ids = append(ids, run.RunID)
	}
	return ids
}

func TestKeepsARunningRealBoxAndItsNameOverAHubRestart(t *testing.T) {
	r := newRig(t)
	f := fleet.New(r.clock)
	profile := fleet.Profile{BoxName: "box-a", Name: "checkout", Group: "Payments", Agent: "codex"}
	simulated := profile
	simulated.BoxName, simulated.Simulated = "box-sim", true
	f.Register(profile)
	f.Register(simulated)
	r.report(f, "box-a", "real", live()...)
	r.report(f, "box-sim", "sim", live()...)
	r.report(f, "box-b", "ended", append(live(), "box_stopped")...)

	assert.Equal(t, fleet.Status{
		Runs: []fleet.Run{{
			RunID: "real", BoxName: "box-a", Phase: fleet.Running, StartedAt: r.now, LastSeenAt: r.now,
			Policy: &fleet.LoadedPolicy{
				Subject: "fleet-r1-00000000.dw", Enforcement: fleet.Enforce, At: r.now,
			},
		}},
		Profiles: []fleet.Profile{profile},
		Copies:   []fleet.CopyRun{},
		WayIns:   []fleet.WayInRun{},
	}, r.restart(f).Status())
}

func TestDropsARunThatEndedWhileTheHubWasDownAfterItsBoxRunsAgain(t *testing.T) {
	r := newRig(t)
	before := fleet.New(r.clock)
	r.report(before, "box-a", "old", live()...)
	r.report(before, "box-b", "lost", live()...)
	f := r.restart(before)

	r.now += (5 * time.Second).Milliseconds()
	r.report(f, "box-a", "new", live()...)
	f.TakeDelta()
	assert.Equal(t, []string{"old", "lost", "new"}, runIDs(f))

	r.now += (90 * time.Second).Milliseconds()
	delta, _ := f.TakeDelta()
	assert.Equal(t, []string{"old"}, delta.RemovedRuns)
	assert.Equal(t, []string{"lost", "new"}, runIDs(f))

	r.now += (24 * time.Hour).Milliseconds()
	delta, _ = f.TakeDelta()
	assert.Equal(t, []string{"lost", "new"}, delta.RemovedRuns)
}

func TestStartsEmptyWhenTheStatusFileIsDamaged(t *testing.T) {
	r := newRig(t)
	file := filepath.Join(r.directory, "status.json")
	require.NoError(t, os.WriteFile(file, []byte("{"), 0o644))
	store := r.open()
	assert.Equal(t, fleet.Status{}, store.Load())

	require.NoError(t, store.Save(fleet.New(r.clock).Status()))
	content, err := os.ReadFile(file)
	require.NoError(t, err)
	assert.Equal(t, `{"runs":[],"profiles":[],"copies":[],"wayIns":[]}`, string(content))
}

func TestKeepsTheResultOfACopyAndStillWaitsForARunningOneOverAHubRestart(t *testing.T) {
	r := newRig(t)
	before := fleet.New(r.clock)
	done, _ := before.Copies.Start("docs-sync", "")
	report := fleet.CopyReport{
		State:   fleet.TestDone,
		Policy:  &fleet.CopyPolicy{FileName: "fleet-r1.dw", Digest: "sha256:aa", Enforcement: fleet.Enforce},
		Results: []fleet.AttemptResult{{ID: "s1ngularity/files", Result: "stopped"}},
	}
	assert.True(t, before.Copies.Report(done.ID, report))
	queued, _ := before.Copies.Start("repo-watch", "")
	wayIn, _ := before.WayIns.Start("toxic-flow")

	f := r.restart(before)
	assert.Equal(t, fleet.Status{
		Runs:     []fleet.Run{},
		Profiles: []fleet.Profile{},
		Copies: []fleet.CopyRun{
			{ID: done.ID, Box: "docs-sync", RequestedAt: r.now, EndedAt: r.now, CopyReport: report},
			{ID: queued.ID, Box: "repo-watch", RequestedAt: r.now, CopyReport: fleet.CopyReport{
				State: fleet.TestQueued, Results: []fleet.AttemptResult{},
			}},
		},
		WayIns: []fleet.WayInRun{{ID: wayIn.ID, Attack: "toxic-flow", RequestedAt: r.now, WayInReport: fleet.WayInReport{
			State: fleet.TestRunning, Tries: []string{},
		}}},
	}, f.Status())
	assert.True(t, f.Copies.Report(queued.ID, fleet.CopyReport{State: fleet.TestFailed}))
}
