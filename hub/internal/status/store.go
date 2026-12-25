// Package status saves box status, because a box reports its policy only when it starts.
package status

import (
	"bytes"
	"encoding/json"
	"errors"
	"io/fs"
	"log"
	"os"
	"path/filepath"

	"strands-fleet/hub/internal/files"
	"strands-fleet/hub/internal/fleet"
)

type Store struct {
	file  string
	saved []byte
}

func Open(directory string) (*Store, error) {
	if err := os.MkdirAll(directory, 0o755); err != nil {
		return nil, err
	}
	return &Store{file: filepath.Join(directory, "status.json")}, nil
}

func (s *Store) Load() fleet.Status {
	content, err := os.ReadFile(s.file)
	if errors.Is(err, fs.ErrNotExist) {
		return fleet.Status{}
	}
	var saved fleet.Status
	if err == nil {
		err = json.Unmarshal(content, &saved)
	}
	if err != nil {
		log.Printf("cannot read %s, so the hub starts empty: %v", s.file, err)
		return fleet.Status{}
	}
	return saved
}

func (s *Store) Save(current fleet.Status) error {
	content, err := files.EncodeJSON(current, "")
	if err != nil || bytes.Equal(content, s.saved) {
		return err
	}
	if err := files.Replace(s.file, content); err != nil {
		return err
	}
	s.saved = content
	return nil
}
