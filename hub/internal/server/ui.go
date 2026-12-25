package server

import (
	"io/fs"
	"net/http"
	"strings"
)

func (h *Hub) serveUI(w http.ResponseWriter, r *http.Request) error {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		return errNotFound
	}
	name := strings.TrimPrefix(r.URL.Path, "/")
	if name == "" {
		name = "index.html"
	}
	if info, err := fs.Stat(h.options.UI, name); err != nil || info.IsDir() {
		return errNotFound
	}
	header := w.Header()
	header.Set("X-Content-Type-Options", "nosniff")
	// Another site must not frame the page and trick the operator into a click on Block.
	header.Set("Content-Security-Policy", "frame-ancestors 'none'")
	header.Set("Cache-Control", "no-cache")
	if strings.HasPrefix(name, "assets/") {
		header.Set("Cache-Control", "public, max-age=31536000, immutable")
	}
	http.ServeFileFS(w, r, h.options.UI, name)
	return nil
}
