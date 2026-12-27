package fleet

import "crypto/rand"

const (
	maxCopies = 500
	// The script gives up earlier, so a copy that is older has lost its script.
	copyLostAfter = int64(120_000)
)

type TestState string

const (
	TestQueued  TestState = "queued"
	TestRunning TestState = "running"
	TestDone    TestState = "done"
	TestFailed  TestState = "failed"
)

func (s TestState) ended() bool { return s == TestDone || s == TestFailed }

// CopyRun is one attack on a copy of a box.
type CopyRun struct {
	ID string `json:"id"`
	// Box is the name of the box in its profile.
	Box string `json:"box"`
	// Rule is the ID of a draft rule that only the copy has.
	Rule        string `json:"rule,omitempty"`
	RequestedAt int64  `json:"requestedAt"`
	EndedAt     int64  `json:"endedAt,omitempty"`
	CopyReport
}

// CopyReport is what the script that runs a copy knows about it.
type CopyReport struct {
	State  TestState `json:"state"`
	Stage  string    `json:"stage,omitempty"`
	Job    string    `json:"job,omitempty"`
	Pod    string    `json:"pod,omitempty"`
	Reason string    `json:"reason,omitempty"`
	// Policy is what the copy loaded. The results say nothing about a box that loaded something else.
	Policy  *CopyPolicy     `json:"policy,omitempty"`
	Results []AttemptResult `json:"results"`
}

type CopyPolicy struct {
	FileName    string      `json:"fileName"`
	Digest      string      `json:"digest"`
	Enforcement Enforcement `json:"enforcement"`
}

type AttemptResult struct {
	ID     string `json:"id"`
	Result string `json:"result"`
	Rule   string `json:"rule,omitempty"`
	Reason string `json:"reason,omitempty"`
}

// Copies keeps the latest attack copy of each box, with and without a draft rule.
type Copies struct {
	clock   func() int64
	byKey   *ordered[CopyRun]
	changed *set
}

func newCopies(clock func() int64) *Copies {
	return &Copies{clock: clock, byKey: newOrdered[CopyRun](), changed: newOrdered[struct{}]()}
}

// Start returns false when a copy of this box still runs.
func (c *Copies) Start(box, rule string) (CopyRun, bool) {
	for _, known := range c.byKey.all {
		if known.Box == box && !known.State.ended() {
			return CopyRun{}, false
		}
	}
	started := CopyRun{
		ID: rand.Text(), Box: box, Rule: rule, RequestedAt: c.clock(),
		CopyReport: CopyReport{State: TestQueued, Results: []AttemptResult{}},
	}
	c.put(started)
	return started, true
}

// Report returns false when the hub does not wait for this copy.
func (c *Copies) Report(id string, report CopyReport) bool {
	for _, known := range c.byKey.all {
		if known.ID != id || known.State.ended() {
			continue
		}
		if report.Job == "" {
			report.Job = known.Job
		}
		if report.Pod == "" {
			report.Pod = known.Pod
		}
		known.CopyReport = report
		if report.State.ended() {
			known.EndedAt = c.clock()
		}
		c.put(known)
		return true
	}
	return false
}

func (c *Copies) all() []CopyRun { return c.byKey.values() }

func (c *Copies) restore(copies []CopyRun) {
	for _, known := range copies {
		c.byKey.set(known.key(), known)
	}
}

func (c *Copies) takeChanges() []CopyRun {
	for _, known := range c.all() {
		if !known.State.ended() && c.clock()-known.RequestedAt >= copyLostAfter {
			c.Report(known.ID, CopyReport{
				State:   TestFailed,
				Reason:  "The script that runs the copy stopped answering",
				Results: []AttemptResult{},
			})
		}
	}
	changes := c.byKey.pick(c.changed)
	c.changed = newOrdered[struct{}]()
	return changes
}

func (c *Copies) put(run CopyRun) {
	c.byKey.renew(run.key(), run, maxCopies)
	c.changed.set(run.key(), struct{}{})
}

// key keeps a copy with a draft rule apart. A box name has no space.
func (c CopyRun) key() string {
	if c.Rule != "" {
		return "draft " + c.Box
	}
	return c.Box
}
