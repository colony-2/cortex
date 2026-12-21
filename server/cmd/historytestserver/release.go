package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/colony-2/c2j/pkg/input"
	"github.com/colony-2/c2j/pkg/starter"
	"github.com/colony-2/c2j/pkg/task"
	workerops "github.com/colony-2/c2j/pkg/worker/ops"
	"github.com/colony-2/jobdb/pkg/jobdb"
	sqliteruntime "github.com/colony-2/jobdb/pkg/jobdb/runtime/sqlite"
	"github.com/colony-2/jobdb/pkg/workflow"
)

type releaseFixture struct {
	denied       atomic.Bool
	parentCellID string
	mu           sync.Mutex
	list         map[string]*releaseBatch
}

type releaseBatch struct {
	latch      chan struct{}
	fail       bool
	publicOnly bool
	calls      int
}

type releaseRuntime struct {
	*sqliteruntime.Runtime
	fixture *releaseFixture
}

func (rt releaseRuntime) ListJobs(ctx context.Context, req jobdb.ListJobsRequest) (jobdb.ListJobsResponse, error) {
	if len(req.ParentJobIDs) == 1 && strings.HasPrefix(req.ParentJobIDs[0], "release-") {
		rt.fixture.mu.Lock()
		batch := rt.fixture.list[req.ParentJobIDs[0]]
		var latch chan struct{}
		var fail, publicOnly bool
		if batch != nil {
			batch.calls++
			latch, fail, publicOnly = batch.latch, batch.fail, batch.publicOnly
		}
		rt.fixture.mu.Unlock()
		if latch != nil {
			select {
			case <-latch:
			case <-ctx.Done():
				return jobdb.ListJobsResponse{}, ctx.Err()
			}
		}
		if fail {
			return jobdb.ListJobsResponse{}, errors.New("fixture child list unavailable")
		}
		if publicOnly {
			authority, _ := jobdb.CellAuthorityFromContext(ctx)
			authority.Cells = map[string]bool{rt.fixture.parentCellID: true}
			ctx = jobdb.WithCellAuthority(ctx, authority)
		}
	}
	return rt.Runtime.ListJobs(ctx, req)
}

func (f *fixture) handleRelease(w http.ResponseWriter, r *http.Request) bool {
	const prefix = "/api/__test/release/"
	if !strings.HasPrefix(r.URL.Path, prefix) {
		return false
	}
	command := strings.TrimPrefix(r.URL.Path, prefix)
	id := "release-" + r.URL.Query().Get("case")
	key := jobdb.JobKey{TenantId: tenant, JobId: id}
	ctx := r.Context()
	f.release.mu.Lock()
	if f.release.list == nil {
		f.release.list = make(map[string]*releaseBatch)
	}
	batch := f.release.list[id]
	if batch == nil {
		batch = &releaseBatch{}
		f.release.list[id] = batch
	}
	switch command {
	case "hold":
		if batch.latch == nil {
			batch.latch = make(chan struct{})
		}
		batch.publicOnly = r.URL.Query().Get("child_access") == "public-only"
	case "flush":
		if batch.latch != nil {
			close(batch.latch)
			batch.latch = nil
		}
	case "fail", "restore":
		batch.fail = command == "fail"
	case "deny", "allow":
		f.release.denied.Store(command == "deny")
	case "count":
		defer f.release.mu.Unlock()
		_ = json.NewEncoder(w).Encode(batch.calls)
		return true
	}
	f.release.mu.Unlock()
	var err error
	switch command {
	case "seed":
		err = f.seedRelease(ctx, key)
	case "satisfy":
		err = f.completeReleaseChild(ctx, key, "bundle")
		if err == nil {
			err = f.advanceRelease(ctx, key)
		}
	case "hold", "flush", "fail", "restore", "deny", "allow":
	default:
		http.NotFound(w, r)
		return true
	}
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return true
	}
	w.WriteHeader(http.StatusNoContent)
	return true
}

var releaseChildren = []struct{ id, title string }{
	{"notes", "Publish release notes"}, {"bundle", "Build release bundle"},
	{"signatures", "Check release signatures"}, {"smoke", "Run deployment smoke tests"},
	{"rollback", "Check rollback readiness"},
}

func (f *fixture) seedRelease(ctx context.Context, key jobdb.JobKey) error {
	metadata, err := json.Marshal(struct {
		starter.JobMetadata
		SubmittedBy string `json:"cortex_submitted_by"`
	}{starter.JobMetadata{Version: 1, Title: "Coordinate production release", Prompt: "Prepare the production rollout with the release team."}, "Release coordinator"})
	if err != nil {
		return err
	}
	policy := jobdb.DefaultRunPolicy()
	policy.Retry.MaximumAttempts = 1
	_, err = f.runtime.SubmitJob(ctx, jobdb.SubmitJobRequest{Job: jobdb.SubmitJob{TenantId: tenant, JobID: key.JobId, JobType: "recipe", Cell: "history-fixture", Data: jobdb.NewTaskDataOrPanic(nil), Metadata: metadata, RunPolicy: policy}})
	if err != nil {
		return err
	}
	if err = f.advanceRelease(ctx, key); err != nil {
		return err
	}
	for _, child := range []string{"signatures", "smoke", "rollback"} {
		if err = f.completeReleaseChild(ctx, key, child); err != nil {
			return err
		}
	}
	return f.advanceRelease(ctx, key)
}

func (f *fixture) completeReleaseChild(ctx context.Context, parent jobdb.JobKey, id string) error {
	key := jobdb.JobKey{TenantId: tenant, JobId: parent.JobId + "-" + id}
	worker := workflow.ExecutionWorker{JobType: "release-child", Execute: func(workflow.ExecutionContext, jobdb.JobData) (jobdb.JobData, error) {
		return jobdb.NewTaskDataOrPanic(nil), nil
	}}
	return f.runRelease(ctx, key, worker, nil)
}

type releaseTask struct {
	name string
	run  func(workflow.TaskContext, jobdb.TaskData) (jobdb.TaskData, error)
}

func (worker releaseTask) Name() string { return worker.name }
func (worker releaseTask) Run(ctx workflow.TaskContext, data jobdb.TaskData) (jobdb.TaskData, error) {
	return worker.run(ctx, data)
}

func (f *fixture) advanceRelease(ctx context.Context, key jobdb.JobKey) error {
	start := releaseTask{"recipes.run_and_wait:start", func(tc workflow.TaskContext, _ jobdb.TaskData) (jobdb.TaskData, error) {
		items := make([]map[string]string, 0, len(releaseChildren))
		for _, child := range releaseChildren {
			id := key.JobId + "-" + child.id
			metadata, _ := json.Marshal(starter.JobMetadata{Version: 1, Title: child.title})
			cell := "history-fixture"
			if child.id == "smoke" {
				cell = "history-private"
			}
			_, err := tc.SubmitJob(tc.Context(), jobdb.SubmitJob{TenantId: tenant, JobID: id, JobType: "release-child", Cell: cell, Metadata: metadata, Data: jobdb.NewTaskDataOrPanic(nil)})
			if err != nil {
				return nil, err
			}
			items = append(items, map[string]string{"job_id": id, "tenant_id": tenant, "parent_invocation_hash": "release-fixture"})
		}
		return releaseOutput(map[string]any{"jobs": map[string]any{"items": items}})
	}}
	await := releaseTask{"recipes.run_and_wait:await", func(tc workflow.TaskContext, data jobdb.TaskData) (jobdb.TaskData, error) {
		var id string
		raw, err := data.GetData()
		if err != nil {
			return nil, err
		}
		if err := json.Unmarshal(raw, &id); err != nil {
			return nil, err
		}
		if _, err := tc.AwaitDependencies(jobdb.Dependency{Target: jobdb.DependencyTarget{JobID: key.JobId + "-" + id}, Condition: jobdb.JobPrereqComplete}); err != nil {
			return nil, err
		}
		return releaseOutput(map[string]any{})
	}}
	review := releaseTask{"recipe.get_result:get", func(_ workflow.TaskContext, data jobdb.TaskData) (jobdb.TaskData, error) {
		var id string
		raw, err := data.GetData()
		if err != nil {
			return nil, err
		}
		if err := json.Unmarshal(raw, &id); err != nil {
			return nil, err
		}
		output := map[string]any{"result": map[string]string{"job": key.JobId + "-" + id}}
		if id == "smoke" {
			output["outputs"] = map[string]any{"status": map[string]string{"type": "passed", "message": "  Smoke tests passed.\nAll deployment regions responded.  \n"}}
		}
		return releaseOutput(map[string]any{"output": output})
	}}
	worker := workflow.ExecutionWorker{JobType: "recipe", Execute: func(exec workflow.ExecutionContext, _ jobdb.JobData) (jobdb.JobData, error) {
		for _, step := range []struct{ task, id string }{{start.name, "launch"}, {await.name, "signatures"}, {review.name, "smoke"}, {review.name, "rollback"}, {await.name, "bundle"}} {
			_, err := exec.DoTask(workflow.TaskCall{Site: step.id, TaskType: step.task, ContractVersion: 1, Command: json.RawMessage(`{}`)}, func(context.Context) (jobdb.TaskData, error) {
				return jobdb.NewTaskDataOrPanic(step.id), nil
			})
			if err != nil {
				return nil, err
			}
		}
		form := input.InputForm{Kind: "input", RequestID: "release-gate", Title: "Approve the deployment window", Fields: []input.FormField{{ID: "decision", Question: "Release decision", Type: input.FieldTypeShortAnswer, Required: true}}}
		raw, err := json.Marshal(form)
		if err != nil {
			return nil, err
		}
		var value map[string]any
		if err = json.Unmarshal(raw, &value); err != nil {
			return nil, err
		}
		return exec.DoTask(workflow.TaskCall{Site: "release-gate", TaskType: "input:collect_user_input", ContractVersion: 1, Command: raw}, func(context.Context) (jobdb.TaskData, error) {
			return workerops.NewInvocationTaskData(workerops.ActivityInvocationRequest{Input: value})
		})
	}}
	return f.runRelease(ctx, key, worker, []workflow.TaskWorker{start, await, review})
}

func releaseOutput(payload map[string]any) (jobdb.TaskData, error) {
	output, err := task.NewOutputEnvelope(task.OutputKindActivityInvocationOutput, payload)
	if err != nil {
		return nil, err
	}
	return jobdb.NewTaskDataOrPanic(output), nil
}

func (f *fixture) runRelease(ctx context.Context, key jobdb.JobKey, worker workflow.JobWorker, tasks []workflow.TaskWorker) error {
	runner, err := workflow.GetJobForRun(ctx, f.runtime, workflow.GetJobForRunRequest{JobKey: key, JobWorker: worker, TaskWorkers: tasks, WorkerID: "release-fixture", LeaseDuration: time.Minute})
	if err != nil {
		return fmt.Errorf("start %s: %w", key.JobId, err)
	}
	_, err = runner.Run(nil)
	return err
}
