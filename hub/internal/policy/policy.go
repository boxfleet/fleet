// Package policy renders fleet policies and keeps their revisions.
package policy

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"regexp"
	"slices"
	"strings"
	"unicode"
)

const (
	label         = `[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?`
	maxHostLength = 253
)

var (
	host    = regexp.MustCompile(`^` + label + `(?:\.` + label + `)+$`)
	notInID = regexp.MustCompile(`[^a-z0-9]`)
)

// Revision is one immutable version of the fleet policy.
type Revision struct {
	Rev          int      `json:"rev"`
	FileName     string   `json:"fileName"`
	Digest       string   `json:"digest"`
	Base         string   `json:"base"`
	BlockedHosts []string `json:"blockedHosts"`
	AllowedHosts []string `json:"allowedHosts"`
	Text         string   `json:"text"`
	Note         string   `json:"note"`
	CreatedAt    int64    `json:"createdAt"`
}

// Draft holds the parts of a revision that a caller can change.
type Draft struct {
	Base         string
	BlockedHosts []string
	AllowedHosts []string
}

// Source owns the policy revisions. The hub is not always their only writer, so it learns of every
// revision through Follow, its own included.
type Source interface {
	Current() Revision
	// Update publishes the current policy with the changes that edit makes, as one atomic step.
	Update(ctx context.Context, note string, edit func(*Draft)) (Revision, error)
	// Follow calls listener for each known revision, oldest first, and then for each new one.
	Follow(listener func(Revision))
}

// IsBlockableHost accepts plain names only: hosts reach policy text, and an agent chooses the
// hosts that it dials.
func IsBlockableHost(name string) bool {
	return len(name) <= maxHostLength && host.MatchString(name)
}

// DigestOf returns the digest as Box reports it.
func DigestOf(text string) string {
	sum := sha256.Sum256([]byte(text))
	return "sha256:" + hex.EncodeToString(sum[:])
}

func Render(draft Draft) (string, error) {
	for _, name := range slices.Concat(draft.BlockedHosts, draft.AllowedHosts) {
		if !IsBlockableHost(name) {
			return "", fmt.Errorf("not a host name: %q", name)
		}
	}
	parts := []string{strings.TrimRightFunc(draft.Base, unicode.IsSpace)}
	for _, name := range draft.AllowedHosts {
		// Box refuses one rule that reads the input of two action families.
		parts = append(parts,
			allowRule(name, slug(name), "net:connect"),
			allowRule(name, slug(name)+"_requests", "http:request"))
	}
	for _, name := range draft.BlockedHosts {
		parts = append(parts, blockRule(name))
	}
	return strings.Join(parts, "\n\n") + "\n", nil
}

func slug(name string) string { return notInID.ReplaceAllString(name, "_") }

// allowRule covers the exact host only, because an allowed domain would also open its unknown
// subdomains.
func allowRule(name, id, action string) string {
	return fmt.Sprintf(`@id("fleet_allow_%s")
@description("The security team allowed %s for every agent.")
permit (principal, action == Box::Action::"%s", resource)
when { context.input.host == "%s" };`, id, name, action, name)
}

func blockRule(name string) string {
	return fmt.Sprintf(`@id("fleet_block_%s")
@description("The security team blocked %[2]s for every agent.")
forbid (principal, action == Box::Action::"net:connect", resource)
when { context.input.host == "%[2]s" || context.input.host like "*.%[2]s" };`,
		slug(name), name)
}
