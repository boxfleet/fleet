//go:build ui

package ui

import (
	"embed"
	"io/fs"
)

//go:embed all:dist
var dist embed.FS

func Files() (fs.FS, error) { return fs.Sub(dist, "dist") }
