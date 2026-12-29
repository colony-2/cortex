package cortex

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"mime"
	"net/http"
	"strconv"
	"unicode/utf8"

	"github.com/colony-2/c2j/pkg/cellsecret"
	"github.com/colony-2/jobdb/pkg/jobdb"
	"github.com/gorilla/mux"
)

type cellSecretMetadata struct {
	Name     string `json:"name"`
	Revision string `json:"revision"`
}

type cellSecretInventory struct {
	Overrides []cellSecretMetadata `json:"overrides"`
}

func (s *Server) handleCellSecretOverrides(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	ctx, ok := callerContext(r)
	if !ok || len(r.Header.Values("X-JobDB-Lease-Token")) != 0 {
		writeCellSecretError(w, jobdb.ErrCellSecretAdminDenied)
		return
	}
	client := cellsecret.New(s.callerCellSecrets)
	scope := mux.Vars(r)
	project, cell := scope["projectId"], scope["cellId"]
	if r.Method == http.MethodGet {
		items, err := client.List(ctx, project, cell)
		if err != nil {
			writeCellSecretError(w, err)
			return
		}
		result := cellSecretInventory{Overrides: make([]cellSecretMetadata, 0, len(items))}
		for _, item := range items {
			result.Overrides = append(result.Overrides, cellSecretMetadata{Name: item.Name, Revision: item.Revision})
		}
		writeJSON(w, http.StatusOK, result)
		return
	}

	body, err := readCellSecretMutation(w, r)
	if err == nil {
		switch body["operation"] {
		case "add":
			_, err = client.Set(ctx, project, cell, body["name"], body["value"], cellsecret.SetOptions{IfAbsent: true})
		case "replace":
			_, err = client.Set(ctx, project, cell, body["name"], body["value"], cellsecret.SetOptions{ExpectedRevision: body["revision"]})
		case "remove":
			err = client.Remove(ctx, project, cell, body["name"], cellsecret.RemoveOptions{ExpectedRevision: body["revision"]})
		}
	}
	if err != nil {
		writeCellSecretError(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func readCellSecretMutation(w http.ResponseWriter, r *http.Request) (map[string]string, error) {
	invalid := jobdb.ErrInvalidSecretRequest
	mediaType, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if err != nil || mediaType != "application/json" {
		return nil, invalid
	}
	limit := (jobdb.SecretLimits{}).WithDefaults().MaxResponseBytes + 4096
	raw, err := io.ReadAll(http.MaxBytesReader(w, r.Body, limit))
	if err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			return nil, jobdb.ErrSecretRequestTooLarge
		}
		return nil, invalid
	}
	if !utf8.Valid(raw) || !validCellSecretUnicodeEscapes(raw) {
		return nil, invalid
	}
	decoder := json.NewDecoder(bytes.NewReader(raw))
	opening, err := decoder.Token()
	if err != nil || opening != json.Delim('{') {
		return nil, invalid
	}
	body := make(map[string]string, 4)
	for decoder.More() {
		field, err := decoder.Token()
		if err != nil {
			return nil, invalid
		}
		key, ok := field.(string)
		if !ok || (key != "operation" && key != "name" && key != "value" && key != "revision") {
			return nil, invalid
		}
		var value *string
		if _, seen := body[key]; seen || decoder.Decode(&value) != nil || value == nil {
			return nil, invalid
		}
		body[key] = *value
	}
	closing, err := decoder.Token()
	if err != nil || closing != json.Delim('}') || body["name"] == "" {
		return nil, invalid
	}
	if _, err := decoder.Token(); err != io.EOF {
		return nil, invalid
	}
	_, hasValue := body["value"]
	revision, hasRevision := body["revision"]
	switch body["operation"] {
	case "add":
		if hasValue && !hasRevision {
			return body, nil
		}
	case "replace":
		if hasValue && revision != "" {
			return body, nil
		}
	case "remove":
		if !hasValue && revision != "" {
			return body, nil
		}
	}
	return nil, invalid
}

func validCellSecretUnicodeEscapes(raw []byte) bool {
	for len(raw) != 0 {
		index := bytes.IndexByte(raw, '\\')
		if index < 0 {
			return true
		}
		raw = raw[index+1:]
		if len(raw) == 0 {
			return false
		}
		if raw[0] != 'u' {
			raw = raw[1:]
			continue
		}
		if len(raw) < 5 {
			return false
		}
		unit, err := strconv.ParseUint(string(raw[1:5]), 16, 16)
		if err != nil || (unit >= 0xdc00 && unit <= 0xdfff) {
			return false
		}
		raw = raw[5:]
		if unit >= 0xd800 && unit <= 0xdbff {
			if len(raw) < 6 || raw[0] != '\\' || raw[1] != 'u' {
				return false
			}
			low, err := strconv.ParseUint(string(raw[2:6]), 16, 16)
			if err != nil || low < 0xdc00 || low > 0xdfff {
				return false
			}
			raw = raw[6:]
		}
	}
	return true
}

func writeCellSecretError(w http.ResponseWriter, err error) {
	status, message := http.StatusBadGateway, "Cell secret administration failed"
	switch {
	case errors.Is(err, jobdb.ErrCellSecretAdminDenied):
		status, message = http.StatusForbidden, "Cell secret access denied"
	case errors.Is(err, jobdb.ErrCellSecretPreconditionFailed):
		status, message = http.StatusPreconditionFailed, "Cell secret override changed"
	case errors.Is(err, jobdb.ErrCellNotFound):
		status, message = http.StatusNotFound, "Cell or secret override endpoint not found"
	case errors.Is(err, jobdb.ErrCellSecretAdminUnsupported):
		status, message = http.StatusNotImplemented, "Cell secret administration is not supported"
	case errors.Is(err, jobdb.ErrSecretsUnavailable):
		status, message = http.StatusServiceUnavailable, "Cell secret administration is unavailable"
	case errors.Is(err, jobdb.ErrSecretRequestTooLarge):
		status, message = http.StatusRequestEntityTooLarge, "Cell secret request is too large"
	case errors.Is(err, jobdb.ErrInvalidSecretRequest):
		status, message = http.StatusBadRequest, "Invalid cell secret request"
	}
	writeJSON(w, status, errorResponse{Error: message})
}
