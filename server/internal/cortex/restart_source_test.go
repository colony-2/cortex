package cortex

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"

	"github.com/colony-2/colony2/server/internal/testjobdb"
	"github.com/colony-2/jobdb/pkg/jobdb/runtime/sqlite"
	"github.com/stretchr/testify/require"
)

func TestRestartSourceExactDetailHTTP(t *testing.T) {
	ctx := t.Context()
	tenant := testjobdb.RestartSourceTenant
	runtime, err := sqlite.NewFromConfig(ctx, sqlite.Config{DBPath: filepath.Join(t.TempDir(), "restart-source.db"), Projects: testjobdb.Projects(tenant, testjobdb.RestartSourceOtherTenant)})
	require.NoError(t, err)
	defer runtime.Close(ctx)
	handler, err := testjobdb.RestartSourceFixture(ctx, runtime)
	require.NoError(t, err)
	backend := httptest.NewServer(handler)
	defer backend.Close()
	server, err := NewRemoteServer(Config{JobDBURL: backend.URL, WorkingDir: writeC2JConfig(t)})
	require.NoError(t, err)
	api := httptest.NewServer(server)
	defer api.Close()
	base := api.URL + "/api/projects/" + tenant + "/jobs"
	upstream := backend.URL + "/v1/tenants/" + tenant + "/jobs"
	for _, tc := range []struct{ mode, id, source string }{
		{"authorized", "restarted-review", "immediate-source"},
		{"authorized", "immediate-source", "original"},
		{"authorized", "original", ""},
		{"authorized", "restarted-child", "child"},
		{"withheld", "restarted-review", ""},
		{"older-server", "restarted-review", ""},
	} {
		t.Run(tc.mode+"/"+tc.id, func(t *testing.T) {
			request, err := http.NewRequest(http.MethodPut, backend.URL+"/fixture/restart-source/"+tc.mode, nil)
			require.NoError(t, err)
			response, err := http.DefaultClient.Do(request)
			require.NoError(t, err)
			response.Body.Close()
			require.Equal(t, 204, response.StatusCode)
			raw := getJSON[map[string]json.RawMessage](t, upstream+"/"+tc.id)
			detail := getJSON[map[string]any](t, base+"/"+tc.id)
			require.Equal(t, tc.id, detail["job_id"])
			if tc.source == "" {
				require.NotContains(t, raw, "restartSource")
				require.NotContains(t, detail, "restart_source")
			} else {
				require.JSONEq(t, `{"tenantId":"`+tenant+`","jobId":"`+tc.source+`"}`, string(raw["restartSource"]))
				require.Equal(t, map[string]any{"tenantId": tenant, "jobId": tc.source}, detail["restart_source"])
			}
			if tc.id == "immediate-source" {
				require.JSONEq(t, `"replacement"`, string(raw["superseded"]))
			}
		})
	}
	for _, list := range []struct{ path, restartedID string }{
		{"?status=all", "restarted-review"},
		{"/parent/children", "restarted-child"},
	} {
		page := getJSON[struct {
			Jobs []map[string]any `json:"jobs"`
		}](t, base+list.path)
		var found bool
		for _, job := range page.Jobs {
			require.NotContains(t, job, "restart_source")
			found = found || job["job_id"] == list.restartedID
		}
		require.True(t, found, "list %s did not contain %s", list.path, list.restartedID)
	}
}
