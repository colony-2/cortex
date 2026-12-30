package cortex

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/colony-2/colony2/server/internal/testjobdb"
	"github.com/colony-2/jobdb/pkg/jobdb"
	"github.com/colony-2/jobdb/pkg/jobdb/runtime/remote"
	"github.com/colony-2/jobdb/pkg/jobdb/runtime/sqlite"
	"github.com/stretchr/testify/require"
)

func TestCellConfigSQLiteHTTP(t *testing.T) {
	const tenant, foreign = "tenant", "foreign"
	store, err := sqlite.StartEmbeddedRuntime(t.Context(), sqlite.WithProjects(testjobdb.Projects(tenant, foreign)))
	require.NoError(t, err)
	t.Cleanup(store.Shutdown)
	ctx := testjobdb.Context(t.Context())
	create := func(project, name string) jobdb.Cell {
		t.Helper()
		cell, err := store.Runtime.CreateCell(ctx, jobdb.CreateCellRequest{TenantID: project, Name: name, Repo: "github.com/acme/" + name})
		require.NoError(t, err)
		return cell
	}
	cell, sibling, other := create(tenant, "alpha"), create(tenant, "sibling"), create(foreign, "other")
	seed := func(project, value string) {
		t.Helper()
		_, err := store.Runtime.SetTenantConfigurationValue(ctx, jobdb.SetTenantConfigurationValueRequest{TenantID: project, Name: "channel", Value: json.RawMessage(strconv.Quote(value))})
		require.NoError(t, err)
	}
	seed(tenant, "stable")
	seed(foreign, "private")
	type call struct{ method, path, condition, auth string }
	var mu sync.Mutex
	var calls []call
	observed := func() []call {
		mu.Lock()
		defer mu.Unlock()
		out := calls
		calls = nil
		return out
	}
	native := remote.NewServer(store.Runtime)
	upstream := httptest.NewServer(testjobdb.Handler(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		auth := r.Header.Get("Authorization")
		mu.Lock()
		calls = append(calls, call{r.Method, r.URL.Path, r.Header.Get("If-Match"), auth})
		mu.Unlock()
		policy := jobdb.WithTenantConfigurationPolicy(r.Context(), func(project string, _ jobdb.TenantConfigurationAction) bool {
			return project == tenant && auth == ""
		})
		native.ServeHTTP(w, r.WithContext(policy))
	})))
	t.Cleanup(upstream.Close)
	app, err := NewRemoteServer(Config{JobDBURL: upstream.URL, WorkingDir: writeC2JConfig(t), CORSOrigins: []string{"*"}})
	require.NoError(t, err)
	const cortexOrigin = "http://cortex.example.test"
	request := func(project, cellID, panel, body string, headers http.Header, status int) *httptest.ResponseRecorder {
		t.Helper()
		method, path := http.MethodGet, "/api/projects/"+project+"/admin"
		if body != "" {
			method, path = http.MethodPost, path+"/"+panel
		}
		req := httptest.NewRequest(method, cortexOrigin+path+"?panel="+panel+"&cellId="+cellID, strings.NewReader(body))
		for name, values := range headers {
			for _, value := range values {
				req.Header.Add(name, value)
			}
		}
		res := httptest.NewRecorder()
		app.ServeHTTP(res, req)
		require.Equal(t, status, res.Code, res.Body.String())
		return res
	}
	read := func(cell jobdb.Cell) adminSnapshot {
		t.Helper()
		var snapshot adminSnapshot
		res := request(cell.TenantID, cell.ID, "configs", "", nil, 200)
		require.NoError(t, json.Unmarshal(res.Body.Bytes(), &snapshot))
		require.Len(t, snapshot.Configs, 1)
		return snapshot
	}
	mutation := func(op, value string, revision *string) string {
		t.Helper()
		body, err := json.Marshal(adminMutation{Name: "channel", Operation: op, Value: json.RawMessage(value), Revision: revision})
		require.NoError(t, err)
		return string(body)
	}
	readPath := "/v1/tenants/" + tenant + "/cells/" + cell.ID
	request(tenant, cell.ID, "git", "", nil, 403)
	request(tenant, cell.ID, "hooks", "", nil, 403)
	require.Empty(t, observed())
	initial := read(cell)
	require.Equal(t, "tenant", initial.Configs[0].Source)
	require.Equal(t, []call{{"GET", readPath, "", ""}, {"GET", readPath + "/configuration", "", ""}, {"GET", "/v1/tenants/" + tenant + "/configuration", "", ""}}, observed())

	job, err := store.Runtime.SubmitJob(ctx, jobdb.SubmitJobRequest{Job: jobdb.SubmitJob{TenantId: tenant, Cell: cell.Name, JobType: "recipe", Data: jobdb.NewTaskDataOrPanic("input")}})
	require.NoError(t, err)
	worker, err := remote.New(upstream.URL, upstream.Client())
	require.NoError(t, err)
	workerLease, err := worker.GetJobLease(ctx, jobdb.GetJobLeaseRequest{JobKey: job.JobKey, WorkerID: "worker", Routes: []jobdb.Route{{JobType: "recipe"}}, LeaseDuration: time.Minute})
	require.NoError(t, err)
	leaseToken := workerLease.(interface{ LeaseToken() string }).LeaseToken()
	require.NotEmpty(t, leaseToken)
	_, err = workerLease.GetConfiguration(ctx)
	require.NoError(t, err)
	observed()

	set := mutation("set", `"canary"`, &initial.Revision)
	t.Run("reject browser origins before contacting JobDB", func(t *testing.T) {
		for name, headers := range map[string]http.Header{
			"foreign origin":      {"Origin": {"https://other.example.test"}},
			"different scheme":    {"Origin": {"https://cortex.example.test"}},
			"opaque origin":       {"Origin": {"null"}},
			"duplicate origin":    {"Origin": {cortexOrigin, "https://other.example.test"}},
			"cross-site metadata": {"Sec-Fetch-Site": {"cross-site"}},
			"same-site metadata":  {"Origin": {cortexOrigin}, "Sec-Fetch-Site": {"same-site"}},
			"forwarded header":    {"Origin": {"https://other.example.test"}, "X-Forwarded-Host": {"other.example.test"}, "X-Forwarded-Proto": {"https"}},
		} {
			t.Run(name, func(t *testing.T) {
				headers.Set("Content-Type", "text/plain")
				request(tenant, cell.ID, "configs", set, headers, 403)
				request(tenant, cell.ID, "configs", mutation("remove", "", &initial.Revision), headers, 403)
				require.Empty(t, observed())
			})
		}
		after, err := store.Runtime.GetCellConfiguration(testjobdb.HookAdminContext(ctx, tenant), jobdb.CellKey{TenantID: tenant, CellID: cell.ID})
		require.NoError(t, err)
		require.Equal(t, initial.Revision, after.Revision)
		require.Empty(t, after.Values)
	})
	for _, headers := range []http.Header{
		{"X-JobDB-Lease-Token": {""}},
		{"X-JobDB-Lease-Token": {"invalid-jobdb-lease"}},
		{"X-JobDB-Lease-Token": {leaseToken}, "Authorization": {"Bearer unrelated"}},
		{"Authorization": {""}},
		{"Authorization": {"Bearer first", "Bearer second"}},
	} {
		request(tenant, cell.ID, "configs", "", headers, 403)
		request(tenant, cell.ID, "configs", set, headers, 403)
	}
	require.Empty(t, observed())
	restricted := http.Header{"Authorization": {"Bearer restricted"}}
	request(tenant, cell.ID, "configs", "", restricted, 403)
	require.Equal(t, []call{{"GET", readPath, "", restricted.Get("Authorization")}, {"GET", readPath + "/configuration", "", restricted.Get("Authorization")}}, observed())
	request(tenant, cell.ID, "configs", set, restricted, 403)
	require.Equal(t, []call{{"GET", readPath, "", restricted.Get("Authorization")}, {"POST", readPath + "/configuration/set", strconv.Quote(initial.Revision), restricted.Get("Authorization")}}, observed())

	request(tenant, other.ID, "configs", "", nil, 404)
	request(tenant, other.ID, "configs", set, nil, 404)
	request(foreign, other.ID, "configs", "", nil, 403)
	request(foreign, other.ID, "configs", set, nil, 403)
	request(tenant, cell.ID, "configs", mutation("set", `"canary"`, nil), nil, 400)
	observed()
	request(tenant, cell.ID, "configs", set, http.Header{"Origin": {cortexOrigin}}, 200)
	require.Equal(t, []call{{"GET", readPath, "", ""}, {"POST", readPath + "/configuration/set", strconv.Quote(initial.Revision), ""}}, observed())
	request(tenant, cell.ID, "configs", set, nil, 409)
	changed := read(cell)
	require.Equal(t, "cell", changed.Configs[0].Source)
	require.JSONEq(t, `"canary"`, string(changed.Configs[0].Local))
	require.JSONEq(t, `"stable"`, string(changed.Configs[0].Tenant))
	require.Equal(t, initial.TenantRevision, changed.TenantRevision)
	require.Equal(t, "tenant", read(sibling).Configs[0].Source)
	observed()
	proxied := http.Header{"Origin": {"https://public.example.test"}, "Sec-Fetch-Site": {"same-origin"}}
	request(tenant, cell.ID, "configs", mutation("remove", "", &changed.Revision), proxied, 200)
	require.Equal(t, []call{{"GET", readPath, "", ""}, {"POST", readPath + "/configuration/remove", strconv.Quote(changed.Revision), ""}}, observed())
	require.Equal(t, initial.Configs, read(cell).Configs)
	foreignSnapshot, err := store.Runtime.GetCellConfiguration(testjobdb.HookAdminContext(ctx, foreign), jobdb.CellKey{TenantID: foreign, CellID: other.ID})
	require.NoError(t, err)
	require.Empty(t, foreignSnapshot.Values)
}
