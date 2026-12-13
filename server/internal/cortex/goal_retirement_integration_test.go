package cortex

import (
	"context"
	"database/sql"
	"encoding/json"
	"io"
	"io/fs"
	"net"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"testing/fstest"
	"time"

	"github.com/colony-2/c2j/pkg/artifacts"
	"github.com/colony-2/c2j/pkg/recipejob"
	"github.com/colony-2/colony2/server/internal/testjobdb"
	"github.com/colony-2/colony2/server/internal/webdist"
	"github.com/colony-2/jobdb/pkg/jobdb"
	"github.com/colony-2/jobdb/pkg/jobdb/projectcatalog"
	"github.com/colony-2/jobdb/pkg/jobdb/runtime/remote"
	"github.com/colony-2/jobdb/pkg/jobdb/runtime/sqlite"
	jobworkflow "github.com/colony-2/jobdb/pkg/workflow"
	"github.com/stretchr/testify/require"
)

func TestRetiredGoalMutationRequests(t *testing.T) {
	const historicalGoal = "old-bookmark"
	for _, mode := range []string{"sqlite", "sqlite-remote"} {
		for _, spa := range []bool{false, true} {
			t.Run(mode+map[bool]string{false: "/api-only", true: "/spa"}[spa], func(t *testing.T) {
				ctx := testjobdb.Context(context.Background())
				runtime := retirementRuntime(t, mode)
				cfg := Config{WorkingDir: writeC2JConfig(t)}
				spaIndex := []byte("<!doctype html><html><body>SPA fallback</body></html>")
				if spa {
					cfg.StaticFS = fstest.MapFS{"index.html": &fstest.MapFile{Data: spaIndex}}
					// The ordinary Go-only suite also runs before web-embed.
					// When built, exercise the actual embedded production index.
					if built, err := fs.ReadFile(webdist.FS(), "index.html"); err == nil {
						cfg.StaticFS = webdist.FS()
						spaIndex = built
						t.Log("SPA index: embedded production build")
					} else {
						t.Log("SPA index: fixture; same production fallback handler")
					}
				}
				s := retirementServer(t, runtime, cfg)
				_, err := s.cells.CreateCell(ctx, jobdb.CreateCellRequest{TenantID: "tenant", Name: "platform", Repo: "github.com/acme/platform", RequestID: "cell"})
				if err != nil {
					t.Fatal(err)
				}
				submitExactFixture(t, s, "tenant", "A", "platform", nil)
				submitExactFixture(t, s, "tenant", "B", "platform", nil)
				api := httptest.NewServer(testjobdb.Handler(s))
				defer api.Close()
				if spa {
					response, err := http.Get(api.URL + "/project/tenant/goals/" + historicalGoal)
					if err != nil {
						t.Fatal(err)
					}
					data, _ := io.ReadAll(response.Body)
					response.Body.Close()
					if response.StatusCode != 200 || string(data) != string(spaIndex) {
						t.Fatal("SPA was not enabled")
					}
				}
				snapshot := func() string {
					rows, err := runtime.ListJobs(ctx, jobdb.ListJobsRequest{TenantIds: []string{"tenant"}, Stores: []jobdb.JobStore{jobdb.JobStoreActive, jobdb.JobStoreArchived}, IncludeHidden: true, PageSize: 100})
					if err != nil {
						t.Fatal(err)
					}
					out := map[string]any{}
					for _, row := range rows.Jobs {
						info, err := runtime.GetJob(ctx, row.JobKey)
						if err != nil {
							t.Fatal(err)
						}
						out[row.JobKey.JobId] = info
					}
					data, _ := json.Marshal(out)
					return string(data)
				}
				// The published retired URL plus common former forwarding shapes. These
				// requests never invoke the native attachment API, even in fixture setup.
				for _, request := range []struct{ method, path string }{
					{"POST", "/goals/" + historicalGoal + "/candidates"}, {"DELETE", "/goals/" + historicalGoal + "/candidates/B"},
					{"PUT", "/jobs/B/goals/" + historicalGoal}, {"POST", "/jobs/B/goals"}, {"PATCH", "/jobs/B/goals"},
				} {
					before := snapshot()
					req, _ := http.NewRequest(request.method, api.URL+"/api/projects/tenant"+request.path, strings.NewReader(`{"job_id":"B","goal_id":"`+historicalGoal+`"}`))
					req.Header.Set("Content-Type", "application/json")
					response, err := http.DefaultClient.Do(req)
					if err != nil {
						t.Fatal(err)
					}
					data, _ := io.ReadAll(response.Body)
					response.Body.Close()
					if response.StatusCode < 400 || strings.Contains(string(data), "SPA fallback") {
						t.Fatalf("retired %s %s: %d %s", request.method, request.path, response.StatusCode, data)
					}
					if after := snapshot(); after != before {
						t.Fatalf("jobs changed: %s => %s", before, after)
					}
				}
			})
		}
	}
}

func TestExactWaitFailureSurvivesGoalRetirement(t *testing.T) {
	for _, mode := range []string{"sqlite", "sqlite-remote"} {
		t.Run(mode, func(t *testing.T) {
			ctx := testjobdb.Context(context.Background())
			runtime := retirementRuntime(t, mode)
			s := retirementServer(t, runtime, Config{WorkingDir: writeC2JConfig(t)})
			_, err := s.cells.CreateCell(ctx, jobdb.CreateCellRequest{TenantID: "tenant", Name: "platform", Repo: "github.com/acme/platform", RequestID: "cell"})
			if err != nil {
				t.Fatal(err)
			}
			target := submitExactFixture(t, s, "tenant", "target", "platform", nil)
			consumer := submitExactFixture(t, s, "tenant", "consumer", "platform", nil)
			lease, err := runtime.GetJobLease(ctx, jobdb.GetJobLeaseRequest{JobKey: jobdb.JobKey{TenantId: "tenant", JobId: consumer.JobID}, WorkerID: "wait", Routes: []jobdb.Route{{JobType: "recipe"}}, LeaseDuration: time.Minute})
			if err != nil || lease == nil {
				t.Fatalf("%v %v", lease, err)
			}
			defer lease.StopKeepAlive()
			if err := lease.Reschedule(ctx, jobdb.RescheduleExecutionRequest{NextRoute: jobdb.Route{JobType: "recipe"}, DependencyWait: &jobdb.DependencyWait{WaitID: "exact-wait", Dependencies: []jobdb.Dependency{{Target: jobdb.DependencyTarget{JobID: target.JobID}, Condition: jobdb.JobPrereqSuccess}}}}); err != nil {
				t.Fatal(err)
			}
			completeExactFixture(t, runtime, "tenant", target.JobID, "failed_app")
			ctl := runtime.(interface {
				GetDependencyWait(context.Context, jobdb.DependencyWaitKey) (jobdb.DependencyWaitInfo, error)
			})
			wait, err := ctl.GetDependencyWait(ctx, jobdb.DependencyWaitKey{JobKey: jobdb.JobKey{TenantId: "tenant", JobId: consumer.JobID}, WaitID: "exact-wait"})
			require.NoError(t, err)
			require.Equal(t, jobdb.DependencyFailed, wait.State)
			require.Error(t, wait.Err())
			require.NotNil(t, wait.Failure)
			require.Equal(t, target.JobID, wait.Failure.JobID)
		})
	}
}

// Project the native settled wait in detail, which only reports blocking waits.
type retainedWaitEngine struct {
	jobworkflow.Engine
	wait *jobdb.DependencyWaitInfo
}

func (e retainedWaitEngine) GetJob(ctx context.Context, key jobdb.JobKey) (jobdb.JobInfo, error) {
	info, err := e.Engine.GetJob(ctx, key)
	if key.JobId == "consumer" && err == nil {
		info.BlockingWait = e.wait
	}
	return info, err
}
func TestRetainedWaitKeepsExactProducer(t *testing.T) {
	ctx := testjobdb.Context(context.Background())
	runtime := retirementRuntime(t, "sqlite-remote")
	s := retirementServer(t, runtime, Config{WorkingDir: writeC2JConfig(t)})
	_, err := s.cells.CreateCell(ctx, jobdb.CreateCellRequest{TenantID: "tenant", Name: "platform", Repo: "github.com/acme/platform", RequestID: "cell"})
	if err != nil {
		t.Fatal(err)
	}
	submitExactFixture(t, s, "tenant", "B", "platform", nil)
	submitExactFixture(t, s, "tenant", "consumer", "platform", map[string]any{"documents": map[string]any{"result.md": artifacts.NewStoredRef(jobdb.ArtifactKey{JobId: "B", TaskOrdinal: 1, Name: "original.md"})}})
	consumerKey := jobdb.JobKey{TenantId: "tenant", JobId: "consumer"}
	consumerLease, err := runtime.GetJobLease(ctx, jobdb.GetJobLeaseRequest{JobKey: consumerKey, WorkerID: "consumer", Routes: []jobdb.Route{{JobType: "recipe"}}, LeaseDuration: time.Minute})
	require.NoError(t, err)
	require.NotNil(t, consumerLease)
	defer consumerLease.StopKeepAlive()
	require.NoError(t, consumerLease.Reschedule(ctx, jobdb.RescheduleExecutionRequest{
		NextRoute: jobdb.Route{JobType: "recipe"},
		DependencyWait: &jobdb.DependencyWait{WaitID: "producer-wait", Dependencies: []jobdb.Dependency{{
			Target: jobdb.DependencyTarget{JobID: "B"}, Condition: jobdb.JobPrereqSuccess,
		}}},
	}))
	lease, err := runtime.GetJobLease(ctx, jobdb.GetJobLeaseRequest{JobKey: jobdb.JobKey{TenantId: "tenant", JobId: "B"}, WorkerID: "producer", Routes: []jobdb.Route{{JobType: "recipe"}}, LeaseDuration: time.Minute})
	if err != nil || lease == nil {
		t.Fatalf("%v %v", lease, err)
	}
	defer lease.StopKeepAlive()
	if err := lease.Complete(ctx, jobdb.CompleteExecutionRequest{Status: "success", Chapter: &jobdb.Chapter{Ordinal: 1, TaskType: "recipe", CreatedAt: time.Now(), Body: jobdb.JobAttemptOutcomeChapter{Outcome: jobdb.ApplicationOutputOutcome{Output: jobdb.ApplicationOutputBytes{Data: []byte(`{"result":"B"}`)}}}}, ArtifactUploads: []jobdb.ArtifactUpload{{Name: "original.md", Size: 16, Open: func() (io.ReadCloser, error) { return io.NopCloser(strings.NewReader("original B bytes")), nil }}}}); err != nil {
		t.Fatal(err)
	}
	waitReader := runtime.(interface {
		GetDependencyWait(context.Context, jobdb.DependencyWaitKey) (jobdb.DependencyWaitInfo, error)
	})
	wait, err := waitReader.GetDependencyWait(ctx, jobdb.DependencyWaitKey{JobKey: consumerKey, WaitID: "producer-wait"})
	require.NoError(t, err)
	require.Equal(t, jobdb.DependencySatisfied, wait.State)
	require.Len(t, wait.Dependencies, 1)
	require.Equal(t, "B", wait.Dependencies[0].Target.JobID)
	require.Equal(t, "B", wait.Dependencies[0].SatisfiedByJobID)
	s.engine = retainedWaitEngine{Engine: s.engine, wait: &wait}
	api := httptest.NewServer(testjobdb.Handler(s))
	defer api.Close()
	detail := getJSON[recipejob.RecipeJob](t, api.URL+"/api/projects/tenant/jobs/consumer")
	if !reflect.DeepEqual(detail.BlockingWait, &wait) || detail.GoalID != "" {
		t.Fatalf("wrong retained identity: %+v", detail)
	}
	docs := getJSON[struct {
		Artifacts []inputDocument `json:"artifacts"`
	}](t, api.URL+"/api/projects/tenant/jobs/consumer/input-artifacts")
	if len(docs.Artifacts) != 1 || docs.Artifacts[0].StoredKey == nil || docs.Artifacts[0].StoredKey.JobId != "B" {
		t.Fatalf("%+v", docs)
	}
	response, err := http.Get(api.URL + "/api/projects/tenant/jobs/B/tasks/1/artifacts/original.md")
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	data, _ := io.ReadAll(response.Body)
	if response.StatusCode != 200 || string(data) != "original B bytes" {
		t.Fatalf("%d %s", response.StatusCode, data)
	}
}

func TestIndependentRestartLostResponseSQLiteHTTP(t *testing.T) {
	ctx := testjobdb.Context(context.Background())
	db, err := sql.Open("sqlite", filepath.Join(t.TempDir(), "restart.db"))
	require.NoError(t, err)
	t.Cleanup(func() { require.NoError(t, db.Close()) })
	db.SetMaxOpenConns(1)
	runtime, err := sqlite.New(db)
	require.NoError(t, err)
	t.Cleanup(func() { require.NoError(t, runtime.Close(ctx)) })
	const projectID, foreignProjectID = "c2", "0"
	admin := jobdb.WithProjectAdministration(ctx, func(context.Context) error { return nil })
	inventory, err := sqlite.InspectProjectInstallation(admin, db, projectcatalog.InstallationDigest([]byte("isolated restart fixture")))
	require.NoError(t, err)
	require.NoError(t, sqlite.InstallProjectCatalog(admin, db, inventory, []projectcatalog.Seed{
		{ID: projectID, Name: projectID},
		{ID: foreignProjectID, Name: foreignProjectID},
	}))
	backend := httptest.NewServer(testjobdb.Handler(remote.NewServer(runtime)))
	t.Cleanup(backend.Close)
	server, err := NewRemoteServer(Config{WorkingDir: writeC2JConfig(t), JobDBURL: backend.URL})
	require.NoError(t, err)
	api := httptest.NewServer(testjobdb.Handler(server))
	t.Cleanup(api.Close)
	const project = "/api/projects/" + projectID
	postJSON[jobdb.Cell](t, api.URL+project+"/cells", map[string]string{"name": "platform", "repo": "github.com/acme/platform"})
	postJSON[recipejob.RecipeJob](t, api.URL+project+"/jobs", map[string]any{"job_id": "exact-source", "cell": "platform", "inputs": map[string]any{"prompt": "Retain the original inputs"}})
	completeExactFixture(t, runtime, projectID, "exact-source", "failed_app")
	source := jobdb.JobKey{TenantId: projectID, JobId: "exact-source"}
	sourceState := func() string {
		t.Helper()
		info, err := runtime.GetJob(ctx, source)
		require.NoError(t, err)
		chapters, err := runtime.ListChapters(ctx, jobdb.ListChaptersRequest{JobKey: source})
		require.NoError(t, err)
		data, err := json.Marshal([]any{info, chapters})
		require.NoError(t, err)
		return string(data)
	}
	keys := func() []string {
		t.Helper()
		page, err := runtime.ListJobs(ctx, jobdb.ListJobsRequest{TenantIds: []string{source.TenantId}, Stores: []jobdb.JobStore{jobdb.JobStoreActive, jobdb.JobStoreArchived}, IncludeHidden: true, PageSize: 100})
		require.NoError(t, err)
		require.Empty(t, page.NextPageToken)
		ids := make([]string, 0, len(page.Jobs))
		for _, job := range page.Jobs {
			ids = append(ids, job.JobKey.JobId)
		}
		return ids
	}
	restartPath := project + "/jobs/" + source.JobId + "/restart"
	beforeSource, beforeKeys := sourceState(), keys()
	require.Equal(t, []string{source.JobId}, beforeKeys)
	for name, body := range staleRestartBodies() {
		t.Run(name, func(t *testing.T) {
			response, err := http.Post(api.URL+restartPath, "application/json", strings.NewReader(body))
			require.NoError(t, err)
			response.Body.Close()
			require.Equal(t, http.StatusBadRequest, response.StatusCode)
			require.Equal(t, beforeKeys, keys())
			require.Equal(t, beforeSource, sourceState())
		})
	}

	const payload = `{"request_id":"lost-response","intent":"independent","chapter_ordinal":0}`
	allowed := getJSON[recipejob.RecipeJob](t, api.URL+project+"/jobs/"+source.JobId)
	require.Equal(t, source.JobId, allowed.JobID)
	foreign := api.URL + "/api/projects/" + foreignProjectID + "/jobs/" + source.JobId
	readDenied, err := http.Get(foreign)
	require.NoError(t, err)
	readDenied.Body.Close()
	require.Equal(t, http.StatusNotFound, readDenied.StatusCode)
	restartDenied, err := http.Post(foreign+"/restart", "application/json", strings.NewReader(payload))
	require.NoError(t, err)
	restartDenied.Body.Close()
	require.Equal(t, http.StatusNotFound, restartDenied.StatusCode)
	require.Equal(t, beforeKeys, keys())
	require.Equal(t, beforeSource, sourceState())
	type droppedResponse struct {
		request, body string
		status        int
		err           error
	}
	dropped := make(chan droppedResponse, 1)
	proxy := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, err := io.ReadAll(r.Body)
		if err != nil {
			dropped <- droppedResponse{err: err}
			return
		}
		upstream, err := http.Post(api.URL+r.URL.Path, "application/json", strings.NewReader(string(body)))
		if err != nil {
			dropped <- droppedResponse{err: err}
			return
		}
		defer upstream.Body.Close()
		result, err := io.ReadAll(upstream.Body)
		if err == nil {
			var conn net.Conn
			conn, _, err = http.NewResponseController(w).Hijack()
			if err == nil {
				err = conn.Close()
			}
		}
		dropped <- droppedResponse{request: string(body), body: string(result), status: upstream.StatusCode, err: err}
	}))
	t.Cleanup(proxy.Close)
	lost, err := http.Post(proxy.URL+restartPath, "application/json", strings.NewReader(payload))
	if lost != nil {
		lost.Body.Close()
	}
	require.ErrorIs(t, err, io.EOF)
	require.Nil(t, lost, "the first client received a response")
	committed := <-dropped
	require.NoError(t, committed.err)
	require.Equal(t, payload, committed.request)
	require.Equal(t, http.StatusCreated, committed.status, committed.body)
	var first map[string]string
	require.NoError(t, json.Unmarshal([]byte(committed.body), &first))
	destination := first["job_id"]
	require.NotEmpty(t, destination)
	require.NotEqual(t, source.JobId, destination)
	require.NotContains(t, first, "goal_id")
	afterCommit := keys()
	require.ElementsMatch(t, append(beforeKeys, destination), afterCommit)
	require.Equal(t, beforeSource, sourceState())

	retry, err := http.NewRequest(http.MethodPost, api.URL+restartPath, strings.NewReader(payload))
	require.NoError(t, err)
	retry.Header.Set("Content-Type", "application/json")
	second := doJSON[map[string]string](t, retry, http.StatusCreated)
	require.Equal(t, first, second)
	require.ElementsMatch(t, afterCommit, keys())
	require.Equal(t, beforeSource, sourceState())
	t.Logf("request lost-response: source=%s destination=%s keys before=%v after response loss=%v after retry=%v; source detail and chapters unchanged", source.JobId, destination, beforeKeys, afterCommit, keys())
}
