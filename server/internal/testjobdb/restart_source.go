package testjobdb

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/colony-2/c2j/pkg/jobcontext"
	"github.com/colony-2/c2j/pkg/jobdbschema"
	"github.com/colony-2/c2j/pkg/starter"
	"github.com/colony-2/c2j/pkg/workflowctl"
	"github.com/colony-2/jobdb/pkg/jobdb"
	"github.com/colony-2/jobdb/pkg/jobdb/runtime/remote"
	"github.com/colony-2/jobdb/pkg/workflow"
)

const RestartSourceTenant = "c2"
const RestartSourceOtherTenant = "1"

func RestartSourceFixture(ctx context.Context, runtime jobdb.ConsumerRuntime) (http.Handler, error) {
	ctx = Context(ctx)
	sdk, err := workflow.NewEngineBuilder().WithRuntime(runtime).BuildEngine()
	if err != nil {
		return nil, err
	}
	registry, _ := runtime.(jobdb.JobSchemaRegistry)
	engine := jobdbschema.WorkflowEngine{Engine: sdk, Registry: registry}
	const cellRepo = "example.test/platform"
	for _, tenant := range []string{RestartSourceTenant, RestartSourceOtherTenant} {
		if _, err := runtime.CreateCell(ctx, jobdb.CreateCellRequest{TenantID: tenant, Name: "platform", Repo: cellRepo, RequestID: "restart-source-cell"}); err != nil {
			return nil, err
		}
	}
	start := func(tenant, id, title string) workflowctl.StartJob {
		return workflowctl.StartJob{TenantId: tenant, JobID: id, Cell: "platform", CellRepo: cellRepo, RecipeName: "restart-source", Title: title, Inputs: map[string]any{"prompt": "Review the archived release notes."}}
	}
	finish := func(key jobdb.JobKey, status string) error {
		lease, err := runtime.GetJobLease(ctx, jobdb.GetJobLeaseRequest{JobKey: key, WorkerID: "restart-source-fixture", Routes: []jobdb.Route{{JobType: "recipe"}}, LeaseDuration: time.Minute})
		if err != nil {
			return err
		}
		if lease == nil {
			return fmt.Errorf("missing fixture lease for %v", key)
		}
		defer lease.StopKeepAlive()
		return lease.Complete(ctx, jobdb.CompleteExecutionRequest{Status: status, Chapter: &jobdb.Chapter{Ordinal: 1, TaskType: "recipe", CreatedAt: time.Now().UTC(), Body: jobdb.JobAttemptOutcomeChapter{Outcome: jobdb.ApplicationOutputOutcome{Output: jobdb.ApplicationOutputBytes{Data: []byte(`{"recorded":true}`)}}}}})
	}
	root, err := starter.StartRecipeJob(ctx, start(RestartSourceTenant, "original", "Original release review"), engine)
	if err != nil {
		return nil, err
	}
	if err := finish(root.Key(), "failed_app"); err != nil {
		return nil, err
	}
	restart := func(prior jobdb.JobKey, id string, submit func(context.Context, jobdb.SubmitRestartJobRequest) (jobdb.JobHandle, error)) (jobdb.JobKey, error) {
		request, err := starter.PrepareRestartJob(ctx, engine, prior, starter.SubmissionRestartScopeID, nil, starter.RestartOptions{RequestID: "restart-" + id})
		if err != nil {
			return jobdb.JobKey{}, err
		}
		request.Job.JobID = id
		request.RequestTime = time.Now().UTC()
		result, err := submit(ctx, request)
		return result.JobKey, err
	}
	source, err := restart(root.Key(), "immediate-source", runtime.SubmitRestartJob)
	if err != nil {
		return nil, err
	}
	latest, err := restart(source, "restarted-review", runtime.SubmitRestartJob)
	if err != nil {
		return nil, err
	}
	if err := finish(latest, "success"); err != nil {
		return nil, err
	}
	allow := func(context.Context, jobdb.JobKey) error { return nil }
	supersede := jobdb.WithJobCancellationAuthorizer(jobdb.WithJobReadAuthorizer(ctx, allow), allow)
	replacement, err := starter.PrepareRecipeJob(ctx, start(RestartSourceTenant, "replacement", "Replacement review"), starter.StartRecipeJobOptions{})
	if err != nil {
		return nil, err
	}
	replacement.Supersede = source.JobId
	if _, err := runtime.SubmitJob(supersede, jobdb.SubmitJobRequest{Job: replacement}); err != nil {
		return nil, err
	}
	foreign, err := starter.StartRecipeJob(ctx, start(RestartSourceOtherTenant, "immediate-source", "Other tenant release review"), engine)
	if err != nil {
		return nil, err
	}
	if err := finish(foreign.Key(), "success"); err != nil {
		return nil, err
	}
	parent, err := starter.StartRecipeJob(ctx, start(RestartSourceTenant, "parent", "Parent"), engine)
	if err != nil {
		return nil, err
	}
	lease, err := runtime.GetJobLease(ctx, jobdb.GetJobLeaseRequest{JobKey: parent.Key(), WorkerID: "restart-source-parent", Routes: []jobdb.Route{{JobType: "recipe"}}, LeaseDuration: time.Minute})
	if err != nil {
		return nil, err
	}
	if lease == nil {
		return nil, fmt.Errorf("missing fixture parent lease")
	}
	defer lease.StopKeepAlive()
	childStart := start(RestartSourceTenant, "child", "Child")
	childStart.Parent = &jobcontext.Parent{TenantID: RestartSourceTenant, JobID: parent.JobID, JobType: "recipe"}
	childJob, err := starter.PrepareRecipeJob(ctx, childStart, starter.StartRecipeJobOptions{})
	if err != nil {
		return nil, err
	}
	child, err := lease.SubmitJob(ctx, jobdb.SubmitJobRequest{Job: childJob, RequestTime: time.Now().UTC()})
	if err != nil {
		return nil, err
	}
	if _, err := restart(child.JobKey, "restarted-child", lease.SubmitRestartJob); err != nil {
		return nil, err
	}

	backend := Handler(remote.NewServer(runtime))
	fixture := http.NewServeMux()
	var mu sync.Mutex
	mode := "authorized"
	reads := map[string]int{}
	selected := "/v1/tenants/" + RestartSourceTenant + "/jobs/" + latest.JobId
	fixture.HandleFunc("PUT /fixture/restart-source/{mode}", func(w http.ResponseWriter, r *http.Request) {
		next := r.PathValue("mode")
		if !slices.Contains([]string{"authorized", "withheld", "older-server", "cross-tenant"}, next) {
			http.Error(w, "unknown fixture mode", 400)
			return
		}
		mu.Lock()
		defer mu.Unlock()
		mode = next
		clear(reads)
		w.WriteHeader(http.StatusNoContent)
	})
	fixture.HandleFunc("GET /fixture/restart-source/reads", func(w http.ResponseWriter, _ *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(reads)
	})
	fixture.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		currentMode := mode
		if r.Method == http.MethodGet && strings.Contains(r.URL.Path, "/jobs/") {
			reads[r.URL.Path]++
		}
		mu.Unlock()
		auth := jobdb.WithJobReadAuthorizer(r.Context(), func(_ context.Context, key jobdb.JobKey) error {
			if currentMode == "withheld" && key == source {
				return jobdb.ErrCellForbidden
			}
			return nil
		})
		r = r.WithContext(auth)
		if r.Method != http.MethodGet || r.URL.Path != selected || (currentMode != "older-server" && currentMode != "cross-tenant") {
			backend.ServeHTTP(w, r)
			return
		}
		response := httptest.NewRecorder()
		backend.ServeHTTP(response, r)
		var detail map[string]json.RawMessage
		if response.Code != 200 || json.Unmarshal(response.Body.Bytes(), &detail) != nil || detail["restartSource"] == nil {
			http.Error(w, "fixture expected native restartSource before simulating wire response", 500)
			return
		}
		if currentMode == "older-server" {
			delete(detail, "restartSource")
		} else {
			detail["restartSource"], _ = json.Marshal(foreign.Key())
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(detail)
	})
	return fixture, nil
}
