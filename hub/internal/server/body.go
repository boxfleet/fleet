package server

import (
	"bytes"
	"compress/gzip"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	"time"
)

const (
	maxBody     = 8 << 20
	bodyTimeout = 30 * time.Second
)

func isJSON(r *http.Request) bool {
	return strings.HasPrefix(r.Header.Get("Content-Type"), "application/json")
}

func readBody(w http.ResponseWriter, r *http.Request) ([]byte, error) {
	control := http.NewResponseController(w)
	_ = control.SetReadDeadline(time.Now().Add(bodyTimeout))
	defer func() { _ = control.SetReadDeadline(time.Time{}) }()

	body, err := readLimited(http.MaxBytesReader(w, r.Body, maxBody))
	if err != nil || r.Header.Get("Content-Encoding") != "gzip" {
		return body, err
	}
	unzipped, err := gzip.NewReader(bytes.NewReader(body))
	if err != nil {
		return nil, badRequest("The body is not gzip.")
	}
	return readLimited(unzipped)
}

func readLimited(reader io.Reader) ([]byte, error) {
	body, err := io.ReadAll(io.LimitReader(reader, maxBody+1))
	var tooLarge *http.MaxBytesError
	if errors.As(err, &tooLarge) || len(body) > maxBody {
		return nil, &httpError{http.StatusRequestEntityTooLarge, "The body is too large."}
	}
	if err != nil {
		return nil, badRequest("The body is incomplete.")
	}
	return body, nil
}

// readJSON answers a body with a wrong field type with the message that names the right fields.
func readJSON[T any](w http.ResponseWriter, r *http.Request, usage string) (T, error) {
	var value T
	if !isJSON(r) {
		return value, &httpError{http.StatusUnsupportedMediaType, "Send application/json."}
	}
	body, err := readBody(w, r)
	if err != nil {
		return value, err
	}
	if err := json.Unmarshal(body, &value); err != nil {
		var mismatch *json.UnmarshalTypeError
		if errors.As(err, &mismatch) && mismatch.Field != "" {
			return value, badRequest(usage)
		}
		return value, badRequest("The body is not a JSON object.")
	}
	return value, nil
}
