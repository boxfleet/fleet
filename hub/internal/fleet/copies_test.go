package fleet_test

import (
	"testing"
	"time"

	"github.com/stretchr/testify/assert"

	"strands-fleet/hub/internal/fleet"
)

func TestGivesUpOnACopyWhenItsScriptIsLost(t *testing.T) {
	f, c := newFleet()
	started, ok := f.Copies.Start("docs-sync", "")
	assert.True(t, ok)
	c.advance(119 * time.Second)
	delta, _ := f.TakeDelta()
	assert.Equal(t, []fleet.CopyRun{started}, delta.Copies)

	c.advance(time.Second)
	delta, _ = f.TakeDelta()
	lost := started
	lost.EndedAt = c.now
	lost.CopyReport = fleet.CopyReport{
		State:   fleet.TestFailed,
		Reason:  "The script that runs the copy stopped answering",
		Results: []fleet.AttemptResult{},
	}
	assert.Equal(t, []fleet.CopyRun{lost}, delta.Copies)
	_, ok = f.Copies.Start("docs-sync", "")
	assert.True(t, ok)
}

func TestRunsOneWayInTestAtATimeAndGivesUpWhenItsScriptIsLost(t *testing.T) {
	f, c := newFleet()
	started, ok := f.WayIns.Start("toxic-flow")
	assert.True(t, ok)
	_, ok = f.WayIns.Start("pixelleak")
	assert.False(t, ok)

	c.advance(200 * time.Second)
	progress := fleet.WayInReport{State: fleet.TestRunning, Tries: []string{"resisted"}}
	assert.True(t, f.WayIns.Report(started.ID, progress))
	c.advance(100 * time.Second)
	delta, _ := f.TakeDelta()
	running := started
	running.WayInReport = progress
	assert.Equal(t, []fleet.WayInRun{running}, delta.WayIns)

	c.advance(140 * time.Second)
	delta, _ = f.TakeDelta()
	lost := started
	lost.EndedAt = c.now
	lost.WayInReport = fleet.WayInReport{
		State: fleet.TestFailed, Reason: "The script that asks the model stopped answering", Tries: []string{},
	}
	assert.Equal(t, []fleet.WayInRun{lost}, delta.WayIns)
	assert.False(t, f.WayIns.Report(started.ID, fleet.WayInReport{State: fleet.TestDone}))
	_, ok = f.WayIns.Start("toxic-flow")
	assert.True(t, ok)
}
