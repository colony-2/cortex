package cortex

import (
	"bytes"
	"context"
	"encoding/json"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/colony-2/colony2/server/internal/testjobdb"
	"github.com/colony-2/jobdb/pkg/jobdb"
	"github.com/colony-2/jobdb/pkg/jobdb/runtime/remote"
	"github.com/colony-2/jobdb/pkg/jobdb/runtime/sqlite"
	"github.com/stretchr/testify/require"
)

func TestCellSecretOverridesSQLiteHTTP(t *testing.T) {
	const project, foreign = "commerce", "foreign"
	const name, canary, tenantValue = "signing/key", "CELL-VALUE-CANARY", "TENANT-VALUE-CANARY"
	ctx := testjobdb.Context(t.Context())
	store, err := sqlite.NewFromConfig(ctx, sqlite.Config{DBPath: filepath.Join(t.TempDir(), "jobdb.sqlite"), Projects: testjobdb.Projects(project, foreign)})
	require.NoError(t, err)
	t.Cleanup(func() { require.NoError(t, store.Close(context.Background())) })
	create := func(projectID, name string) jobdb.Cell {
		t.Helper()
		cell, err := store.CreateCell(ctx, jobdb.CreateCellRequest{TenantID: projectID, Name: name, Repo: "github.com/acme/" + name})
		require.NoError(t, err)
		return cell
	}
	cell, sibling, other := create(project, "primary"), create(project, "sibling"), create(foreign, "other")
	require.NoError(t, store.SetDevSecret(ctx, project, name, tenantValue))
	grant := func(ctx context.Context, operation jobdb.CellSecretAdminOperation) context.Context {
		return jobdb.WithCellSecretAdministration(jobdb.WithCellSecretAdminCaller(ctx, "verified-fixture"), "verified-fixture", project, operation)
	}
	_, err = store.SetCellSecretOverride(grant(ctx, jobdb.CellSecretEdit), jobdb.SetCellSecretOverrideRequest{
		CellKey: jobdb.CellKey{TenantID: project, CellID: sibling.ID}, Name: name, Value: "sibling-value",
	})
	require.NoError(t, err)

	var cellTraffic, tenantTraffic, redirects, upstreamStatus atomic.Int32
	native := remote.NewServer(store)
	upstream := httptest.NewServer(testjobdb.Handler(http.HandlerFunc(func(w http.ResponseWriter, request *http.Request) {
		path := request.URL.Path
		switch {
		case path == "/redirected":
			redirects.Add(1)
			w.WriteHeader(http.StatusNoContent)
			return
		case strings.Contains(path, "/secret-overrides"):
			cellTraffic.Add(1)
			switch status := int(upstreamStatus.Load()); status {
			case 0:
			case http.StatusTemporaryRedirect:
				http.Redirect(w, request, "/redirected", status)
				return
			default:
				http.Error(w, canary, status)
				return
			}
			requestCtx := request.Context()
			auth := request.Header.Get("Authorization")
			operation, required := jobdb.CellSecretInventory, "Bearer inventory"
			if request.Method != http.MethodGet {
				operation, required = jobdb.CellSecretEdit, "Bearer edit"
			}
			if auth != "Bearer unverified" && auth != "" {
				requestCtx = jobdb.WithCellSecretAdminCaller(requestCtx, "verified-fixture")
			}
			if auth == required || auth == "Bearer both" || strings.HasPrefix(auth, "Bearer jdb-o2.") {
				requestCtx = grant(requestCtx, operation)
			}
			request = request.WithContext(requestCtx)
		case strings.HasPrefix(path, "/dev/") && strings.Contains(path, "/secrets"):
			tenantTraffic.Add(1)
		}
		native.ServeHTTP(w, request)
	})))
	t.Cleanup(upstream.Close)
	var logs bytes.Buffer
	app, err := NewRemoteServer(Config{JobDBURL: upstream.URL, WorkingDir: writeC2JConfig(t), Logger: slog.New(slog.NewTextHandler(&logs, nil))})
	require.NoError(t, err)
	base := func(projectID, cellID string) string {
		return "/api/projects/" + projectID + "/cells/" + cellID + "/secret-overrides"
	}
	target := base(project, cell.ID)
	request := func(handler http.Handler, path, body string, status int, headers http.Header) string {
		t.Helper()
		method := http.MethodGet
		if body != "" {
			method = http.MethodPost
		}
		req := httptest.NewRequest(method, path, strings.NewReader(body))
		for key, values := range headers {
			for _, value := range values {
				req.Header.Add(key, value)
			}
		}
		if body != "" && req.Header.Get("Content-Type") == "" {
			req.Header.Set("Content-Type", "application/json")
		}
		res := httptest.NewRecorder()
		handler.ServeHTTP(res, req)
		require.Equal(t, status, res.Code, res.Body.String())
		require.Equal(t, "no-store", res.Header().Get("Cache-Control"))
		require.NotContains(t, res.Body.String(), canary)
		require.NotContains(t, res.Body.String(), tenantValue)
		if status != 200 {
			require.NotContains(t, res.Body.String(), `"overrides"`)
		}
		return res.Body.String()
	}
	call := func(path, token, body string, status int) string {
		t.Helper()
		return request(app, path, body, status, http.Header{"Authorization": {"Bearer " + token}})
	}
	mutation := func(operation, name string, fields map[string]string) string {
		t.Helper()
		body := map[string]string{"operation": operation, "name": name}
		for key, value := range fields {
			body[key] = value
		}
		encoded, err := json.Marshal(body)
		require.NoError(t, err)
		return string(encoded)
	}
	add := mutation("add", name, map[string]string{"value": canary})
	for _, headers := range []http.Header{
		nil,
		{"Cookie": {"colony2:user:email=editor@example.com"}},
		{"Authorization": {"Bearer both", "Bearer both"}},
		{"Authorization": {"Bearer both"}, "X-JobDB-Lease-Token": {""}},
		{"Authorization": {"Bearer both"}, "X-JobDB-Lease-Token": {"fixture-lease"}},
	} {
		request(app, target, "", 403, headers)
		request(app, target, add, 403, headers)
	}
	request(app.NonLeaseCellConfigHandler(), target, "", 403, nil)
	require.Zero(t, cellTraffic.Load(), "locally denied requests must not reach JobDB")

	empty := `{"overrides":[]}`
	require.JSONEq(t, empty, call(target, "inventory", "", 200))
	call(target, "inventory", add, 403)
	call(target, "edit", "", 403)
	for _, token := range []string{"neither", "unverified"} {
		call(target, token, "", 403)
		call(target, token, add, 403)
	}
	for path, status := range map[string]int{base(foreign, other.ID): 403, base(project, other.ID): 404, base(project, "missing-id"): 404, base(project, cell.Name): 404} {
		call(path, "both", "", status)
		call(path, "both", add, status)
	}

	remoteRuntime, err := remote.New(upstream.URL, upstream.Client())
	require.NoError(t, err)
	leaseFor := func(cell jobdb.Cell, remoteLease bool) jobdb.ExecutionLease {
		t.Helper()
		job, err := store.SubmitJob(ctx, jobdb.SubmitJobRequest{Job: jobdb.SubmitJob{TenantId: cell.TenantID, Cell: cell.Name, CellRepo: cell.Repo, JobType: "fixture", Data: jobdb.NewTaskDataOrPanic(1)}})
		require.NoError(t, err)
		get := store.GetJobLease
		if remoteLease {
			get = remoteRuntime.GetJobLease
		}
		lease, err := get(ctx, jobdb.GetJobLeaseRequest{JobKey: job.JobKey, WorkerID: "fixture", Routes: []jobdb.Route{{JobType: "fixture"}}, LeaseDuration: time.Minute})
		require.NoError(t, err)
		return lease
	}
	leaseToken := leaseFor(cell, true).(interface{ LeaseToken() string }).LeaseToken()
	require.NotEmpty(t, leaseToken)
	call(target, leaseToken, "", 403)
	call(target, leaseToken, add, 403)
	assertResolved := func(cell jobdb.Cell, expected string) {
		t.Helper()
		result, err := leaseFor(cell, false).ResolveSecrets(ctx, []string{name})
		require.NoError(t, err)
		require.Contains(t, result.Secrets, name)
		require.Equal(t, expected, result.Secrets[name].Value)
	}
	readRevision := func() string {
		t.Helper()
		body := call(target, "both", "", 200)
		var inventory cellSecretInventory
		require.NoError(t, json.Unmarshal([]byte(body), &inventory))
		require.Len(t, inventory.Overrides, 1)
		require.NotEmpty(t, inventory.Overrides[0].Revision)
		want, err := json.Marshal(cellSecretInventory{Overrides: []cellSecretMetadata{{Name: name, Revision: inventory.Overrides[0].Revision}}})
		require.NoError(t, err)
		require.JSONEq(t, string(want), body)
		return inventory.Overrides[0].Revision
	}

	assertResolved(cell, tenantValue)
	require.Empty(t, call(target+"?projectId=foreign&cellId="+other.ID, "edit", add, 204))
	first := readRevision()
	call(target, "both", add, 412)
	assertResolved(cell, canary)
	replace := func(revision, value string) string {
		return mutation("replace", name, map[string]string{"value": value, "revision": revision})
	}
	remove := func(revision string) string { return mutation("remove", name, map[string]string{"revision": revision}) }
	updated := " \t" + canary + " ☃ 🔑 � " + `\ud800` + "\n"
	call(target, "both", `{"operation":"replace","name":"signing/key","revision":"`+first+`","value":" \t`+canary+` ☃ \ud83d\udd11 � \\ud800\n"}`, 204)
	second := readRevision()
	require.NotEqual(t, first, second)
	call(target, "both", replace(first, canary), 412)
	call(target, "both", remove(first), 412)
	before := cellTraffic.Load()
	for _, invalid := range []string{
		`{"operation":"replace","name":"signing/key","value":"` + canary + `"}`,
		`{"operation":"remove","name":"signing/key","revision":"` + second + `","value":null}`,
		`{"operation":"add","name":"key","value":"` + canary + `","value":"other"}`,
		`{"operation":"add","name":"key","value":"` + canary + `","cellId":"other"}`,
		`{"operation":"add","name":"other","value":"\ud800"}`,
		`{"operation":"replace","name":"signing/key","revision":"` + second + `","value":"\udc00"}`,
		`{"operation":"replace","name":"signing/key","revision":"` + second + `","value":"\ud800\u0041"}`,
		`{"operation":"replace","name":"signing/key","revision":"` + second + `","value":"\ud800\\udc00"}`,
		add + `{}`,
	} {
		call(target, "both", invalid, 400)
	}
	request(app, target, add, 400, http.Header{"Authorization": {"Bearer both"}, "Content-Type": {"text/plain"}})
	call(target, "both", add+strings.Repeat(" ", 2<<20), 413)
	require.Equal(t, before, cellTraffic.Load())
	require.Equal(t, second, readRevision())
	assertResolved(cell, updated)
	assertResolved(sibling, "sibling-value")
	call(target, "both", replace(second, ""), 204)
	emptyRevision := readRevision()
	require.NotEqual(t, second, emptyRevision)
	assertResolved(cell, "")
	call(target, "both", remove(emptyRevision), 204)
	call(target, "both", mutation("add", name, map[string]string{"value": ""}), 204)
	assertResolved(cell, "")
	call(target, "both", remove(readRevision()), 204)
	require.JSONEq(t, empty, call(target, "both", "", 200))
	assertResolved(cell, tenantValue)
	assertResolved(sibling, "sibling-value")

	for _, status := range []int{404, 501, 503} {
		upstreamStatus.Store(int32(status))
		call(target, "both", "", status)
		call(target, "both", add, status)
	}
	upstreamStatus.Store(http.StatusTemporaryRedirect)
	call(target, "both", add, 502)
	require.Zero(t, redirects.Load(), "caller credential and mutation must never follow redirects")
	require.Zero(t, tenantTraffic.Load(), "cell traffic must never use tenant Secrets")
	require.NotContains(t, logs.String(), canary)
}
