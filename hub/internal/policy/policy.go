// Package policy renders fleet policies and keeps their revisions.
package policy

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"regexp"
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
	Text         string   `json:"text"`
	Note         string   `json:"note"`
	CreatedAt    int64    `json:"createdAt"`
}

// Draft is what a caller decides about the next revision.
type Draft struct {
	Base         string
	BlockedHosts []string
	Note         string
}

// Source owns the policy revisions. The hub is not always their only writer, so it learns of every
// revision through Follow, its own included.
type Source interface {
	Current() Revision
	// Update publishes the draft that edit makes from the current revision, as one atomic step.
	Update(ctx context.Context, edit func(current Revision) Draft) (Revision, error)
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

func Render(base string, blockedHosts []string) (string, error) {
	parts := []string{strings.TrimRightFunc(base, unicode.IsSpace)}
	for _, name := range blockedHosts {
		if !IsBlockableHost(name) {
			return "", fmt.Errorf("not a host name: %q", name)
		}
		parts = append(parts, blockRule(name))
	}
	return strings.Join(parts, "\n\n") + "\n", nil
}

func blockRule(name string) string {
	return fmt.Sprintf(`@id("fleet_block_%s")
@description("The security team blocked %[2]s for every agent.")
forbid (principal, action == Box::Action::"net:connect", resource)
when { context.input.host == "%[2]s" || context.input.host like "*.%[2]s" };`,
		notInID.ReplaceAllString(name, "_"), name)
}
