package cortex

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"sort"

	"github.com/colony-2/c2j/pkg/hookpolicy"
	"github.com/colony-2/jobdb/pkg/jobdb"
)

func (s *Server) hookView(w http.ResponseWriter, r *http.Request) (context.Context, hookpolicy.Editor, hookpolicy.PolicyView, string, bool) {
	ctx := r.Context()
	editor := hookpolicy.Editor{TenantAdmin: s.configuration}
	tenantID := s.tenantID(r)
	var view hookpolicy.PolicyView
	var repo string
	var err error
	if r.URL.Query().Get("cellId") == "" {
		view.Tenant, err = editor.ReadTenant(ctx, tenantID)
	} else {
		caller, cell, ok := s.scopedSettingsTarget(w, r, "hooks")
		if !ok {
			return ctx, editor, view, "", false
		}
		ctx = caller
		editor = hookpolicy.Editor{TenantAdmin: s.cellDefaults, CellAdmin: s.cellConfiguration}
		view, err = editor.ReadCellView(ctx, jobdb.CellKey{TenantID: tenantID, CellID: cell.ID})
		repo = cell.Repo
	}
	if err != nil {
		writeAdminError(w, err)
	}
	return ctx, editor, view, repo, err == nil
}

func hookEntries(view hookpolicy.PolicyView) ([]adminEntry, error) {
	selected, err := view.Entries("")
	if err != nil {
		return nil, err
	}
	tenant, err := view.Tenant.Document()
	if err != nil {
		return nil, err
	}
	var local *hookpolicy.Document
	if view.Cell != nil {
		local, err = view.Cell.Document()
		if err != nil {
			return nil, err
		}
	}
	entries := make([]adminEntry, 0, len(selected))
	for path, preview := range selected {
		row := adminEntry{Name: path, Value: preview.Effective, Source: preview.Source}
		if tenant != nil {
			if entry, present := tenant.Hooks[path]; present {
				row.Tenant, err = json.Marshal(entry)
				if err != nil {
					return nil, err
				}
			}
		}
		if local != nil {
			if entry, present := local.Hooks[path]; present {
				row.Local, err = json.Marshal(entry)
				if err != nil {
					return nil, err
				}
			}
		}
		entries = append(entries, row)
	}
	sort.Slice(entries, func(i, j int) bool { return entries[i].Name < entries[j].Name })
	return entries, nil
}

func (s *Server) readHooks(w http.ResponseWriter, r *http.Request) {
	_, _, view, repo, ok := s.hookView(w, r)
	if !ok {
		return
	}
	entries, err := hookEntries(view)
	if err != nil {
		writeHTTPError(w, 422, errors.New("stored hook policy is invalid"))
		return
	}
	refs := map[string]bool{}
	for _, row := range entries {
		addHookSecretReferences(refs, row.Value.(hookpolicy.Entry))
	}
	out := adminSnapshot{Revision: view.Tenant.Revision, Repository: repo, Hooks: entries, Configs: []adminEntry{}, Git: []adminEntry{}, SecretReferences: sortedHookSecretReferences(refs)}
	if view.Cell != nil {
		out.Revision = view.Cell.Revision
		out.TenantRevision = &view.Tenant.Revision
	}
	writeJSON(w, 200, out)
}

func (s *Server) writeHook(w http.ResponseWriter, r *http.Request, req adminMutation) {
	cell := r.URL.Query().Get("cellId") != ""
	if req.Selector || req.Revision == nil || *req.Revision == "" {
		writeHTTPError(w, 400, errors.New("a hook policy revision is required"))
		return
	}
	operation := req.Operation
	switch {
	case operation == "set", operation == "clear", cell && operation == "inherit":
	case !cell && operation == "remove":
		operation = hookpolicy.DeleteTenantEntry
	default:
		writeHTTPError(w, 400, errors.New("unsupported hook operation for this scope"))
		return
	}
	path, err := hookpolicy.Path(req.Name)
	if err != nil {
		writeHTTPError(w, 400, err)
		return
	}
	edit := hookpolicy.PolicyEdit{Hook: path, Operation: operation}
	if operation == "set" {
		var entry hookpolicy.Entry
		if err := hookpolicy.Decode(req.Value, &entry); err != nil {
			writeHTTPError(w, 400, err)
			return
		}
		if err := entry.Validate(); err != nil {
			writeHTTPError(w, 400, err)
			return
		}
		edit.Entry = &entry
	}
	ctx, editor, view, _, ok := s.hookView(w, r)
	if !ok {
		return
	}
	from := view.Tenant
	if view.Cell != nil {
		from = *view.Cell
	}
	if from.Revision != *req.Revision {
		writeAdminError(w, jobdb.ErrConfigurationRevisionMismatch)
		return
	}
	if _, err := view.Entries(""); err != nil {
		writeHTTPError(w, 422, errors.New("stored hook policy is invalid"))
		return
	}
	updated, err := editor.Apply(ctx, from, edit)
	if errors.Is(err, hookpolicy.ErrTenantEntryNotFound) {
		writeHTTPError(w, 404, errors.New("tenant hook entry not found"))
		return
	}
	if err != nil {
		writeAdminError(w, err)
		return
	}
	writeJSON(w, 200, map[string]string{"revision": updated.Revision})
}
