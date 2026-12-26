// Command discover lists what boxes use and drafts a tighter policy for a person to review.
package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"text/tabwriter"
	"time"

	"strands-fleet/hub/internal/discovery"
	"strands-fleet/hub/internal/files"
	"strands-fleet/hub/internal/fleet"
	"strands-fleet/hub/internal/server"
)

const readHeaderTimeout = 10 * time.Second

type names []string

func (n *names) String() string { return strings.Join(*n, ",") }

func (n *names) Set(value string) error {
	*n = append(*n, value)
	return nil
}

type config struct {
	records, hub, baseline, out string
	serve, simulator            string
	boxes, leaveOut             names
}

func main() {
	log.SetFlags(0)
	log.SetPrefix("discover: ")
	var c config
	flag.StringVar(&c.records, "records", "", "OTLP JSON lines `file` that Box wrote")
	flag.StringVar(&c.hub, "hub", "", "`address` of a running hub, instead of -records")
	flag.StringVar(&c.baseline, "baseline", "", "Dogwood `file` that the boxes load now; a hub gives its own")
	flag.StringVar(&c.out, "out", "", "`directory` for baseline.dw, candidate.dw, report.json and cases.jsonl")
	flag.Var(&c.boxes, "box", "`name` of a box to read; repeat it for more, or omit it for all boxes")
	flag.Var(&c.leaveOut, "leave-out", "`host` to leave out of the candidate; repeat it for more")
	flag.StringVar(&c.serve, "serve", "", "listen `address` for the draft and impact routes, for a -hub without them")
	flag.StringVar(&c.simulator, "simulator", "", "`program` that compares two policies, for -serve")
	flag.Parse()
	if err := run(c, os.Stdout); err != nil {
		log.Fatal(err)
	}
}

func run(c config, w io.Writer) error {
	if c.serve != "" {
		if c.hub == "" {
			return errors.New("-serve needs -hub")
		}
		evidence := func() (discovery.Evidence, error) { return discovery.ReadHub(c.hub) }
		fmt.Fprintf(w, "drafts and impact for %s on http://%s\n", c.hub, c.serve)
		s := http.Server{
			Addr: c.serve, Handler: server.Advice(evidence, c.simulator), ReadHeaderTimeout: readHeaderTimeout,
		}
		return s.ListenAndServe()
	}
	evidence, err := read(c)
	if err != nil {
		return err
	}
	if evidence, err = evidence.Of(c.boxes); err != nil {
		return err
	}
	baseline := evidence.Revision.Text
	if c.baseline != "" {
		content, err := os.ReadFile(c.baseline)
		if err != nil {
			return err
		}
		baseline = string(content)
	}
	report := discovery.Discover(evidence.Decisions, evidence.Findings)
	print(w, report)
	if baseline == "" {
		fmt.Fprintln(w, "\nNo candidate: give the present policy with -baseline.")
		return nil
	}
	candidate, err := discovery.Draft(baseline, report, c.leaveOut)
	if err != nil {
		return fmt.Errorf("no candidate: %w", err)
	}
	fmt.Fprintf(w, "\nCandidate %s keeps %d of %d destinations. It is a draft: review it before you use it.\n",
		candidate.Digest, len(candidate.Kept), len(report.Dependencies))
	if c.out == "" {
		return nil
	}
	return write(c.out, baseline, report, candidate, discovery.Cases(evidence.Decisions), w)
}

func read(c config) (discovery.Evidence, error) {
	if (c.records == "") == (c.hub == "") {
		return discovery.Evidence{}, errors.New("give either -records or -hub")
	}
	if c.hub != "" {
		return discovery.ReadHub(c.hub)
	}
	file, err := os.Open(c.records)
	if err != nil {
		return discovery.Evidence{}, err
	}
	defer file.Close()
	return discovery.ReadRecords(file)
}

func write(
	directory, baseline string, report discovery.Report, candidate discovery.Candidate, cases []discovery.Case, w io.Writer,
) error {
	if err := os.MkdirAll(directory, 0o755); err != nil {
		return err
	}
	summary, err := files.EncodeJSON(struct {
		discovery.Report
		Candidate discovery.Candidate `json:"candidate"`
	}{report, candidate}, "  ")
	if err != nil {
		return err
	}
	var lines bytes.Buffer
	encoder := json.NewEncoder(&lines)
	encoder.SetEscapeHTML(false)
	for _, c := range cases {
		if err := encoder.Encode(c); err != nil {
			return err
		}
	}
	for _, file := range []struct {
		name    string
		content []byte
	}{
		{"baseline.dw", []byte(baseline)},
		{"candidate.dw", []byte(candidate.Text)},
		{"report.json", summary},
		{"cases.jsonl", lines.Bytes()},
	} {
		path := filepath.Join(directory, file.name)
		if err := os.WriteFile(path, file.content, 0o644); err != nil {
			return err
		}
		fmt.Fprintln(w, "wrote", path)
	}
	return nil
}

func print(w io.Writer, report discovery.Report) {
	if report.Decisions == 0 {
		fmt.Fprintln(w, "No decision of a box was found.")
		return
	}
	first, last := time.UnixMilli(report.FirstAt).UTC(), time.UnixMilli(report.LastAt).UTC()
	fmt.Fprintf(w, "%d decisions, %d boxes, %d runs, from %s to %s (%s)\n", report.Decisions, len(report.Boxes),
		report.Runs, first.Format(time.RFC3339), last.Format(time.RFC3339), last.Sub(first).Round(time.Second))
	for _, group := range []struct {
		title  string
		review discovery.Review
	}{
		{"REVIEW TO ALLOW: the policy permitted requests here", discovery.Allow},
		{"KEEP BLOCKED: the policy denied every request", discovery.KeepBlocked},
		{"INVESTIGATE: the evidence is not enough for a rule", discovery.Investigate},
	} {
		table := tabwriter.NewWriter(w, 0, 0, 2, ' ', 0)
		shown := 0
		for _, d := range report.Dependencies {
			if d.Review == group.review {
				fmt.Fprintf(table, "  %s\t%s\t%d permitted\t%d denied\t%d runs\n", d, methods(d), permitted(d), denied(d), d.Runs)
				shown++
			}
		}
		if shown > 0 {
			fmt.Fprintf(w, "\n%s\n", group.title)
			_ = table.Flush()
		}
	}
	if len(report.Traffic) > 0 {
		fmt.Fprintln(w, "\nSEEN ONLY ON THE NETWORK: no rule comes from this")
		for _, t := range report.Traffic {
			kind := "Box, with no record"
			if t.Kind == fleet.Direct {
				kind = "around Box"
			}
			fmt.Fprintf(w, "  %s:%d  %s  %s  %d connections\n", t.Address, t.Port, t.Binary, kind, t.Count)
		}
	}
	if len(report.Outside) > 0 {
		fmt.Fprintln(w, "\nNOT COVERED: the candidate does not change these actions")
		for _, o := range report.Outside {
			fmt.Fprintf(w, "  %s  %d decisions\n", o.Action, o.Count)
		}
	}
}

func methods(d discovery.Dependency) string {
	if len(d.Methods) == 0 {
		return "connection only"
	}
	list := make([]string, 0, len(d.Methods))
	for _, m := range d.Methods {
		name := m.Method
		if m.Permitted == 0 {
			name = "(" + name + " denied)"
		}
		list = append(list, name)
	}
	return strings.Join(list, " ")
}

func permitted(d discovery.Dependency) int {
	if len(d.Methods) == 0 {
		return d.Connections.Permitted
	}
	total := 0
	for _, m := range d.Methods {
		total += m.Permitted
	}
	return total
}

func denied(d discovery.Dependency) int {
	total := d.Connections.Denied
	for _, m := range d.Methods {
		total += m.Denied
	}
	return total
}
