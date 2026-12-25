package policy

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"sync"
	"time"

	"strands-fleet/hub/internal/files"
)

// FileStore keeps every revision as an immutable .dw file that a Box can load. The name carries the
// revision and hash, because Box v0.4.1 reports the file name and not the digest.
type FileStore struct {
	directory string

	mu        sync.Mutex
	revisions []Revision
	listeners []func(Revision)
}

var _ Source = (*FileStore)(nil)

func OpenFileStore(directory, base string) (*FileStore, error) {
	if err := os.MkdirAll(directory, 0o755); err != nil {
		return nil, err
	}
	store := &FileStore{directory: directory}
	if err := store.read(); err != nil {
		return nil, err
	}
	if len(store.revisions) == 0 {
		if _, err := store.publish(Draft{Base: base, Note: "Baseline"}); err != nil {
			return nil, err
		}
	}
	return store, nil
}

func (s *FileStore) Current() Revision {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.current()
}

func (s *FileStore) Update(_ context.Context, edit func(Revision) Draft) (Revision, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	revision, err := s.publish(edit(s.current()))
	if err != nil {
		return Revision{}, err
	}
	for _, listener := range s.listeners {
		listener(revision)
	}
	return revision, nil
}

func (s *FileStore) Follow(listener func(Revision)) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, revision := range s.revisions {
		listener(revision)
	}
	s.listeners = append(s.listeners, listener)
}

func (s *FileStore) current() Revision {
	return s.revisions[len(s.revisions)-1]
}

func (s *FileStore) publish(draft Draft) (Revision, error) {
	text, err := Render(draft.Base, draft.BlockedHosts)
	if err != nil {
		return Revision{}, err
	}
	rev := 1
	if len(s.revisions) > 0 {
		rev = s.current().Rev + 1
	}
	digest := DigestOf(text)
	revision := Revision{
		Rev:          rev,
		FileName:     fmt.Sprintf("fleet-r%d-%s.dw", rev, digest[len("sha256:"):][:8]),
		Digest:       digest,
		Base:         draft.Base,
		BlockedHosts: append([]string{}, draft.BlockedHosts...),
		Text:         text,
		Note:         draft.Note,
		CreatedAt:    time.Now().UnixMilli(),
	}
	next := append(s.revisions[:len(s.revisions):len(s.revisions)], revision)
	index, err := files.EncodeJSON(next, "  ")
	if err != nil {
		return Revision{}, err
	}
	if err := files.Replace(filepath.Join(s.directory, revision.FileName), []byte(text)); err != nil {
		return Revision{}, err
	}
	if err := files.Replace(s.index(), index); err != nil {
		return Revision{}, err
	}
	s.revisions = next
	return revision, nil
}

func (s *FileStore) read() error {
	content, err := os.ReadFile(s.index())
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	if err := json.Unmarshal(content, &s.revisions); err != nil {
		return fmt.Errorf("read %s: %w", s.index(), err)
	}
	return nil
}

func (s *FileStore) index() string {
	return filepath.Join(s.directory, "revisions.json")
}
