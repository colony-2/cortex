package cortex

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"sort"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/colony-2/c2j/pkg/gitprofile"
	"github.com/colony-2/c2j/pkg/hookpolicy"
	"github.com/colony-2/jobdb/pkg/jobdb"
	"github.com/gorilla/mux"
)

type adminEntry struct {
	Name     string          `json:"name"`
	Value    any             `json:"value,omitempty"`
	Source   string          `json:"source,omitempty"`
	Tenant   json.RawMessage `json:"tenant,omitempty"`
	Local    json.RawMessage `json:"local,omitempty"`
	Selector bool            `json:"selector,omitempty"`
}
type adminSnapshot struct {
	Revision         string       `json:"revision"`
	TenantRevision   *string      `json:"tenantRevision,omitempty"`
	Hooks            []adminEntry `json:"hooks"`
	Configs          []adminEntry `json:"configs"`
	Git              []adminEntry `json:"git"`
	SecretReferences []string     `json:"secretReferences"`
	SecretNames      *[]string    `json:"secretNames,omitempty"`
	SecretWrites     bool         `json:"secretWrites"`
	Repository       string       `json:"repository,omitempty"`
}

func (s *Server) handleAdminRead(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	panel := r.URL.Query().Get("panel")
	if r.URL.Query().Get("cellId") != "" && (panel == "configs" || panel == "git") {
		s.readCellSettings(w, r, panel)
		return
	}
	if panel == "hooks" || r.URL.Query().Get("cellId") != "" {
		s.readHooks(w, r)
		return
	}
	if panel == "secrets" {
		s.readTenantSecrets(w, r)
		return
	}
	if s.configuration == nil {
		writeHTTPError(w, 501, errors.New("configuration administration is unavailable"))
		return
	}
	snapshot, err := s.configuration.GetTenantConfiguration(r.Context(), s.tenantID(r))
	if err != nil {
		writeAdminError(w, err)
		return
	}
	out := adminSnapshot{Revision: snapshot.Revision, Hooks: []adminEntry{}, Configs: []adminEntry{}, Git: []adminEntry{}, SecretReferences: []string{}, SecretWrites: s.secretAdmin != nil}
	refs := map[string]bool{}
	view := hookpolicy.PolicyView{Tenant: hookpolicy.PolicySnapshot{TenantID: s.tenantID(r), Revision: snapshot.Revision, Value: snapshot.Values[hookpolicy.TenantKey]}}
	if entries, err := hookEntries(view); err == nil {
		out.Hooks = entries
		for _, row := range entries {
			addHookSecretReferences(refs, row.Value.(hookpolicy.Entry))
		}
	}
	for name, raw := range snapshot.Values {
		switch {
		case strings.HasPrefix(name, gitprofile.ProfilePrefix):
			profile, err := gitprofile.Decode(raw, false)
			if err != nil {
				writeHTTPError(w, 422, errors.New("stored Git profile is invalid"))
				return
			}
			out.Git = append(out.Git, adminEntry{Name: strings.TrimPrefix(name, gitprofile.ProfilePrefix), Value: profile, Source: "tenant"})
			addGitSecretReferences(refs, profile)
		case gitDefaultSelector(name):
			if err := validateGitDefault(raw); err != nil {
				writeHTTPError(w, 422, errors.New("stored Git profile default is invalid"))
				return
			}
			out.Git = append(out.Git, adminEntry{Name: name, Value: raw, Source: "tenant", Selector: true})
		case !ordinarySetting(name):
			// Internal policy/profile documents have dedicated validated views. Never
			// expose arbitrary reserved values through the general configuration editor.
		default:
			out.Configs = append(out.Configs, adminEntry{Name: name, Value: raw, Source: "tenant"})
		}
	}
	out.SecretReferences = sortedHookSecretReferences(refs)
	for _, entries := range [][]adminEntry{out.Hooks, out.Configs, out.Git} {
		sort.Slice(entries, func(i, j int) bool { return entries[i].Name < entries[j].Name })
	}
	writeJSON(w, 200, out)
}

func (s *Server) readTenantSecrets(w http.ResponseWriter, r *http.Request) {
	project := s.tenantID(r)
	out := adminSnapshot{Hooks: []adminEntry{}, Configs: []adminEntry{}, Git: []adminEntry{}, SecretReferences: []string{}, SecretWrites: s.secretAdmin != nil}
	if s.tenantSecretNames != nil && len(r.Header.Values("X-JobDB-Lease-Token")) == 0 {
		if names, err := s.tenantSecretNames(r.Context(), project); err == nil {
			out.SecretNames = &names
			writeJSON(w, http.StatusOK, out)
			return
		}
	}
	if s.configuration != nil {
		if snapshot, err := s.configuration.GetTenantConfiguration(r.Context(), project); err == nil {
			out.Revision = snapshot.Revision
			refs := map[string]bool{}
			view := hookpolicy.PolicyView{Tenant: hookpolicy.PolicySnapshot{TenantID: project, Revision: snapshot.Revision, Value: snapshot.Values[hookpolicy.TenantKey]}}
			if entries, err := view.Entries(""); err == nil {
				for _, entry := range entries {
					addHookSecretReferences(refs, entry.Effective)
				}
			}
			for name, raw := range snapshot.Values {
				if strings.HasPrefix(name, gitprofile.ProfilePrefix) {
					if profile, err := gitprofile.Decode(raw, false); err == nil {
						addGitSecretReferences(refs, profile)
					}
				}
			}
			out.SecretReferences = sortedHookSecretReferences(refs)
		}
	}
	writeJSON(w, http.StatusOK, out)
}

func addHookSecretReferences(refs map[string]bool, entry hookpolicy.Entry) {
	if entry.Perms.JobDB != nil {
		for _, name := range entry.Perms.JobDB.Secrets.Resolve {
			refs[name] = true
		}
	}
}

func addGitSecretReferences(refs map[string]bool, profile gitprofile.Profile) {
	for _, entry := range profile.Entries {
		if entry.SecretRef != "" {
			refs[entry.SecretRef] = true
		}
	}
}

func sortedHookSecretReferences(refs map[string]bool) []string {
	names := make([]string, 0, len(refs))
	for name := range refs {
		names = append(names, name)
	}
	sort.Strings(names)
	return names
}

type adminMutation struct {
	Name      string          `json:"name"`
	Selector  bool            `json:"selector,omitempty"`
	Operation string          `json:"operation"`
	Value     json.RawMessage `json:"value,omitempty"`
	Revision  *string         `json:"revision,omitempty"`
}

func (s *Server) handleAdminWrite(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	kind := mux.Vars(r)["kind"]
	if r.URL.Query().Get("cellId") != "" && (kind == "configs" || kind == "git") {
		s.writeCellSettings(w, r, kind)
		return
	}
	var req adminMutation
	if err := decodeRequest(w, r, &req); err != nil {
		writeHTTPError(w, 400, errors.New("invalid administration request"))
		return
	}
	if req.Name == "" {
		writeHTTPError(w, 400, errors.New("name is required"))
		return
	}
	if kind == "hooks" {
		s.writeHook(w, r, req)
		return
	}
	if r.URL.Query().Get("cellId") != "" {
		writeHTTPError(w, 400, errors.New("this setting is tenant-wide; edit it in Admin"))
		return
	}
	if kind == "secrets" {
		s.writeSecret(w, r, req)
		return
	}
	if s.configuration == nil {
		writeHTTPError(w, 501, errors.New("configuration administration is unavailable"))
		return
	}
	if req.Revision == nil {
		writeHTTPError(w, 400, errors.New("configuration revision is required; refresh before editing"))
		return
	}
	snapshot, err := s.configuration.GetTenantConfiguration(r.Context(), s.tenantID(r))
	if err != nil {
		writeAdminError(w, err)
		return
	}
	if snapshot.Revision != *req.Revision {
		writeAdminError(w, jobdb.ErrConfigurationRevisionMismatch)
		return
	}
	key, value, remove := req.Name, req.Value, req.Operation == "remove"
	switch kind {
	case "configs", "git":
		key, value, err = settingMutation(kind, req)
	default:
		err = errors.New("unknown administration category")
	}
	if err != nil {
		writeHTTPError(w, 400, err)
		return
	}
	var revision string
	if remove {
		revision, err = s.configuration.RemoveTenantConfigurationValue(r.Context(), jobdb.RemoveTenantConfigurationValueRequest{TenantID: s.tenantID(r), Name: key, ExpectedRevision: req.Revision})
	} else {
		revision, err = s.configuration.SetTenantConfigurationValue(r.Context(), jobdb.SetTenantConfigurationValueRequest{TenantID: s.tenantID(r), Name: key, Value: value, ExpectedRevision: req.Revision})
	}
	if err != nil {
		writeAdminError(w, err)
		return
	}
	writeJSON(w, 200, map[string]string{"revision": revision})
}
func writeAdminError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, jobdb.ErrConfigurationRevisionMismatch):
		writeHTTPError(w, 409, errors.New("settings changed; refresh and review before saving again"))
	case errors.Is(err, jobdb.ErrInvalidConfigurationRequest), errors.Is(err, jobdb.ErrConfigurationTooLarge):
		writeHTTPError(w, 400, errors.New("invalid configuration name, value, or size"))
	case errors.Is(err, jobdb.ErrConfigurationForbidden):
		writeHTTPError(w, 403, errors.New("configuration access forbidden"))
	case errors.Is(err, jobdb.ErrCellNotFound):
		writeHTTPError(w, 404, errors.New("cell not found"))
	case errors.Is(err, jobdb.ErrScopedConfigurationUnsupported):
		writeHTTPError(w, 501, errors.New("scoped configuration is unavailable"))
	default:
		writeHTTPError(w, 502, errors.New("configuration administration failed"))
	}
}

type secretAdmin interface {
	SetDevSecret(context.Context, string, string, string) error
	RemoveDevSecret(context.Context, string, string) error
}

var adminSecretName = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_-]{0,255}$`)

func (s *Server) writeSecret(w http.ResponseWriter, r *http.Request, req adminMutation) {
	if s.secretAdmin == nil {
		writeHTTPError(w, 501, errors.New("secret administration is unavailable"))
		return
	}
	if !adminSecretName.MatchString(req.Name) {
		writeHTTPError(w, 400, errors.New("invalid secret name"))
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	var err error
	switch req.Operation {
	case "set":
		var value *string
		if json.Unmarshal(req.Value, &value) != nil || value == nil {
			writeHTTPError(w, 400, errors.New("secret value must be a string"))
			return
		}
		err = s.secretAdmin.SetDevSecret(ctx, s.tenantID(r), req.Name, *value)
	case "remove":
		err = s.secretAdmin.RemoveDevSecret(ctx, s.tenantID(r), req.Name)
	default:
		writeHTTPError(w, 400, errors.New("unsupported secret operation"))
		return
	}
	// Never forward provider error text: it can contain supplied credentials.
	if err != nil {
		writeHTTPError(w, 502, errors.New("secret update failed; verify that JobDB has a writable secret store configured"))
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// remoteSecretAdmin uses JobDB's development API, not the portable runtime.
type remoteSecretAdmin struct {
	base   string
	client *http.Client
}

func (a *remoteSecretAdmin) ListDevSecretNames(ctx context.Context, tenant string) ([]string, error) {
	limits := (jobdb.SecretLimits{}).WithDefaults()
	ctx, cancel := context.WithTimeout(ctx, limits.LookupTimeout)
	defer cancel()
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, a.base+"/dev/v1/tenants/"+url.PathEscape(tenant)+"/secrets/list", nil)
	if err != nil {
		return nil, errors.New("invalid secret inventory request")
	}
	response, err := a.do(request)
	if err != nil {
		return nil, err
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("secret inventory HTTP %d", response.StatusCode)
	}
	raw, err := io.ReadAll(io.LimitReader(response.Body, limits.MaxResponseBytes+1))
	var names []string
	if err != nil || int64(len(raw)) > limits.MaxResponseBytes || !utf8.Valid(raw) || json.Unmarshal(raw, &names) != nil || names == nil {
		return nil, errors.New("invalid secret inventory response")
	}
	for index, name := range names {
		if name == "" || (index > 0 && names[index-1] >= name) {
			return nil, errors.New("invalid secret inventory response")
		}
	}
	return names, nil
}

func (a *remoteSecretAdmin) SetDevSecret(ctx context.Context, tenant, name, value string) error {
	return a.write(ctx, tenant, "set", map[string]string{"name": name, "value": value})
}
func (a *remoteSecretAdmin) RemoveDevSecret(ctx context.Context, tenant, name string) error {
	return a.write(ctx, tenant, "remove", map[string]string{"name": name})
}
func (a *remoteSecretAdmin) write(ctx context.Context, tenant, op string, body map[string]string) error {
	raw, _ := json.Marshal(body)
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, a.base+"/dev/v1/tenants/"+url.PathEscape(tenant)+"/secrets/"+op, bytes.NewReader(raw))
	if err != nil {
		return errors.New("invalid secret request")
	}
	req.Header.Set("Content-Type", "application/json")
	response, err := a.do(req)
	if err != nil {
		return err
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusNoContent {
		return fmt.Errorf("secret administration HTTP %d", response.StatusCode)
	}
	return nil
}

func (a *remoteSecretAdmin) do(request *http.Request) (*http.Response, error) {
	client := *a.client
	client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	response, err := client.Do(request)
	if err != nil {
		return nil, errors.New("secret administration unavailable")
	}
	return response, nil
}
