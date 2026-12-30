package cortex

import (
	"net/http"
	"net/url"
	"os"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/colony-2/c2j/pkg/cellregistry"
	"github.com/colony-2/jobdb/pkg/jobdb"
	"github.com/gorilla/mux"
)

func confirmedCellLifecycle(path string, upstream *url.URL) bool {
	if path == "" || (upstream.Path != "" && upstream.Path != "/") || upstream.RawQuery != "" || upstream.Fragment != "" {
		return false
	}
	file, err := os.Open(path)
	if err != nil {
		return false
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil || !info.Mode().IsRegular() || info.Size() > 4096 {
		return false
	}
	var record struct {
		Origin        string `json:"origin"`
		CellLifecycle string `json:"cellLifecycle"`
	}
	if err := decodeJSON(file, &record); err != nil {
		return false
	}
	return record.Origin == upstream.Scheme+"://"+upstream.Host && record.CellLifecycle == "verified"
}

func (s *Server) cellLifecycleSupport() string {
	if s.cellLifecycleConfirmed && s.callerCells != nil && s.callerCellRestore != nil {
		return "confirmed"
	}
	return "unconfirmed"
}

func (s *Server) cellLifecycle(restore bool) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		ctx, ok := callerContext(r)
		if !ok || len(r.Header.Values("X-JobDB-Lease-Token")) != 0 {
			writeError(w, jobdb.ErrCellForbidden)
			return
		}
		validators := r.Header.Values("If-Match")
		if len(validators) == 0 || (len(validators) == 1 && validators[0] == "") {
			writeError(w, jobdb.ErrCellPreconditionRequired)
			return
		}
		if len(validators) != 1 || !strongCellValidator(validators[0]) {
			writeError(w, jobdb.ErrInvalidCell)
			return
		}
		vars := mux.Vars(r)
		key := jobdb.CellKey{TenantID: vars["projectId"], CellID: vars["cellId"]}
		if !validLifecycleRouteID(key.TenantID) || !validLifecycleRouteID(key.CellID) {
			writeError(w, jobdb.ErrInvalidCell)
			return
		}
		if s.cellLifecycleSupport() != "confirmed" {
			writeJSON(w, http.StatusNotImplemented, errorResponse{Code: "cell_lifecycle_unconfirmed", Error: "Cell restore support has not been verified for this JobDB deployment."})
			return
		}

		var cell jobdb.Cell
		var err error
		expected := jobdb.CellRetired
		if restore {
			expected = jobdb.CellActive
			cell, err = cellregistry.UnarchiveCell(ctx, s.callerCellRestore, key, validators[0], cellregistry.UnarchiveOptions{RestoreSupportConfirmed: true})
		} else {
			cell, err = cellregistry.ArchiveCell(ctx, s.callerCells, key, validators[0])
		}
		if definitiveCellLifecycleError(err) {
			writeError(w, err)
			return
		}
		if err != nil || cell.TenantID != key.TenantID || cell.ID != key.CellID || cell.State != expected || cell.Revision == "" {
			writeJSON(w, http.StatusBadGateway, errorResponse{Code: "cell_lifecycle_outcome_unconfirmed", Error: "The change could not be confirmed. Refresh and check the cell before trying again."})
			return
		}
		writeCell(w, http.StatusOK, cell)
	}
}

func validLifecycleRouteID(value string) bool {
	return value != "" && value != "." && value != ".." && utf8.ValidString(value) &&
		strings.IndexFunc(value, func(char rune) bool {
			return unicode.IsSpace(char) || unicode.IsControl(char) || char == '/' || char == '\\'
		}) < 0
}

func definitiveCellLifecycleError(err error) bool {
	status, code, structured := jobdb.CellErrorStatus(err)
	return structured && (status >= 400 && status < 500 ||
		status == http.StatusNotImplemented && code == "cell_restore_unsupported" ||
		status == http.StatusServiceUnavailable && code == "project_unavailable")
}

func strongCellValidator(value string) bool {
	if len(value) < 3 || value[0] != '"' || value[len(value)-1] != '"' {
		return false
	}
	return strings.IndexFunc(value[1:len(value)-1], func(char rune) bool {
		return char <= ' ' || char == 0x7f || char == '"' || char == '\\' || char == ','
	}) < 0
}
