package cortex

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/colony-2/c2j/pkg/gitprofile"
	"github.com/colony-2/colony2/server/internal/testjobdb"
	"github.com/colony-2/jobdb/pkg/jobdb"
	"github.com/colony-2/jobdb/pkg/jobdb/runtime/remote"
	"github.com/colony-2/jobdb/pkg/jobdb/runtime/toy"
	"github.com/stretchr/testify/require"
)

func TestAdminCellSettingsHTTPPolicyAndInheritance(t *testing.T) {
	const tenant, other = "tenant", "other"
	store := toy.New(toy.WithProjects(testjobdb.Projects(tenant, other)), toy.WithConfigurationLimits(jobdb.ConfigurationLimits{MaxEntries: 9}))
	ctx := jobdb.WithTenantConfigurationPolicy(testjobdb.Context(context.Background()), func(string, jobdb.TenantConfigurationAction) bool { return true })
	cell, err := store.CreateCell(ctx, jobdb.CreateCellRequest{TenantID: tenant, Name: "owner", Repo: "github.com/acme/owner"})
	require.NoError(t, err)
	peer, err := store.CreateCell(ctx, jobdb.CreateCellRequest{TenantID: tenant, Name: "peer", Repo: "github.com/acme/peer"})
	require.NoError(t, err)
	foreign, err := store.CreateCell(ctx, jobdb.CreateCellRequest{TenantID: other, Name: "foreign", Repo: "github.com/acme/foreign"})
	require.NoError(t, err)
	tenantSet := func(name, raw string) {
		_, err := store.SetTenantConfigurationValue(ctx, jobdb.SetTenantConfigurationValueRequest{TenantID: tenant, Name: name, Value: json.RawMessage(raw)})
		require.NoError(t, err)
	}
	profile := `{"version":1,"entries":[{"url":"https://github.com/acme/","username":"git","secret_ref":"credential-name"}]}`
	tenantSet("ordinary", `{"inherited":true}`)
	tenantSet("_c2j_git_profile_read", profile)
	tenantSet("git-profile-ro", `"read"`)
	tenantSet("_c2j_unrelated", `"not-for-admin"`)
	tenantSet("nullable", `"non-null"`)

	native := remote.NewServer(store)
	var seenMu sync.Mutex
	var seen []string
	observed := func() []string {
		seenMu.Lock()
		defer seenMu.Unlock()
		return append([]string(nil), seen...)
	}
	redirectDestination := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		t.Error("caller request followed a JobDB redirect")
		w.WriteHeader(500)
	}))
	defer redirectDestination.Close()
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		auth := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")
		if r.Header.Get("X-User-Email") != "" || r.Header.Get("Cookie") != "" {
			t.Error("forwarded unverified identity")
		}
		seenMu.Lock()
		seen = append(seen, auth+" "+r.Method+" "+r.URL.Path)
		seenMu.Unlock()
		if auth == "redirect" && strings.HasSuffix(r.URL.Path, "/configuration") {
			http.Redirect(w, r, redirectDestination.URL, http.StatusTemporaryRedirect)
			return
		}
		principal := auth
		if principal == "" {
			principal = "registry-reader"
		}
		callerCtx := jobdb.WithCellAuthority(r.Context(), jobdb.CellAuthority{Principal: principal, TenantID: "*", Permissions: map[string]bool{"cells.get": true}})
		policyCtx := jobdb.WithTenantConfigurationPolicy(callerCtx, func(id string, action jobdb.TenantConfigurationAction) bool {
			return id == tenant && (auth == "all" || auth == string(action))
		})
		if strings.HasSuffix(r.URL.Path, "/configuration") && !strings.Contains(r.URL.Path, "/cells/") {
			if jobdb.AuthorizeTenantConfigurationAction(policyCtx, strings.Split(r.URL.Path, "/")[3], jobdb.TenantConfigurationRead) != nil {
				w.WriteHeader(403)
				return
			}
		}
		native.ServeHTTP(w, r.WithContext(policyCtx))
	}))
	defer upstream.Close()
	service := &http.Client{Transport: inboxHTTPTransport(func(req *http.Request) (*http.Response, error) {
		t.Error("scoped operation used the configured service transport")
		return nil, jobdb.ErrConfigurationForbidden
	})}
	cortex, err := NewRemoteServer(Config{JobDBURL: upstream.URL, HTTPClient: service, WorkingDir: writeC2JConfig(t)})
	require.NoError(t, err)
	request := func(target jobdb.Cell, tenantID, panel, auth, body string, want int) *httptest.ResponseRecorder {
		t.Helper()
		method := http.MethodGet
		path := "/api/projects/" + tenantID + "/admin"
		if body != "" {
			method, path = http.MethodPost, path+"/"+panel
		}
		req := httptest.NewRequest(method, path+"?cellId="+target.ID+"&panel="+panel, strings.NewReader(body))
		if auth != "" {
			req.Header.Set("Authorization", "Bearer "+auth)
		}
		req.Header.Set("X-User-Email", "all@example.test")
		req.Header.Set("Cookie", "colony2:user:email=all@example.test")
		res := httptest.NewRecorder()
		cortex.ServeHTTP(res, req)
		require.Equal(t, want, res.Code, res.Body.String())
		return res
	}
	read := func(target jobdb.Cell, panel string) adminSnapshot {
		t.Helper()
		res := request(target, tenant, panel, "read", "", 200)
		var snapshot adminSnapshot
		require.NoError(t, json.Unmarshal(res.Body.Bytes(), &snapshot))
		return snapshot
	}
	mutation := func(name, operation, revision string, value json.RawMessage, selector bool) string {
		raw, err := json.Marshal(adminMutation{Name: name, Operation: operation, Revision: &revision, Value: value, Selector: selector})
		require.NoError(t, err)
		return string(raw)
	}

	request(cell, tenant, "configs", "", "", 403)
	request(cell, tenant, "configs", "set", "", 403)
	path := "/v1/tenants/" + tenant + "/cells/" + cell.ID
	require.Equal(t, []string{" GET " + path, " GET " + path + "/configuration", "set GET " + path, "set GET " + path + "/configuration"}, observed())
	request(cell, tenant, "configs", "redirect", "", 502)
	request(foreign, other, "configs", "read", "", 403)
	request(foreign, tenant, "configs", "read", "", 404)
	for _, target := range []jobdb.Cell{cell, peer} {
		initial := read(target, "configs")
		require.Len(t, initial.Configs, 2)
		require.Empty(t, initial.Hooks)
		require.Empty(t, initial.Git)
		set := mutation("ordinary", "set", initial.Revision, json.RawMessage(`false`), false)
		request(target, tenant, "configs", "read", set, 403)
		require.Equal(t, initial.Revision, read(target, "configs").Revision)
		request(target, tenant, "configs", "set", set, 200)
		request(target, tenant, "configs", "set", set, 409)
		changed := read(target, "configs")
		require.Equal(t, initial.TenantRevision, changed.TenantRevision)
		require.Equal(t, "cell", changed.Configs[1].Source)
		require.JSONEq(t, `{"inherited":true}`, string(changed.Configs[1].Tenant))
		require.JSONEq(t, `false`, string(changed.Configs[1].Local))
		remove := mutation("ordinary", "remove", changed.Revision, nil, false)
		request(target, tenant, "configs", "set", remove, 403)
		require.Equal(t, changed.Revision, read(target, "configs").Revision)
		request(target, tenant, "configs", "remove", remove, 200)
		require.Equal(t, "tenant", read(target, "configs").Configs[1].Source)
	}
	foreignLocal, err := store.GetCellConfiguration(ctx, jobdb.CellKey{TenantID: other, CellID: foreign.ID})
	require.NoError(t, err)
	request(foreign, other, "configs", "set", mutation("ordinary", "set", foreignLocal.Revision, json.RawMessage(`0`), false), 403)
	request(foreign, other, "configs", "remove", mutation("ordinary", "remove", foreignLocal.Revision, nil, false), 403)
	foreignAfter, err := store.GetCellConfiguration(ctx, jobdb.CellKey{TenantID: other, CellID: foreign.ID})
	require.NoError(t, err)
	require.Equal(t, foreignLocal, foreignAfter)

	state := read(cell, "configs")
	for _, name := range []string{"git-profile-ro", "_c2j_git_profile_read", "_c2j_hook_policy", "_c2j_unrelated"} {
		request(cell, tenant, "configs", "set", mutation(name, "set", state.Revision, json.RawMessage(`null`), false), 400)
	}
	request(cell, tenant, "configs", "set", mutation("nullable", "set", state.Revision, json.RawMessage(`null`), false), 200)
	state = read(cell, "configs")
	require.JSONEq(t, `null`, string(state.Configs[0].Local))
	request(cell, tenant, "git", "set", mutation("git-profile-ro", "set", state.Revision, json.RawMessage(`null`), true), 200)
	git := read(cell, "git")
	require.Len(t, git.Git, 2)
	require.True(t, git.Git[0].Selector)
	require.JSONEq(t, `null`, string(git.Git[0].Local))
	localProfile := `{"version":1,"entries":[{"url":"https://example.test/other/"}]}`
	request(cell, tenant, "git", "set", mutation("read", "set", git.Revision, json.RawMessage(localProfile), false), 200)
	git = read(cell, "git")
	require.NotContains(t, string(git.Git[1].Local), "credential-name")
	require.Contains(t, string(git.Git[1].Tenant), "credential-name")
	job, err := store.SubmitJob(ctx, jobdb.SubmitJobRequest{Job: jobdb.SubmitJob{TenantId: tenant, Cell: cell.Name, JobType: "recipe", Data: jobdb.NewTaskDataOrPanic("input")}})
	require.NoError(t, err)
	lease, err := store.GetJobLease(ctx, jobdb.GetJobLeaseRequest{JobKey: job.JobKey, WorkerID: "worker", Routes: []jobdb.Route{{JobType: "recipe"}}, LeaseDuration: time.Minute})
	require.NoError(t, err)
	require.NotNil(t, lease)
	effective, err := lease.GetConfiguration(ctx)
	require.NoError(t, err)
	require.Equal(t, `null`, string(effective.Values["nullable"]))
	selected, err := (gitprofile.Selection{}).Resolve(effective)
	require.NoError(t, err)
	require.Empty(t, selected)
	request(cell, tenant, "git", "remove", mutation("git-profile-ro", "remove", git.Revision, nil, true), 200)
	require.Equal(t, "tenant", read(cell, "git").Git[0].Source)
	effective, err = lease.GetConfiguration(ctx)
	require.NoError(t, err)
	selected, err = (gitprofile.Selection{}).Resolve(effective)
	require.NoError(t, err)
	require.Equal(t, "read", selected)
	resolved, err := gitprofile.Load(effective, selected)
	require.NoError(t, err)
	require.Equal(t, "https://example.test/other/", resolved.Entries[0].URL)

	changedRepo := "github.com/acme/moved"
	_, err = store.UpdateCell(ctx, jobdb.UpdateCellRequest{CellKey: jobdb.CellKey{TenantID: tenant, CellID: cell.ID}, IfMatch: `"` + cell.Revision + `"`, Repo: &changedRepo})
	require.NoError(t, err)
	_, err = store.UpdateCell(ctx, jobdb.UpdateCellRequest{CellKey: jobdb.CellKey{TenantID: tenant, CellID: peer.ID}, IfMatch: `"` + peer.Revision + `"`, Repo: &cell.Repo})
	require.NoError(t, err)
	require.Equal(t, changedRepo, read(cell, "configs").Repository)
	require.Equal(t, "cell", read(cell, "configs").Configs[0].Source)
	require.Equal(t, "tenant", read(peer, "configs").Configs[0].Source)

	state = read(cell, "configs")
	request(cell, tenant, "configs", "set", mutation("local-only", "set", state.Revision, json.RawMessage(`0`), false), 200)
	for _, name := range []string{"additional.a", "additional.b", "additional.c", "additional.d"} {
		tenantSet(name, `""`)
	}
	_, err = lease.GetConfiguration(ctx)
	require.ErrorIs(t, err, jobdb.ErrConfigurationReadTooLarge)
	state = read(cell, "configs")
	request(cell, tenant, "configs", "remove", mutation("local-only", "remove", state.Revision, nil, false), 200)
	effective, err = lease.GetConfiguration(ctx)
	require.NoError(t, err)
	require.Len(t, effective.Values, 9)
}
