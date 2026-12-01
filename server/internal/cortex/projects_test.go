package cortex

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/colony-2/colony2/server/internal/testjobdb"
	"github.com/colony-2/jobdb/pkg/jobdb"
	"github.com/colony-2/jobdb/pkg/jobdb/projectcatalog"
	"github.com/colony-2/jobdb/pkg/jobdb/runtime/remote"
	"github.com/colony-2/jobdb/pkg/jobdb/runtime/sqlite"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestProjectCatalogInstalledHTTP(t *testing.T) {
	db, err := sql.Open("sqlite", ":memory:")
	require.NoError(t, err)
	t.Cleanup(func() { _ = db.Close() })
	db.SetMaxOpenConns(1)
	runtime, err := sqlite.New(db)
	require.NoError(t, err)
	t.Cleanup(func() { _ = runtime.Close(context.Background()) })
	admin := func(ctx context.Context) context.Context {
		return jobdb.WithProjectAdministration(ctx, func(context.Context) error { return nil })
	}
	ctx := admin(context.Background())
	inventory, err := sqlite.InspectProjectInstallation(ctx, db, projectcatalog.InstallationDigest([]byte("isolated HTTP fixture")))
	require.NoError(t, err)
	require.NoError(t, sqlite.InstallProjectCatalog(ctx, db, inventory, []projectcatalog.Seed{{ID: "c2", Name: "c2"}}))
	for index := range 50 {
		name := fmt.Sprintf("fixture-%02d", index)
		_, err := runtime.CreateProject(ctx, jobdb.CreateProjectRequest{Name: name, RequestID: name})
		require.NoError(t, err)
	}
	before, err := runtime.ListProjects(ctx, jobdb.ListProjectsRequest{PageSize: 100})
	require.NoError(t, err)
	require.Len(t, before.Projects, 51)

	const (
		deny int32 = iota
		grantInFixture
		unavailable
		redirect
	)
	var mode, calls atomic.Int32
	native := testjobdb.Handler(remote.NewServer(runtime))
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/v1/projects") {
			calls.Add(1)
			for _, header := range []string{"Authorization", "X-JobDB-Lease-Token", "Cookie", "X-Forwarded-User"} {
				assert.Empty(t, r.Header.Values(header), "catalog client must not send %s", header)
			}
			switch mode.Load() {
			case grantInFixture:
				r = r.WithContext(admin(r.Context()))
			case unavailable:
				w.WriteHeader(http.StatusServiceUnavailable)
				return
			case redirect:
				http.Redirect(w, r, "/untrusted", http.StatusTemporaryRedirect)
				return
			}
		}
		if r.URL.Path == "/untrusted" {
			calls.Add(1000)
		}
		native.ServeHTTP(w, r)
	}))
	t.Cleanup(upstream.Close)
	server, err := NewRemoteServer(Config{JobDBURL: upstream.URL, WorkingDir: writeC2JConfig(t)})
	require.NoError(t, err)
	require.Zero(t, calls.Load(), "startup must not access the catalog")
	call := func(method, path, body, origin string, claimedIdentity bool, want int) *httptest.ResponseRecorder {
		t.Helper()
		req := httptest.NewRequest(method, "http://cortex.example"+path, strings.NewReader(body))
		if claimedIdentity {
			req.Header.Set("Cookie", "colony2:user:email=not-an-admin@example.com")
			req.Header.Set("X-Forwarded-User", "admin")
		}
		req.Header.Set("Content-Type", "application/json")
		if origin != "" {
			req.Header.Set("Origin", origin)
		}
		res := httptest.NewRecorder()
		server.ServeHTTP(res, req)
		require.Equal(t, want, res.Code, res.Body.String())
		if !strings.HasSuffix(path, "/jobs") {
			require.Equal(t, "no-store", res.Header().Get("Cache-Control"))
		}
		return res
	}
	const list = "/api/projects"
	const c2 = list + "/c2"
	const body = `{"name":"new-project","requestId":"stable-id"}`
	const sameOrigin = "http://cortex.example"
	call("POST", list, body, "https://cortex.example", false, 403)
	call("POST", list, body, "http://evil.example", false, 403)
	call("DELETE", c2, "", "", false, 405)
	require.Zero(t, calls.Load())

	mode.Store(deny)
	for _, claimedIdentity := range []bool{false, true} {
		for _, request := range []struct{ method, path, body, origin string }{
			{"GET", list, "", ""},
			{"GET", c2, "", ""},
			{"POST", list, body, sameOrigin},
		} {
			previousCalls := calls.Load()
			res := call(request.method, request.path, request.body, request.origin, claimedIdentity, 403)
			require.Equal(t, previousCalls+1, calls.Load(), "%s %s must reach JobDB", request.method, request.path)
			require.JSONEq(t, `{"code":"project_access_denied","message":"Project catalog access denied"}`, res.Body.String())
		}
	}
	after, err := runtime.ListProjects(ctx, jobdb.ListProjectsRequest{PageSize: 100})
	require.NoError(t, err)
	require.Equal(t, before, after, "denied creation must not change the catalog")
	call("GET", c2+"/jobs", "", "", false, 200)

	mode.Store(grantInFixture)
	var first, second projectPage
	require.NoError(t, json.Unmarshal(call("GET", list, "", "", false, 200).Body.Bytes(), &first))
	require.Len(t, first.Projects, 50)
	require.NotEmpty(t, first.NextPageToken)
	require.NoError(t, json.Unmarshal(call("GET", list+"?pageToken="+url.QueryEscape(first.NextPageToken), "", "", false, 200).Body.Bytes(), &second))
	require.Len(t, second.Projects, 1)
	require.Empty(t, second.NextPageToken)
	require.JSONEq(t, `{"id":"c2","name":"c2"}`, call("GET", c2, "", "", false, 200).Body.String())
	created := call("POST", list, body, sameOrigin, false, 201).Body.String()
	var project Project
	require.NoError(t, json.Unmarshal([]byte(created), &project))
	require.NotEmpty(t, project.ID)
	require.NotEqual(t, "new-project", project.ID)
	require.JSONEq(t, created, call("GET", list+"/"+project.ID, "", "", false, 200).Body.String())
	require.JSONEq(t, created, call("POST", list, body, "", false, 201).Body.String())
	call("POST", list, `{"name":"different","requestId":"stable-id"}`, "", false, 409)
	call("POST", list, `{"name":"@@@","requestId":"invalid"}`, "", false, 400)
	call("GET", list+"/0", "", "", false, 404)
	for _, failure := range []int32{unavailable, redirect} {
		mode.Store(failure)
		call("GET", c2, "", "", false, 503)
		call("GET", c2+"/jobs", "", "", false, 200)
	}
	require.Less(t, calls.Load(), int32(1000), "upstream redirect was followed")
}

func TestUninstalledProjectRejectsRetainedWrite(t *testing.T) {
	db, err := sql.Open("sqlite", ":memory:")
	require.NoError(t, err)
	t.Cleanup(func() { _ = db.Close() })
	db.SetMaxOpenConns(1)
	runtime, err := sqlite.New(db)
	require.NoError(t, err)
	t.Cleanup(func() { _ = runtime.Close(context.Background()) })
	upstream := httptest.NewServer(testjobdb.Handler(remote.NewServer(runtime)))
	t.Cleanup(upstream.Close)
	server, err := NewRemoteServer(Config{JobDBURL: upstream.URL, WorkingDir: writeC2JConfig(t)})
	require.NoError(t, err)
	response := httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodPost, "/api/projects/c2/cells", strings.NewReader(`{"name":"example","repo":"github.com/acme/example"}`))
	server.ServeHTTP(response, request)
	require.Equal(t, http.StatusServiceUnavailable, response.Code, response.Body.String())
	require.Contains(t, response.Body.String(), "project_unavailable")
	var rows int
	require.NoError(t, db.QueryRow("SELECT count(*) FROM jobdb_cells").Scan(&rows))
	require.Zero(t, rows)
}
