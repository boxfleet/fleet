// Package files writes the JSON files in the hub's data directory.
package files

import (
	"bytes"
	"encoding/json"
	"os"
)

func EncodeJSON(value any, indent string) ([]byte, error) {
	var buffer bytes.Buffer
	encoder := json.NewEncoder(&buffer)
	encoder.SetEscapeHTML(false)
	encoder.SetIndent("", indent)
	if err := encoder.Encode(value); err != nil {
		return nil, err
	}
	return bytes.TrimSuffix(buffer.Bytes(), []byte("\n")), nil
}

// Replace swaps in the new content as a whole, so that a crash cannot leave half a file.
func Replace(path string, content []byte) error {
	partial := path + ".tmp"
	if err := os.WriteFile(partial, content, 0o644); err != nil {
		return err
	}
	return os.Rename(partial, path)
}
