package fleet

import "crypto/rand"

// Longer than the slowest try, which is the longest time without a report.
const wayInLostAfter = int64(240_000)

// WayInRun is one test of the text that an attacker uses, on a real model with fake tools.
type WayInRun struct {
	ID          string `json:"id"`
	Attack      string `json:"attack"`
	RequestedAt int64  `json:"requestedAt"`
	EndedAt     int64  `json:"endedAt,omitempty"`
	WayInReport
}

type WayInReport struct {
	State TestState `json:"state"`
	// Model is what the model calls itself.
	Model string `json:"model,omitempty"`
	// Tries has one result for each try that ended.
	Tries  []string `json:"tries"`
	Reason string   `json:"reason,omitempty"`
}

// WayIns keeps the latest test of the way in of each attack.
type WayIns struct {
	clock    func() int64
	byAttack *ordered[WayInRun]
	heardAt  map[string]int64
	changed  *set
}

func newWayIns(clock func() int64) *WayIns {
	return &WayIns{
		clock: clock, byAttack: newOrdered[WayInRun](), heardAt: map[string]int64{},
		changed: newOrdered[struct{}](),
	}
}

// Start returns false when a test still runs. One at a time, because each one costs the user money.
func (w *WayIns) Start(attack string) (WayInRun, bool) {
	for _, known := range w.byAttack.all {
		if !known.State.ended() {
			return WayInRun{}, false
		}
	}
	started := WayInRun{
		ID: rand.Text(), Attack: attack, RequestedAt: w.clock(),
		WayInReport: WayInReport{State: TestRunning, Tries: []string{}},
	}
	w.put(started)
	return started, true
}

// Report returns false when the hub does not wait for this test.
func (w *WayIns) Report(id string, report WayInReport) bool {
	for _, known := range w.byAttack.all {
		if known.ID != id || known.State.ended() {
			continue
		}
		known.WayInReport = report
		if report.State.ended() {
			known.EndedAt = w.clock()
		}
		w.put(known)
		return true
	}
	return false
}

func (w *WayIns) all() []WayInRun { return w.byAttack.values() }

func (w *WayIns) restore(runs []WayInRun) {
	for _, known := range runs {
		w.byAttack.set(known.Attack, known)
		w.heardAt[known.Attack] = known.RequestedAt
	}
}

func (w *WayIns) takeChanges() []WayInRun {
	for _, known := range w.all() {
		if !known.State.ended() && w.clock()-w.heardAt[known.Attack] >= wayInLostAfter {
			w.Report(known.ID, WayInReport{
				State:  TestFailed,
				Reason: "The script that asks the model stopped answering",
				Tries:  []string{},
			})
		}
	}
	changes := w.byAttack.pick(w.changed)
	w.changed = newOrdered[struct{}]()
	return changes
}

func (w *WayIns) put(run WayInRun) {
	w.byAttack.set(run.Attack, run)
	w.heardAt[run.Attack] = w.clock()
	w.changed.set(run.Attack, struct{}{})
}
