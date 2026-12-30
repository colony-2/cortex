package cortex

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/colony-2/c2j/pkg/recipejob"
	"github.com/colony-2/colony2/server/internal/testjobdb"
	"github.com/colony-2/jobdb/pkg/jobdb"
	"github.com/colony-2/jobdb/pkg/jobdb/runtime/remote"
	"github.com/colony-2/jobdb/pkg/jobdb/runtime/toy"
	"github.com/stretchr/testify/require"
)

type lifecycleProjectGate struct {
	jobdb.ProjectControl
	blocked     atomic.Bool
	unavailable atomic.Bool
}

func (gate *lifecycleProjectGate) AdmitWrite(ctx context.Context, tenant string) error {
	if gate.unavailable.Load() {
		return jobdb.ErrProjectUnavailable
	}
	if gate.blocked.Load() {
		return jobdb.ErrProjectNotFound
	}
	return gate.ProjectControl.AdmitWrite(ctx, tenant)
}

type lifecycleLegacyRuntime struct {
	jobdb.WorkflowRuntime
	jobdb.ConfigurationAdmin
}

func TestRemoteCellLifecycle(t *testing.T) {
	const project = "registry"
	projects := &lifecycleProjectGate{ProjectControl: testjobdb.Projects(project, "other")}
	runtime := toy.New(toy.WithProjects(projects))
	native := remote.NewServer(runtime)
	legacy := remote.NewServer(lifecycleLegacyRuntime{runtime, runtime})
	var writes atomic.Int64
	var mode atomic.Int64
	backend := httptest.NewServer(testjobdb.Handler(http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if strings.HasSuffix(request.URL.Path, "/restore") || strings.HasSuffix(request.URL.Path, "/retire") {
			writes.Add(1)
			caller := request.Header.Get("Authorization")
			authority := jobdb.CellAuthority{Principal: caller, TenantID: project, Permissions: map[string]bool{
				"cells.get": caller == "Bearer editor" || caller == "Bearer viewer", "cells.retire": caller == "Bearer editor", "cells.restore": caller == "Bearer editor",
			}}
			request = request.WithContext(jobdb.WithCellAuthority(request.Context(), authority))
			switch mode.Load() {
			case 1:
				legacy.ServeHTTP(response, request)
				return
			case 2:
				native.ServeHTTP(httptest.NewRecorder(), request)
				fmt.Fprint(response, "invalid response after write")
				return
			case 3:
				stored := httptest.NewRecorder()
				native.ServeHTTP(stored, request)
				if stored.Code != http.StatusOK {
					t.Errorf("native mutation returned %d: %s", stored.Code, stored.Body.String())
				}
				response.Header().Set("Content-Type", "application/json")
				response.WriteHeader(http.StatusServiceUnavailable)
				fmt.Fprint(response, `{"code":"upstream_unavailable"}`)
				return
			}
		}
		native.ServeHTTP(response, request)
	})))
	defer backend.Close()
	config := Config{JobDBURL: backend.URL, WorkingDir: writeC2JConfig(t), DefaultTenantID: project, CORSOrigins: []string{"https://cortex.example"}}
	record := func(t *testing.T, value string) string {
		path := filepath.Join(t.TempDir(), "capabilities.json")
		require.NoError(t, os.WriteFile(path, []byte(value), 0400))
		return path
	}
	config.JobDBCapabilitiesFile = record(t, fmt.Sprintf(`{"origin":%q,"cellLifecycle":"verified"}`, backend.URL))
	app, err := NewRemoteServer(config)
	require.NoError(t, err)
	api := httptest.NewServer(app)
	defer api.Close()
	base := api.URL + "/api/projects/" + project
	cell := postJSON[jobdb.Cell](t, base+"/cells", map[string]string{"name": "lifecycle", "repo": "github.com/acme/lifecycle"})
	path := "/api/projects/" + project + "/cells/" + cell.ID
	check := func(t *testing.T, address, etag, auth string, headers http.Header, status int, code string) {
		t.Helper()
		request, err := http.NewRequest(http.MethodPost, address, nil)
		require.NoError(t, err)
		if auth != "" {
			request.Header.Set("Authorization", auth)
		}
		if etag != "" {
			request.Header.Set("If-Match", etag)
		}
		for name, values := range headers {
			for _, value := range values {
				request.Header.Add(name, value)
			}
		}
		response := doJSON[errorResponse](t, request, status)
		require.Equal(t, code, response.Code)
		if code == "cell_lifecycle_outcome_unconfirmed" {
			require.Contains(t, response.Error, "Refresh and check the cell before trying again.")
		}
	}
	const editor = "Bearer editor"
	const viewer = "Bearer viewer"
	archive := api.URL + path + "/archive"
	restore := api.URL + path + "/unarchive"
	etag := fmt.Sprintf("%q", cell.Revision)
	require.Equal(t, "confirmed", getJSON[struct{ LifecycleSupport string }](t, base+"/cells").LifecycleSupport)
	for _, evidence := range []string{"", record(t, `{"origin":"http://wrong.invalid","cellLifecycle":"verified"}`), record(t, `{"unexpected":true}`)} {
		unconfirmed := config
		unconfirmed.JobDBCapabilitiesFile = evidence
		server, err := NewRemoteServer(unconfirmed)
		require.NoError(t, err)
		local := httptest.NewServer(server)
		require.Equal(t, "unconfirmed", getJSON[struct{ LifecycleSupport string }](t, local.URL+"/api/projects/"+project+"/cells").LifecycleSupport)
		for _, action := range []string{"archive", "unarchive"} {
			check(t, local.URL+path+"/"+action, etag, editor, http.Header{"X-Lifecycle-Support": {"confirmed"}}, 501, "cell_lifecycle_unconfirmed")
		}
		local.Close()
	}
	check(t, archive, etag, "", nil, 403, "forbidden")
	check(t, archive, etag, "", http.Header{"X-JobDB-Lease-Token": {"lease"}}, 403, "forbidden")
	check(t, archive, etag, editor, http.Header{"X-JobDB-Lease-Token": {"lease"}}, 403, "forbidden")
	check(t, archive, "", editor, nil, 428, "precondition_required")
	for _, invalid := range []string{`W/"revision"`, "*", `"one", "two"`} {
		check(t, archive, invalid, editor, nil, 400, "invalid_request")
	}
	check(t, archive, etag, editor, http.Header{"If-Match": {etag}}, 400, "invalid_request")
	for _, action := range []string{"/archive", "/unarchive"} {
		for _, route := range []string{
			"/api/projects/%20/cells/" + cell.ID + action,
			"/api/projects/%20/cells/" + cell.ID + action + "?tenantId=" + project,
			"/api/projects/%09/cells/" + cell.ID + action + "?tenant_id=" + project,
			"/api/projects/%20" + project + "/cells/" + cell.ID + action,
			path + "%20" + action,
		} {
			check(t, api.URL+route, etag, editor, nil, 400, "invalid_request")
		}
	}
	preflight, err := http.NewRequest(http.MethodOptions, restore, nil)
	require.NoError(t, err)
	preflight.Header.Set("Origin", "https://cortex.example")
	preflight.Header.Set("Access-Control-Request-Method", "POST")
	preflight.Header.Set("Access-Control-Request-Headers", "If-Match")
	response, err := http.DefaultClient.Do(preflight)
	require.NoError(t, err)
	response.Body.Close()
	require.Equal(t, http.StatusNoContent, response.StatusCode)
	require.Contains(t, response.Header.Get("Access-Control-Allow-Headers"), "If-Match")
	require.Zero(t, writes.Load())
	check(t, archive, `"old"`, editor, nil, 412, "precondition_failed")
	check(t, archive, etag, viewer, nil, 403, "forbidden")
	check(t, strings.Replace(archive, "/projects/registry/", "/projects/other/", 1), etag, editor, nil, 403, "forbidden")
	projects.blocked.Store(true)
	check(t, archive, etag, editor, nil, 404, "project_not_found")
	projects.blocked.Store(false)
	projects.unavailable.Store(true)
	check(t, archive, etag, editor, nil, 503, "project_unavailable")
	projects.unavailable.Store(false)
	require.Equal(t, cell.Revision, getJSON[jobdb.Cell](t, api.URL+path).Revision)
	busy := postJSON[jobdb.Cell](t, base+"/cells", map[string]string{"name": "busy", "repo": "github.com/acme/busy"})
	postJSON[recipejob.RecipeJob](t, base+"/jobs", map[string]string{"cell": "busy", "recipe": "smoke"})
	check(t, base+"/cells/"+busy.ID+"/archive", fmt.Sprintf("%q", busy.Revision), editor, nil, 409, "cell_busy")
	mutate := func(address, validator string) jobdb.Cell {
		request, err := http.NewRequest(http.MethodPost, address, nil)
		require.NoError(t, err)
		request.Header.Set("If-Match", validator)
		request.Header.Set("Authorization", editor)
		return doJSON[jobdb.Cell](t, request, http.StatusOK)
	}
	archived := mutate(archive+"?tenantId=other&tenant_id=other", etag)
	require.Equal(t, project, archived.TenantID)
	require.Equal(t, cell.ID, archived.ID)
	require.Equal(t, jobdb.CellRetired, archived.State)
	restoreTag := fmt.Sprintf("%q", archived.Revision)
	check(t, restore, restoreTag, viewer, nil, 403, "forbidden")
	check(t, restore, etag, editor, nil, 412, "precondition_failed")
	mode.Store(1)
	check(t, restore, restoreTag, editor, nil, 501, "cell_restore_unsupported")
	require.Equal(t, archived.Revision, getJSON[jobdb.Cell](t, api.URL+path).Revision)
	mode.Store(0)
	active := mutate(restore, restoreTag)
	require.Equal(t, cell.ID, active.ID)
	require.Equal(t, jobdb.CellActive, active.State)
	before := writes.Load()
	mode.Store(2)
	check(t, archive, fmt.Sprintf("%q", active.Revision), editor, nil, 502, "cell_lifecycle_outcome_unconfirmed")
	require.Equal(t, before+1, writes.Load())
	stored := getJSON[jobdb.Cell](t, api.URL+path)
	require.Equal(t, jobdb.CellRetired, stored.State)
	mode.Store(3)
	check(t, restore, fmt.Sprintf("%q", stored.Revision), editor, nil, 502, "cell_lifecycle_outcome_unconfirmed")
	require.Equal(t, before+2, writes.Load())
	stored = getJSON[jobdb.Cell](t, api.URL+path)
	require.Equal(t, cell.ID, stored.ID)
	require.Equal(t, jobdb.CellActive, stored.State)
}
