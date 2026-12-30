package cortex

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"sort"
	"strings"

	"github.com/colony-2/c2j/pkg/gitprofile"
	"github.com/colony-2/jobdb/pkg/jobdb"
)

type callerAuthorization struct{}

func callerContext(r *http.Request) (context.Context, bool) {
	authorization := r.Header.Values("Authorization")
	if len(authorization) != 1 || strings.TrimSpace(authorization[0]) == "" {
		return r.Context(), false
	}
	return context.WithValue(r.Context(), callerAuthorization{}, authorization[0]), true
}

type callerTransport struct {
	origin *url.URL
	base   http.RoundTripper
}

func (transport callerTransport) RoundTrip(request *http.Request) (*http.Response, error) {
	authorization, ok := request.Context().Value(callerAuthorization{}).(string)
	if !ok || request.URL.Scheme != transport.origin.Scheme || request.URL.Host != transport.origin.Host {
		return nil, jobdb.ErrConfigurationForbidden
	}
	forwarded := request.Clone(request.Context())
	if authorization == "" {
		forwarded.Header.Del("Authorization")
	} else {
		forwarded.Header.Set("Authorization", authorization)
	}
	return transport.base.RoundTrip(forwarded)
}

func gitDefaultSelector(name string) bool {
	return name == gitprofile.ReadOnlyKey || name == gitprofile.ReadWriteKey
}

func ordinarySetting(name string) bool {
	return !strings.HasPrefix(name, "_c2j_") && !gitDefaultSelector(name)
}

func validateGitDefault(value json.RawMessage) error {
	var name *string
	if json.Unmarshal(value, &name) != nil {
		return errors.New("Git profile default must be a profile name or null")
	}
	if name != nil {
		_, err := gitprofile.Key(*name)
		return err
	}
	return nil
}

func settingMutation(panel string, req adminMutation) (string, json.RawMessage, error) {
	remove := req.Operation == "remove"
	if req.Name == "" || (!remove && (req.Operation != "set" || !json.Valid(req.Value))) {
		return "", nil, errors.New("a name and a valid setting operation are required")
	}
	if panel == "configs" {
		if !ordinarySetting(req.Name) {
			return "", nil, errors.New("reserved configuration names cannot be edited here")
		}
		return req.Name, req.Value, nil
	}
	if req.Selector {
		if !gitDefaultSelector(req.Name) {
			return "", nil, errors.New("unknown Git profile default")
		}
		if !remove {
			if err := validateGitDefault(req.Value); err != nil {
				return "", nil, err
			}
		}
		return req.Name, req.Value, nil
	}
	key, err := gitprofile.Key(req.Name)
	if err != nil || remove {
		return key, nil, err
	}
	profile, err := gitprofile.Decode(req.Value, false)
	if err != nil {
		return "", nil, err
	}
	value, err := json.Marshal(profile)
	return key, value, err
}

func (s *Server) scopedSettingsTarget(w http.ResponseWriter, r *http.Request, panel string) (context.Context, jobdb.Cell, bool) {
	ctx := r.Context()
	if panel == "configs" && len(r.Header.Values("X-JobDB-Lease-Token")) != 0 {
		writeAdminError(w, jobdb.ErrConfigurationForbidden)
		return ctx, jobdb.Cell{}, false
	}
	registry := s.cells
	if s.callerCells != nil {
		var ok bool
		ctx, ok = callerContext(r)
		if panel == "configs" && len(r.Header.Values("Authorization")) == 0 {
			ctx = context.WithValue(ctx, callerAuthorization{}, "")
		} else if !ok {
			writeAdminError(w, jobdb.ErrConfigurationForbidden)
			return ctx, jobdb.Cell{}, false
		}
		registry = s.callerCells
	}
	if s.cellConfiguration == nil || s.cellDefaults == nil {
		writeAdminError(w, jobdb.ErrScopedConfigurationUnsupported)
		return ctx, jobdb.Cell{}, false
	}
	key := jobdb.CellKey{TenantID: s.tenantID(r), CellID: r.URL.Query().Get("cellId")}
	cell, err := registry.GetCell(ctx, key)
	if err != nil {
		writeError(w, err)
		return ctx, jobdb.Cell{}, false
	}
	if cell.ID != key.CellID || cell.TenantID != key.TenantID {
		writeAdminError(w, jobdb.ErrCellNotFound)
		return ctx, jobdb.Cell{}, false
	}
	return ctx, cell, true
}

func (s *Server) readCellSettings(w http.ResponseWriter, r *http.Request, panel string) {
	ctx, cell, ok := s.scopedSettingsTarget(w, r, panel)
	if !ok {
		return
	}
	key := jobdb.CellKey{TenantID: s.tenantID(r), CellID: cell.ID}
	local, err := s.cellConfiguration.GetCellConfiguration(ctx, key)
	if err != nil {
		writeAdminError(w, err)
		return
	}
	tenant, err := s.cellDefaults.GetTenantConfiguration(ctx, key.TenantID)
	if err != nil {
		writeAdminError(w, err)
		return
	}
	entries, err := projectSettings(panel, tenant.Values, local.Values)
	if err != nil {
		writeHTTPError(w, 422, err)
		return
	}
	out := adminSnapshot{Revision: local.Revision, TenantRevision: &tenant.Revision, Repository: cell.Repo, Hooks: []adminEntry{}, Git: []adminEntry{}, Configs: []adminEntry{}, SecretReferences: []string{}}
	if panel == "git" {
		out.Git = entries
	} else {
		out.Configs = entries
	}
	writeJSON(w, 200, out)
}

func projectSettings(panel string, tenant, local map[string]json.RawMessage) ([]adminEntry, error) {
	names := map[string]bool{}
	for _, layer := range []map[string]json.RawMessage{tenant, local} {
		for key := range layer {
			if panel == "configs" && ordinarySetting(key) || panel == "git" && (gitDefaultSelector(key) || strings.HasPrefix(key, gitprofile.ProfilePrefix)) {
				names[key] = true
			}
		}
	}
	entries := make([]adminEntry, 0, len(names))
	for key := range names {
		entry := adminEntry{Name: key, Tenant: tenant[key], Local: local[key], Selector: gitDefaultSelector(key), Source: "tenant"}
		if panel == "git" {
			entry.Name = strings.TrimPrefix(key, gitprofile.ProfilePrefix)
			for _, value := range []*json.RawMessage{&entry.Tenant, &entry.Local} {
				if *value == nil {
					continue
				}
				if entry.Selector {
					if validateGitDefault(*value) != nil {
						return nil, errors.New("stored Git profile default is invalid")
					}
				} else {
					profile, err := gitprofile.Decode(*value, false)
					if err != nil {
						return nil, errors.New("stored Git profile is invalid")
					}
					*value, err = json.Marshal(profile)
					if err != nil {
						return nil, errors.New("stored Git profile is invalid")
					}
				}
			}
		}
		entry.Value = entry.Tenant
		if entry.Local != nil {
			entry.Source, entry.Value = "cell", entry.Local
		}
		entries = append(entries, entry)
	}
	sort.Slice(entries, func(i, j int) bool { return entries[i].Name < entries[j].Name })
	return entries, nil
}

func allowsCellConfigWriteOrigin(r *http.Request) bool {
	if len(r.Header.Values("Origin")) > 1 || len(r.Header.Values("Sec-Fetch-Site")) > 1 {
		return false
	}
	return r.Header.Get("Sec-Fetch-Site") == "same-origin" || sameProjectOrigin(r)
}

func (s *Server) writeCellSettings(w http.ResponseWriter, r *http.Request, panel string) {
	if panel == "configs" && !allowsCellConfigWriteOrigin(r) {
		writeAdminError(w, jobdb.ErrConfigurationForbidden)
		return
	}
	ctx, cell, ok := s.scopedSettingsTarget(w, r, panel)
	if !ok {
		return
	}
	var req adminMutation
	if err := decodeRequest(w, r, &req); err != nil || req.Revision == nil {
		writeHTTPError(w, 400, errors.New("a valid administration request and configuration revision are required"))
		return
	}
	name, value, err := settingMutation(panel, req)
	if err != nil {
		writeHTTPError(w, 400, err)
		return
	}
	key := jobdb.CellKey{TenantID: s.tenantID(r), CellID: cell.ID}
	var revision string
	if req.Operation == "remove" {
		revision, err = s.cellConfiguration.RemoveCellConfigurationValue(ctx, jobdb.RemoveCellConfigurationValueRequest{CellKey: key, Name: name, ExpectedRevision: *req.Revision})
	} else {
		revision, err = s.cellConfiguration.SetCellConfigurationValue(ctx, jobdb.SetCellConfigurationValueRequest{CellKey: key, Name: name, Value: value, ExpectedRevision: *req.Revision})
	}
	if err != nil {
		writeAdminError(w, err)
		return
	}
	writeJSON(w, 200, map[string]string{"revision": revision})
}
