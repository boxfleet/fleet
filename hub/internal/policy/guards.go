package policy

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"

	"strands-fleet/hub/internal/files"
)

// guardAPI is the first version of BoxPolicy that can name boxes.
const guardAPI = "box.strandsagents.com/v1alpha2"

var (
	ruleID      = regexp.MustCompile(`@id\(\s*"([^"]*)"\s*\)`)
	notIDLetter = regexp.MustCompile(`[^A-Za-z0-9_]`)
	notInName   = regexp.MustCompile(`[^a-z0-9]+`)
	permitRule  = regexp.MustCompile(`(?m)^\s*permit\b`)
)

// BoxRef names one Box of the Box Operator. Fleet shows its namespace as the group of the box.
type BoxRef struct {
	Namespace string `json:"namespace"`
	Name      string `json:"name"`
}

// Guard is one rule that reaches some boxes only. The Box Operator adds it to the policy file of
// each of them, after the fleet policy.
type Guard struct {
	// Name is the name of the BoxPolicy that carries the rule.
	Name string `json:"name"`
	Rule string `json:"rule"`
	Text string `json:"text"`
	// A guard has boxes or namespaces, because one BoxPolicy cannot have the two.
	Boxes      []BoxRef `json:"boxes,omitempty"`
	Namespaces []string `json:"namespaces,omitempty"`
}

func (g Guard) reaches(box BoxRef) bool {
	return slices.Contains(g.Boxes, box) || slices.Contains(g.Namespaces, box.Namespace)
}

// CanGuard is false for a rule that permits, because the Box Operator gives such a guard to no box.
func CanGuard(text string) bool { return !permitRule.MatchString(text) }

// Part is one policy of a policy file.
type Part struct{ Name, Text string }

// Compose returns the policy file as the Box Operator writes it, so that its digest is the one a
// box reports. A rule ID that an earlier part uses gets the name of its policy in front.
func Compose(parts []Part) string {
	used := map[string]bool{}
	texts := make([]string, 0, len(parts))
	for _, part := range parts {
		mine := map[string]bool{}
		renamed := map[string]string{}
		prefix := notIDLetter.ReplaceAllString(part.Name, "_")
		text := ruleID.ReplaceAllStringFunc(part.Text, func(match string) string {
			id := ruleID.FindStringSubmatch(match)[1]
			if !used[id] {
				mine[id] = true
				return match
			}
			if _, ok := renamed[id]; !ok {
				name := prefix + "__" + id
				for n := 2; used[name] || mine[name]; n++ {
					name = fmt.Sprintf("%s__%s_%d", prefix, id, n)
				}
				renamed[id] = name
			}
			return `@id("` + renamed[id] + `")`
		})
		for id := range mine {
			used[id] = true
		}
		for _, name := range renamed {
			used[name] = true
		}
		texts = append(texts, text)
	}
	return strings.Join(texts, "\n")
}

// BoxFile is the policy that a box must load.
type BoxFile struct {
	Revision
	// Parts has the digest of each policy of the file. A box whose file has more policies, such as
	// a guard that the hub did not write, proves the file with the parts that its report names.
	Parts []string `json:"parts"`
}

// ForBox returns the policy that a box must load: the fleet policy, then its guards by name. It is
// false for a box that no guard reaches, which loads the fleet policy with no change.
func ForBox(revision Revision, guards []Guard, box BoxRef) (BoxFile, bool) {
	parts := []Part{{Text: revision.Text}}
	for _, guard := range guards {
		if guard.reaches(box) {
			parts = append(parts, Part{guard.Name, guard.Text})
		}
	}
	if len(parts) == 1 {
		return BoxFile{}, false
	}
	slices.SortStableFunc(parts[1:], func(a, b Part) int { return strings.Compare(a.Name, b.Name) })
	file := BoxFile{Revision: revision}
	for _, part := range parts {
		file.Parts = append(file.Parts, DigestOf(part.Text))
	}
	file.Text = Compose(parts)
	file.Digest = DigestOf(file.Text)
	return file, true
}

// GuardStore keeps the guards in a file and writes each one to the cluster as a BoxPolicy.
type GuardStore struct {
	path    string
	cluster *Cluster
	prefix  string

	mu     sync.Mutex
	guards []Guard
}

// OpenGuards applies the stored guards at once, so a hub that starts with a full store and an
// empty cluster agrees with it. The name of each BoxPolicy starts with prefix.
func OpenGuards(ctx context.Context, directory string, cluster *Cluster, prefix string) (*GuardStore, error) {
	store := &GuardStore{path: filepath.Join(directory, "guards.json"), cluster: cluster, prefix: prefix}
	content, err := os.ReadFile(store.path)
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		return nil, err
	}
	if err == nil {
		if err := json.Unmarshal(content, &store.guards); err != nil {
			return nil, fmt.Errorf("read %s: %w", store.path, err)
		}
	}
	for _, guard := range store.guards {
		if err := store.apply(ctx, guard); err != nil {
			return nil, err
		}
	}
	return store, nil
}

// All never returns nil, because a hub that can guard says so with an empty list.
func (s *GuardStore) All() []Guard {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]Guard{}, s.guards...)
}

// Set gives a rule to these boxes and namespaces, and takes it from every other one.
func (s *GuardStore) Set(ctx context.Context, rule, text string, boxes []BoxRef, namespaces []string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	name := s.prefix + "-" + strings.Trim(notInName.ReplaceAllString(strings.ToLower(rule), "-"), "-")
	wanted := []Guard{
		{Name: name + "-boxes", Rule: rule, Text: text, Boxes: boxes},
		{Name: name + "-namespaces", Rule: rule, Text: text, Namespaces: namespaces},
	}
	next := slices.Clone(s.guards)
	var failure error
	for _, guard := range wanted {
		isEmpty := len(guard.Boxes)+len(guard.Namespaces) == 0
		if isEmpty {
			failure = s.cluster.deletePolicy(ctx, guardAPI, guard.Name)
		} else {
			failure = s.apply(ctx, guard)
		}
		if failure != nil {
			break
		}
		next = slices.DeleteFunc(next, func(known Guard) bool { return known.Name == guard.Name })
		if !isEmpty {
			next = append(next, guard)
		}
	}
	slices.SortFunc(next, func(a, b Guard) int { return strings.Compare(a.Name, b.Name) })
	// The file follows the cluster also after a failure, which can leave one of the two written.
	content, err := files.EncodeJSON(next, "  ")
	if err != nil {
		return err
	}
	if err := files.Replace(s.path, content); err != nil {
		return err
	}
	s.guards = next
	return failure
}

func (s *GuardStore) apply(ctx context.Context, guard Guard) error {
	spec := map[string]any{"policy": guard.Text}
	if len(guard.Namespaces) > 0 {
		spec["namespaceSelector"] = map[string]any{"matchExpressions": []map[string]any{{
			"key": "kubernetes.io/metadata.name", "operator": "In", "values": guard.Namespaces,
		}}}
	} else {
		spec["boxes"] = guard.Boxes
	}
	return s.cluster.applyPolicy(ctx, guardAPI, guard.Name, map[string]string{"strands-fleet/rule": guard.Rule}, spec)
}
