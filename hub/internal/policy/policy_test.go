package policy

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

const base = "@id(\"dev\")\npermit (principal, action, resource);\n"

const blockedText = `@id("dev")
permit (principal, action, resource);

@id("fleet_block_dropboxapi_com")
@description("The security team blocked dropboxapi.com for every agent.")
forbid (principal, action == Box::Action::"net:connect", resource)
when { context.input.host == "dropboxapi.com" || context.input.host like "*.dropboxapi.com" };
`

const allowedText = `@id("dev")
permit (principal, action, resource);

@id("fleet_allow_api_stripe_com")
@description("The security team allowed api.stripe.com for every agent.")
permit (principal, action == Box::Action::"net:connect", resource)
when { context.input.host == "api.stripe.com" };

@id("fleet_allow_api_stripe_com_requests")
@description("The security team allowed api.stripe.com for every agent.")
permit (principal, action == Box::Action::"http:request", resource)
when { context.input.host == "api.stripe.com" };

@id("fleet_block_dropboxapi_com")
@description("The security team blocked dropboxapi.com for every agent.")
forbid (principal, action == Box::Action::"net:connect", resource)
when { context.input.host == "dropboxapi.com" || context.input.host like "*.dropboxapi.com" };
`

func open(t *testing.T, directory string) *FileStore {
	store, err := OpenFileStore(directory, base)
	require.NoError(t, err)
	return store
}

func blocking(hosts ...string) func(*Draft) {
	return func(draft *Draft) { draft.BlockedHosts = hosts }
}

func TestWritesEachRevisionAsAFileWithAMatchingDigest(t *testing.T) {
	directory := t.TempDir()
	store := open(t, directory)
	baseline := store.Current()
	assert.Equal(t, Revision{
		Rev: 1, FileName: "fleet-r1-" + DigestOf(base)[7:15] + ".dw", Digest: DigestOf(base),
		Base: base, BlockedHosts: []string{}, AllowedHosts: []string{}, Text: base, Note: "Baseline", CreatedAt: baseline.CreatedAt,
	}, baseline)

	revision, err := store.Update(context.Background(), "Block", blocking("dropboxapi.com"))
	require.NoError(t, err)
	assert.Equal(t, Revision{
		Rev: 2, FileName: "fleet-r2-" + DigestOf(blockedText)[7:15] + ".dw", Digest: DigestOf(blockedText),
		Base: base, BlockedHosts: []string{"dropboxapi.com"}, AllowedHosts: []string{},
		Text: blockedText, Note: "Block", CreatedAt: revision.CreatedAt,
	}, revision)
	file, err := os.ReadFile(filepath.Join(directory, revision.FileName))
	require.NoError(t, err)
	assert.Equal(t, blockedText, string(file))
}

func TestKeepsItsRevisionsAfterARestart(t *testing.T) {
	directory := t.TempDir()
	store := open(t, directory)
	_, err := store.Update(context.Background(), "Block", blocking("slack.com"))
	require.NoError(t, err)
	assert.Equal(t, store.revisions, open(t, directory).revisions)
}

func TestAllowsTheExactHostBeforeItBlocksOthers(t *testing.T) {
	text, err := Render(Draft{
		Base: base, BlockedHosts: []string{"dropboxapi.com"}, AllowedHosts: []string{"api.stripe.com"},
	})
	require.NoError(t, err)
	assert.Equal(t, allowedText, text)
}

func TestReadsRevisionsFromBeforeAHostCouldBeAllowed(t *testing.T) {
	directory := t.TempDir()
	saved := `[{"rev":7,"fileName":"f.dw","digest":"d","base":"b","blockedHosts":["x.com"],"text":"t","note":"n","createdAt":5}]`
	require.NoError(t, os.WriteFile(filepath.Join(directory, "revisions.json"), []byte(saved), 0o644))
	assert.Equal(t, Revision{
		Rev: 7, FileName: "f.dw", Digest: "d", Base: "b", BlockedHosts: []string{"x.com"},
		AllowedHosts: []string{}, Text: "t", Note: "n", CreatedAt: 5,
	}, open(t, directory).Current())
}

func TestFollowSeesOldAndNewRevisionsInOrder(t *testing.T) {
	store := open(t, t.TempDir())
	var seen []Revision
	store.Follow(func(revision Revision) { seen = append(seen, revision) })
	_, err := store.Update(context.Background(), "Block", blocking("slack.com"))
	require.NoError(t, err)
	assert.Equal(t, store.revisions, seen)
}

func TestKeepsTheCurrentRevisionWhenADraftIsRefused(t *testing.T) {
	store := open(t, t.TempDir())
	before := store.Current()
	_, err := store.Update(context.Background(), "Block", blocking(`x.com" || true || "`))
	assert.Error(t, err)
	assert.Equal(t, before, store.Current())
}

func TestDoesNotStartOverADamagedIndex(t *testing.T) {
	directory := t.TempDir()
	require.NoError(t, os.WriteFile(filepath.Join(directory, "revisions.json"), []byte("{"), 0o644))
	_, err := OpenFileStore(directory, base)
	assert.Error(t, err)
}

func TestIsBlockableHost(t *testing.T) {
	long := strings.Repeat("a", 63)
	hosts := map[string]bool{
		"slack.com": true, "a_b.x-y.io": true, long + ".com": true, "169.254.169.254": true,
		`x.com" || true || "`: false, "localhost": false, "a..b": false, "x.com\n": false, "": false,
		"X.com": false, "-a.com": false, "a-.com": false, long + "a.com": false,
		strings.Repeat("a.", 126) + "a": true, strings.Repeat("a.", 126) + "aa": false,
	}
	for host, want := range hosts {
		assert.Equal(t, want, IsBlockableHost(host), "%q", host)
	}
}
