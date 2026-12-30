package cortex

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/colony-2/c2j/pkg/gitprofile"
	"github.com/colony-2/c2j/pkg/hookpolicy"
	"github.com/colony-2/colony2/server/internal/testjobdb"
	"github.com/colony-2/jobdb/pkg/jobdb"
	"github.com/colony-2/jobdb/pkg/jobdb/configuration"
	"github.com/colony-2/jobdb/pkg/jobdb/runtime/remote"
	"github.com/colony-2/jobdb/pkg/jobdb/runtime/toy"
	"github.com/stretchr/testify/require"
)

func TestAdminHookEditorCLIInterop(t *testing.T) {
	cliPath := os.Getenv("CORTEX_HOOK_EDITOR_CLI")
	fixturePath := os.Getenv("CORTEX_HOOK_EDITOR_FIXTURES")
	if cliPath == "" && fixturePath == "" {
		t.Skip("set CORTEX_HOOK_EDITOR_CLI and CORTEX_HOOK_EDITOR_FIXTURES to run against the reviewed c2j editor")
	}
	require.True(t, filepath.IsAbs(cliPath) && filepath.IsAbs(fixturePath))
	fixtureBytes, err := os.ReadFile(fixturePath)
	require.NoError(t, err)
	var fixtures struct {
		Version int
		Hook    string
		Cases   []struct {
			Name  string
			View  hookpolicy.PolicyView
			Entry json.RawMessage
		}
	}
	require.NoError(t, json.Unmarshal(fixtureBytes, &fixtures))
	require.Equal(t, 1, fixtures.Version)
	require.NotEmpty(t, fixtures.Hook)
	byName := map[string]json.RawMessage{}
	views := map[string]hookpolicy.PolicyView{}
	for _, fixture := range fixtures.Cases {
		byName[fixture.Name] = fixture.Entry
		views[fixture.Name] = fixture.View
	}
	grant, empty := byName["absent inherits"], byName["clear without a default"]
	require.NotEmpty(t, grant)
	require.NotEmpty(t, empty)

	const tenant = "test-tenant"
	store := toy.New(toy.WithProjects(testjobdb.Projects(tenant)))
	ctx := testjobdb.HookAdminContext(testjobdb.Context(t.Context()), tenant)
	owner, err := store.CreateCell(ctx, jobdb.CreateCellRequest{TenantID: tenant, Name: "owner", Repo: "example.test/original"})
	require.NoError(t, err)
	ownerKey := jobdb.CellKey{TenantID: tenant, CellID: owner.ID}
	setTenant := func(name string, value json.RawMessage) {
		t.Helper()
		_, err := store.SetTenantConfigurationValue(ctx, jobdb.SetTenantConfigurationValueRequest{TenantID: tenant, Name: name, Value: value})
		require.NoError(t, err)
	}
	setTenant(hookpolicy.CellKey(owner.Repo), json.RawMessage(`{"version":1,"repository":"example.test/original","hooks":{"legacy.yaml":`+string(grant)+`}}`))
	setTenant("ordinary", json.RawMessage(`42`))

	var writeAttempts atomic.Int32
	var raceAfterRead atomic.Bool
	var deniedPath atomic.Pointer[string]
	var deniedReads, allowedCellReads atomic.Int32
	tenantConfigPath := "/v1/tenants/" + tenant + "/configuration"
	cellConfigPath := "/v1/tenants/" + tenant + "/cells/" + owner.ID + "/configuration"
	native := remote.NewConsumerServer(store)
	jobdbHTTP := httptest.NewServer(testjobdb.Handler(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		authorized := testjobdb.HookAdminContext(r.Context(), tenant)
		if strings.Contains(r.URL.Path, "/configuration") {
			if r.Method != http.MethodGet {
				writeAttempts.Add(1)
				if raceAfterRead.Swap(false) {
					var editErr error
					if strings.Contains(r.URL.Path, "/cells/") {
						var snapshot jobdb.ConfigurationSnapshot
						snapshot, editErr = store.GetCellConfiguration(authorized, ownerKey)
						if editErr == nil {
							_, editErr = store.SetCellConfigurationValue(authorized, jobdb.SetCellConfigurationValueRequest{CellKey: ownerKey, Name: "competing", Value: json.RawMessage(`true`), ExpectedRevision: snapshot.Revision})
						}
					} else {
						_, editErr = store.SetTenantConfigurationValue(authorized, jobdb.SetTenantConfigurationValueRequest{TenantID: tenant, Name: "competing", Value: json.RawMessage(`true`)})
					}
					if editErr != nil {
						t.Error(editErr)
					}
				}
			} else if path := deniedPath.Load(); path != nil {
				if r.URL.Path == *path {
					deniedReads.Add(1)
					configuration.WriteError(w, jobdb.ErrConfigurationForbidden)
					return
				}
				if r.URL.Path == cellConfigPath {
					allowedCellReads.Add(1)
				}
			}
		}
		native.ServeHTTP(w, r.WithContext(authorized))
	})))
	t.Cleanup(jobdbHTTP.Close)
	srv, err := NewRemoteServer(Config{WorkingDir: writeC2JConfig(t), JobDBURL: jobdbHTTP.URL})
	require.NoError(t, err)
	base := "/api/projects/" + tenant + "/admin"
	requestAdmin := func(t *testing.T, method, path string, mutation adminMutation, want int) *httptest.ResponseRecorder {
		t.Helper()
		body, err := json.Marshal(mutation)
		require.NoError(t, err)
		req := httptest.NewRequest(method, path, strings.NewReader(string(body)))
		req.Header.Set("Authorization", "Bearer fixture")
		res := httptest.NewRecorder()
		srv.ServeHTTP(res, req)
		require.Equal(t, want, res.Code, res.Body.String())
		return res
	}
	requestHooks := func(t *testing.T, method, cellID string, mutation adminMutation, want int) *httptest.ResponseRecorder {
		t.Helper()
		path := base
		if method == http.MethodPost {
			path += "/hooks"
		}
		path += "?panel=hooks"
		if cellID != "" {
			path += "&cellId=" + cellID
		}
		return requestAdmin(t, method, path, mutation, want)
	}
	request := func(method, cellID string, mutation adminMutation, want int) *httptest.ResponseRecorder {
		t.Helper()
		return requestHooks(t, method, cellID, mutation, want)
	}
	read := func(cellID string) adminSnapshot {
		t.Helper()
		res := request(http.MethodGet, cellID, adminMutation{}, 200)
		var snapshot adminSnapshot
		require.NoError(t, json.Unmarshal(res.Body.Bytes(), &snapshot))
		return snapshot
	}
	write := func(cellID, op, revision string, value json.RawMessage, want int) {
		t.Helper()
		request(http.MethodPost, cellID, adminMutation{Name: fixtures.Hook, Operation: op, Revision: &revision, Value: value}, want)
	}
	testHome := t.TempDir()
	cli := func(ok bool, args ...string) []byte {
		t.Helper()
		cmd := exec.Command(cliPath, append([]string{"hooks", "perms", "--json", "--jobdb", jobdbHTTP.URL + "/" + tenant}, args...)...)
		cmd.Dir = testHome
		cmd.Env = []string{"HOME=" + testHome, "PATH=" + os.Getenv("PATH")}
		out, err := cmd.CombinedOutput()
		if ok {
			require.NoError(t, err, "%s: %s", args, out)
			require.True(t, json.Valid(out), "%s", out)
		} else {
			require.Error(t, err, "%s: %s", args, out)
		}
		return out
	}
	getCLI := func(cell string) hookpolicy.PolicyView {
		t.Helper()
		scope := []string{"--tenant-wide"}
		if cell != "" {
			scope = []string{"--cell", cell}
		}
		var view hookpolicy.PolicyView
		require.NoError(t, json.Unmarshal(cli(true, append([]string{"get", fixtures.Hook}, scope...)...), &view))
		return view
	}
	check := func(cell jobdb.Cell, source string) (adminSnapshot, hookpolicy.PolicyView) {
		t.Helper()
		cortex := read(cell.ID)
		viaCLI := getCLI(cell.Name)
		require.Equal(t, viaCLI.Cell.Revision, cortex.Revision)
		require.Equal(t, viaCLI.Tenant.Revision, *cortex.TenantRevision)
		require.Equal(t, viaCLI.Tenant.Revision, read("").Revision)
		require.Equal(t, viaCLI.Tenant, getCLI("").Tenant)
		require.Len(t, cortex.Hooks, 1, "legacy repo policy must not enter the editor")
		row := cortex.Hooks[0]
		require.Equal(t, source, row.Source)
		preview, err := viaCLI.Entries(fixtures.Hook)
		require.NoError(t, err)
		require.Equal(t, source, preview[fixtures.Hook].Source)
		assertJSON := func(value any, actual json.RawMessage) {
			data, err := json.Marshal(value)
			require.NoError(t, err)
			require.JSONEq(t, string(data), string(actual))
		}
		tenantDoc, err := viaCLI.Tenant.Document()
		require.NoError(t, err)
		assertJSON(tenantDoc.Hooks[fixtures.Hook], row.Tenant)
		localDoc, err := viaCLI.Cell.Document()
		require.NoError(t, err)
		if localDoc == nil {
			require.Nil(t, row.Local)
		} else {
			assertJSON(localDoc.Hooks[fixtures.Hook], row.Local)
		}
		actualPreview, err := json.Marshal(row.Value)
		require.NoError(t, err)
		assertJSON(preview[fixtures.Hook].Effective, actualPreview)
		return cortex, viaCLI
	}
	snapshots := func() [2]jobdb.ConfigurationSnapshot {
		t.Helper()
		tenantSnapshot, err := store.GetTenantConfiguration(ctx, tenant)
		require.NoError(t, err)
		cellSnapshot, err := store.GetCellConfiguration(ctx, ownerKey)
		require.NoError(t, err)
		return [2]jobdb.ConfigurationSnapshot{tenantSnapshot, cellSnapshot}
	}

	initial := read(owner.ID)
	write("", "set", *initial.TenantRevision, grant, 200)
	inherited, _ := check(owner, "tenant")
	require.Equal(t, initial.Revision, inherited.Revision)
	write(owner.ID, "set", initial.Revision, empty, 200)
	local, stored := check(owner, "cell")
	require.Equal(t, *inherited.TenantRevision, *local.TenantRevision)
	require.NotEqual(t, string(local.Hooks[0].Tenant), string(local.Hooks[0].Local))
	write(owner.ID, "clear", local.Revision, nil, 200)
	cleared, stored := check(owner, "cell")
	require.NotNil(t, stored.Cell.Value)
	write(owner.ID, "inherit", cleared.Revision, nil, 200)
	inherited, stored = check(owner, "tenant")
	require.Nil(t, stored.Cell.Value)
	write("", "clear", *inherited.TenantRevision, nil, 200)
	state, _ := check(owner, "tenant")
	require.NotNil(t, state.Hooks[0].Tenant, "tenant Clear keeps the entry")
	cli(true, "set", fixtures.Hook, "--tenant-wide", "--expected-revision", *state.TenantRevision, "--policy-json", string(grant))
	cli(true, "set", fixtures.Hook, "--cell", owner.Name, "--expected-revision", state.Revision, "--policy-json", string(empty))
	state, stored = check(owner, "cell")
	cli(true, "inherit", fixtures.Hook, "--cell", owner.Name, "--expected-revision", state.Revision)
	state, _ = check(owner, "tenant")
	cli(true, "clear", fixtures.Hook, "--cell", owner.Name, "--expected-revision", state.Revision)
	state, _ = check(owner, "cell")
	cli(true, "clear", fixtures.Hook, "--tenant-wide", "--expected-revision", *state.TenantRevision)
	state, _ = check(owner, "cell")
	cli(true, "set", fixtures.Hook, "--tenant-wide", "--expected-revision", *state.TenantRevision, "--policy-json", string(grant))
	cli(true, "remove", fixtures.Hook, "--tenant-wide", "--submit-jobs")
	state, _ = check(owner, "cell")
	tenantEntry := read("").Hooks[0]
	require.NotNil(t, tenantEntry.Tenant, "CLI capability removal must not delete the hook entry")
	cli(true, "set", fixtures.Hook, "--cell", owner.Name, "--expected-revision", state.Revision, "--policy-json", string(grant))
	state, stored = check(owner, "cell")
	before := snapshots()
	count := writeAttempts.Load()
	for _, op := range []string{"set", "clear", "inherit"} {
		write(owner.ID, op, initial.Revision, grant, 409)
		write(owner.ID, op, *state.TenantRevision, grant, 409)
	}
	for _, op := range []string{"set", "clear"} {
		write("", op, *initial.TenantRevision, grant, 409)
		write("", op, state.Revision, grant, 409)
	}
	cli(false, "clear", fixtures.Hook, "--cell", owner.Name, "--expected-revision", initial.Revision)
	cli(false, "clear", fixtures.Hook, "--tenant-wide", "--expected-revision", *initial.TenantRevision)
	write("", "remove", *initial.TenantRevision, nil, 409)
	write(owner.ID, "remove", state.Revision, nil, 400)
	require.Equal(t, count, writeAttempts.Load())
	require.Equal(t, before, snapshots())
	raceAfterRead.Store(true)
	write("", "clear", *state.TenantRevision, nil, 409)
	require.Equal(t, count+1, writeAttempts.Load())
	afterRace := snapshots()
	require.Equal(t, before[1], afterRace[1])
	require.Equal(t, json.RawMessage(`true`), afterRace[0].Values["competing"])
	delete(afterRace[0].Values, "competing")
	require.Equal(t, before[0].Values, afterRace[0].Values)
	before = snapshots()
	raceAfterRead.Store(true)
	write(owner.ID, "inherit", state.Revision, nil, 409)
	require.Equal(t, count+2, writeAttempts.Load())
	afterRace = snapshots()
	require.Equal(t, before[0], afterRace[0])
	require.Equal(t, json.RawMessage(`true`), afterRace[1].Values["competing"])
	delete(afterRace[1].Values, "competing")
	require.Equal(t, before[1].Values, afterRace[1].Values)
	_, stored = check(owner, "cell")

	newRepo := "example.test/reassigned"
	updated, err := store.UpdateCell(ctx, jobdb.UpdateCellRequest{CellKey: ownerKey, IfMatch: strconv.Quote(owner.Revision), Repo: &newRepo})
	require.NoError(t, err)
	peer, err := store.CreateCell(ctx, jobdb.CreateCellRequest{TenantID: tenant, Name: "peer", Repo: owner.Repo})
	require.NoError(t, err)
	ownerAfter, ownerReadback := check(updated, "cell")
	require.Equal(t, owner.ID, ownerReadback.Cell.CellID)
	require.Equal(t, stored.Cell, ownerReadback.Cell)
	require.Equal(t, newRepo, ownerAfter.Repository)
	_, peerReadback := check(peer, "tenant")
	require.Nil(t, peerReadback.Cell.Value)

	assertNoGrant := func(t *testing.T, response *httptest.ResponseRecorder, message string) {
		t.Helper()
		encoded, err := json.Marshal(map[string]string{"error": message})
		require.NoError(t, err)
		require.JSONEq(t, string(encoded), response.Body.String())
	}
	assertUnavailable := func(cellID string, want int) {
		t.Helper()
		assertNoGrant(t, request(http.MethodGet, cellID, adminMutation{}, want), "stored hook policy is invalid")
	}
	for _, denial := range []struct {
		name, path, cellID string
		cellReadsPerCall   int32
	}{
		{name: "denied cell read", path: cellConfigPath, cellID: owner.ID},
		{name: "denied tenant panel read", path: tenantConfigPath},
		{name: "denied tenant defaults after a successful cell read", path: tenantConfigPath, cellID: owner.ID, cellReadsPerCall: 1},
	} {
		visible := read(denial.cellID)
		before := snapshots()
		t.Run(denial.name, func(t *testing.T) {
			require.NotEmpty(t, visible.Hooks)
			writes, reads, cellReads := writeAttempts.Load(), deniedReads.Load(), allowedCellReads.Load()
			deniedPath.Store(&denial.path)
			t.Cleanup(func() { deniedPath.Store(nil) })
			const forbidden = "configuration access forbidden"
			assertNoGrant(t, requestHooks(t, http.MethodGet, denial.cellID, adminMutation{}, 403), forbidden)
			require.Equal(t, reads+1, deniedReads.Load())
			require.Equal(t, cellReads+denial.cellReadsPerCall, allowedCellReads.Load())
			mutation := adminMutation{Name: fixtures.Hook, Operation: "clear", Revision: &visible.Revision}
			assertNoGrant(t, requestHooks(t, http.MethodPost, denial.cellID, mutation, 403), forbidden)
			require.Equal(t, reads+2, deniedReads.Load())
			require.Equal(t, cellReads+2*denial.cellReadsPerCall, allowedCellReads.Load())
			require.Equal(t, writes, writeAttempts.Load())
		})
		require.Equal(t, before, snapshots())
	}
	invalid := views["ambiguous local trust fields invalidate the view and edit"]
	require.NotNil(t, invalid.Cell)
	require.NotEmpty(t, invalid.Cell.Value)
	invalidRevision, err := store.SetCellConfigurationValue(ctx, jobdb.SetCellConfigurationValueRequest{CellKey: ownerKey, Name: hookpolicy.CellLocalKey, Value: invalid.Cell.Value, ExpectedRevision: ownerAfter.Revision})
	require.NoError(t, err)
	assertUnavailable(owner.ID, 422)
	write(owner.ID, "clear", invalidRevision, nil, 422)
	cli(false, "get", fixtures.Hook, "--cell", owner.Name)
	_, err = store.SetCellConfigurationValue(ctx, jobdb.SetCellConfigurationValueRequest{CellKey: ownerKey, Name: hookpolicy.CellLocalKey, Value: json.RawMessage(`null`), ExpectedRevision: invalidRevision})
	require.NoError(t, err)
	assertUnavailable(owner.ID, 422)
	invalid = views["noncanonical tenant trust fields invalidate the view and edit"]
	require.NotEmpty(t, invalid.Tenant.Value)
	require.Contains(t, string(invalid.Tenant.Value), `"Commit"`)
	setTenant(hookpolicy.TenantKey, invalid.Tenant.Value)
	setTenant(gitprofile.ProfilePrefix+"read", json.RawMessage(`{"version":1,"entries":[{"url":"https://example.test/","username":"git","secret_ref":"git_token"}]}`))
	revision := snapshots()[0].Revision
	t.Run("noncanonical hook policy leaves other admin panels available", func(t *testing.T) {
		const secretValue = "synthetic-write-only-value"
		secretStore := &recordingSecrets{}
		previous := srv.secretAdmin
		srv.secretAdmin = secretStore
		t.Cleanup(func() { srv.secretAdmin = previous })
		requestAdmin(t, http.MethodPost, base+"/secrets", adminMutation{
			Name: "git_token", Operation: "set", Value: json.RawMessage(strconv.Quote(secretValue)),
		}, 204)
		require.Equal(t, secretValue, secretStore.value)
		for _, query := range []string{"", "?panel=configs", "?panel=git", "?panel=secrets"} {
			res := requestAdmin(t, http.MethodGet, base+query, adminMutation{}, 200)
			var snapshot adminSnapshot
			require.NoError(t, json.Unmarshal(res.Body.Bytes(), &snapshot))
			require.Equal(t, revision, snapshot.Revision)
			if query == "?panel=secrets" {
				require.Empty(t, snapshot.Configs)
				require.Empty(t, snapshot.Git)
			} else {
				require.ElementsMatch(t, []adminEntry{{Name: "ordinary", Value: float64(42), Source: "tenant"}, {Name: "competing", Value: true, Source: "tenant"}}, snapshot.Configs)
				require.Len(t, snapshot.Git, 1)
				require.Equal(t, "read", snapshot.Git[0].Name)
			}
			require.Equal(t, []string{"git_token"}, snapshot.SecretReferences)
			require.True(t, snapshot.SecretWrites)
			require.Empty(t, snapshot.Hooks)
			require.NotContains(t, res.Body.String(), secretValue)
			require.NotContains(t, res.Body.String(), fixtures.Hook)
		}
	})
	assertUnavailable("", 422)
	assertUnavailable(peer.ID, 422)
	write("", "clear", snapshots()[0].Revision, nil, 422)
	setTenant(hookpolicy.TenantKey, json.RawMessage(`null`))
	assertUnavailable("", 422)
	assertUnavailable(peer.ID, 422)
	cli(false, "get", fixtures.Hook, "--tenant-wide")
	t.Logf("JobDB toy backend (native consumer HTTP on loopback): tenant and cell revisions %q / %q -> %q / %q", *initial.TenantRevision, initial.Revision, *ownerAfter.TenantRevision, ownerAfter.Revision)
}
