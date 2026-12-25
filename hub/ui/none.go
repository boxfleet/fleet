//go:build !ui

package ui

import "io/fs"

func Files() (fs.FS, error) { return nil, nil }
