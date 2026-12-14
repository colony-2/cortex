package cortex

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/http/httputil"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"sync/atomic"
	"testing"

	"github.com/colony-2/c2j/pkg/hookpolicy"
	"github.com/colony-2/jobdb/pkg/jobdb"
	"github.com/colony-2/jobdb/pkg/jobdb/runtime/remote"
	"github.com/stretchr/testify/require"
)

func TestAdminHookEditorDeliveredFixture(t *testing.T) {
	fixturePath, cliPath := os.Getenv("CORTEX_HOOK_ADMIN_FIXTURE"), os.Getenv("CORTEX_HOOK_EDITOR_CLI")
	if fixturePath == "" && cliPath == "" {
		t.Skip("set CORTEX_HOOK_ADMIN_FIXTURE and CORTEX_HOOK_EDITOR_CLI to exercise the delivered loopback fixture")
	}
	require.True(t, filepath.IsAbs(fixturePath) && filepath.IsAbs(cliPath))
	home := t.TempDir()
	command := exec.CommandContext(t.Context(), fixturePath, "-test.run", "^TestServeHookPermissionAdminFixture$", "-test.timeout=0", "-hook-policy-fixture")
	command.Dir = home
	command.Env = []string{"HOME=" + home, "PATH=" + os.Getenv("PATH")}
	stdout, err := command.StdoutPipe()
	require.NoError(t, err)
	command.Stderr = os.Stderr
	require.NoError(t, command.Start())
	t.Cleanup(func() { _ = command.Process.Kill(); _ = command.Wait() })
	var fixture struct {
		JobDB     string `json:"jobdb"`
		Endpoint  string `json:"endpoint"`
		TenantID  string `json:"tenant_id"`
		CellID    string `json:"cell_id"`
		CellName  string `json:"cell_name"`
		Hook      string `json:"hook"`
		OtherHook string `json:"other_hook"`
	}
	require.NoError(t, json.NewDecoder(stdout).Decode(&fixture))
	origin, err := url.Parse(fixture.Endpoint)
	require.NoError(t, err)
	require.Equal(t, "http", origin.Scheme)
	require.Equal(t, "127.0.0.1", origin.Hostname())
	require.Equal(t, fixture.Endpoint+"/"+fixture.TenantID, fixture.JobDB)
	jobDB, err := remote.New(fixture.Endpoint, http.DefaultClient)
	require.NoError(t, err)
	key := jobdb.CellKey{TenantID: fixture.TenantID, CellID: fixture.CellID}
	ctx := t.Context()
	snapshots := func() (jobdb.ConfigurationSnapshot, jobdb.ConfigurationSnapshot) {
		t.Helper()
		tenant, err := jobDB.GetTenantConfiguration(ctx, fixture.TenantID)
		require.NoError(t, err)
		cell, err := jobDB.GetCellConfiguration(ctx, key)
		require.NoError(t, err)
		return tenant, cell
	}
	type writeAttempt struct{ path, condition string }
	var attempts atomic.Int32
	var readAttempts atomic.Int32
	var latest atomic.Pointer[writeAttempt]
	var race atomic.Pointer[string]
	proxy := httputil.NewSingleHostReverseProxy(origin)
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		if req.Method == http.MethodGet {
			readAttempts.Add(1)
		} else {
			attempts.Add(1)
			latest.Store(&writeAttempt{req.URL.Path, req.Header.Get("If-Match")})
			if marker := race.Swap(nil); marker != nil {
				_, err := jobDB.SetTenantConfigurationValue(req.Context(), jobdb.SetTenantConfigurationValueRequest{TenantID: fixture.TenantID, Name: *marker, Value: json.RawMessage(`true`)})
				if err != nil {
					t.Error(err)
					w.WriteHeader(http.StatusInternalServerError)
					return
				}
			}
		}
		proxy.ServeHTTP(w, req)
	}))
	t.Cleanup(upstream.Close)
	server, err := NewRemoteServer(Config{JobDBURL: upstream.URL, WorkingDir: writeC2JConfig(t)})
	require.NoError(t, err)
	base := "/api/projects/" + fixture.TenantID + "/admin"
	request := func(method, path string, body any, want int) []byte {
		t.Helper()
		data, err := json.Marshal(body)
		require.NoError(t, err)
		req := httptest.NewRequest(method, base+path, bytes.NewReader(data))
		req.Header.Set("Authorization", "Bearer fixture")
		response := httptest.NewRecorder()
		server.ServeHTTP(response, req)
		require.Equal(t, want, response.Code, response.Body.String())
		return response.Body.Bytes()
	}
	write := func(hook, op, cell, revision string, value json.RawMessage, want int) {
		t.Helper()
		path := "/hooks"
		if cell != "" {
			path += "?cellId=" + cell
		}
		request(http.MethodPost, path, adminMutation{Name: hook, Operation: op, Revision: &revision, Value: value}, want)
	}
	read := func() adminSnapshot {
		t.Helper()
		var snapshot adminSnapshot
		require.NoError(t, json.Unmarshal(request(http.MethodGet, "?panel=hooks&cellId="+fixture.CellID, nil, 200), &snapshot))
		return snapshot
	}
	type cliRead struct {
		hookpolicy.PolicyView
		Hooks map[string]hookpolicy.EffectiveEntry `json:"hooks"`
	}
	cli := func(args ...string) cliRead {
		t.Helper()
		command := exec.CommandContext(ctx, cliPath, append([]string{"hooks", "perms", "--json", "--jobdb", fixture.JobDB}, args...)...)
		command.Dir = home
		command.Env = []string{"HOME=" + home, "PATH=" + os.Getenv("PATH")}
		out, err := command.CombinedOutput()
		require.NoError(t, err, "%s: %s", args, out)
		var result cliRead
		require.NoError(t, json.Unmarshal(out, &result))
		return result
	}
	initial := read()
	grant := json.RawMessage(`{"perms":{"jobdb":{"jobs":{"submit":true}}},"source_trust":{"jobdb.jobs.submit":{"mode":"commit","commit":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}}}`)
	write(fixture.OtherHook, "set", "", *initial.TenantRevision, grant, 200)
	readback := cli("get", fixture.OtherHook, "--cell", fixture.CellName)
	require.Equal(t, &hookpolicy.Trust{Mode: "commit", Commit: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}, readback.Hooks[fixture.OtherHook].Effective.Trust.Submit)
	require.Equal(t, initial.Revision, readback.Cell.Revision)
	require.NotEqual(t, *initial.TenantRevision, readback.Tenant.Revision)
	cli("add", fixture.Hook, "--cell", fixture.CellName, "--secret", "CLI_FIXTURE_TOKEN", "--trust-candidate-code", "--expected-revision", initial.Revision)
	updated := read()
	require.NotEqual(t, initial.Revision, updated.Revision)
	require.Equal(t, readback.Tenant.Revision, *updated.TenantRevision)
	require.Contains(t, string(updated.Hooks[0].Local), "CLI_FIXTURE_TOKEN")

	for _, deletion := range []struct{ hook, path, marker string }{
		{fixture.Hook, "set", "competing-targeted"},
		{fixture.OtherHook, "remove", "competing-last"},
	} {
		{
			beforeTenant, beforeCell := snapshots()
			attemptCount := attempts.Load()
			write(deletion.hook, "remove", fixture.CellID, beforeCell.Revision, nil, 400)
			write(deletion.hook, hookpolicy.DeleteTenantEntry, "", beforeTenant.Revision, nil, 400)
			write(deletion.hook, "remove", "", beforeCell.Revision, nil, 409)
			write(deletion.hook, "remove", "", *initial.TenantRevision, nil, 409)
			require.Equal(t, attemptCount, attempts.Load())
			rejectedTenant, rejectedCell := snapshots()
			require.Equal(t, beforeTenant, rejectedTenant)
			require.Equal(t, beforeCell, rejectedCell)

			race.Store(&deletion.marker)
			readCount := readAttempts.Load()
			write(deletion.hook, "remove", "", beforeTenant.Revision, nil, 409)
			require.Equal(t, attemptCount+1, attempts.Load(), "no retry after JobDB rejects the condition")
			require.Equal(t, readCount+1, readAttempts.Load(), "no reread after JobDB rejects the condition")
			require.Equal(t, writeAttempt{"/v1/tenants/" + fixture.TenantID + "/configuration/" + deletion.path, strconv.Quote(beforeTenant.Revision)}, *latest.Load())
			racedTenant, racedCell := snapshots()
			require.Equal(t, beforeCell, racedCell)
			require.NotEqual(t, beforeTenant.Revision, racedTenant.Revision)
			require.Equal(t, json.RawMessage(`true`), racedTenant.Values[deletion.marker])
			beforeTenant.Values[deletion.marker] = json.RawMessage(`true`)
			require.Equal(t, beforeTenant.Values, racedTenant.Values)

			write(deletion.hook, "remove", "", racedTenant.Revision, nil, 200)
			require.Equal(t, attemptCount+2, attempts.Load())
			require.Equal(t, writeAttempt{"/v1/tenants/" + fixture.TenantID + "/configuration/" + deletion.path, strconv.Quote(racedTenant.Revision)}, *latest.Load())
			afterTenant, afterCell := snapshots()
			require.Equal(t, beforeCell, afterCell)
			require.NotEqual(t, racedTenant.Revision, afterTenant.Revision)
			listed := cli("list", "--tenant-wide")
			got := cli("get", deletion.hook, "--tenant-wide")
			require.Equal(t, afterTenant.Revision, got.Tenant.Revision)
			require.Equal(t, got.Tenant, listed.Tenant)
			require.NotContains(t, listed.Hooks, deletion.hook)
			require.Equal(t, "none", got.Hooks[deletion.hook].Source)
			write(deletion.hook, "remove", "", afterTenant.Revision, nil, 404)
			require.Equal(t, attemptCount+2, attempts.Load(), "removing an absent entry does not write")
			missingTenant, missingCell := snapshots()
			require.Equal(t, afterTenant, missingTenant)
			require.Equal(t, afterCell, missingCell)

			if deletion.path == "set" {
				require.Contains(t, listed.Hooks, fixture.OtherHook)
				require.Equal(t, readback.Hooks[fixture.OtherHook], listed.Hooks[fixture.OtherHook])
				require.Contains(t, afterTenant.Values, hookpolicy.TenantKey)
			} else {
				require.Nil(t, listed.Tenant.Value)
				require.Empty(t, listed.Hooks)
				require.NotContains(t, afterTenant.Values, hookpolicy.TenantKey)
			}
			delete(racedTenant.Values, hookpolicy.TenantKey)
			delete(afterTenant.Values, hookpolicy.TenantKey)
			require.Equal(t, racedTenant.Values, afterTenant.Values, "including legacy and unrelated settings")
			t.Logf("toy JobDB, native consumer loopback HTTP; tenant revision %q (stale) -> %q (confirmed) -> %q (saved); cell revision unchanged at %q", beforeTenant.Revision, racedTenant.Revision, afterTenant.Revision, afterCell.Revision)
		}
	}
}
