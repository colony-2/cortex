package cortex

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"path/filepath"
	"testing"
	"time"

	"github.com/colony-2/c2j/pkg/execution"
	"github.com/colony-2/c2j/pkg/executionruntime"
	"github.com/colony-2/c2j/pkg/git/common"
	"github.com/colony-2/c2j/pkg/git/gitstate"
	"github.com/colony-2/c2j/pkg/input"
	"github.com/colony-2/c2j/pkg/ops"
	recipeops "github.com/colony-2/c2j/pkg/ops/recipe"
	"github.com/colony-2/c2j/pkg/permissions"
	"github.com/colony-2/c2j/pkg/task"
	workerops "github.com/colony-2/c2j/pkg/worker/ops"
	c2workflow "github.com/colony-2/c2j/pkg/worker/workflow"
	"github.com/colony-2/colony2/server/internal/testjobdb"
	"github.com/colony-2/jobdb/pkg/jobdb"
	sqliteruntime "github.com/colony-2/jobdb/pkg/jobdb/runtime/sqlite"
	"github.com/colony-2/jobdb/pkg/workflow"
	"github.com/stretchr/testify/require"
)

func TestConversationInspectThenWaitSQLite(t *testing.T) {
	for _, scenario := range []struct {
		name  string
		mixed bool
	}{{"independent only", false}, {"with recorded child", true}} {
		t.Run(scenario.name, func(t *testing.T) {
			ctx := testjobdb.Context(context.Background())
			repo := t.TempDir()
			_, err := common.ExecuteGitCommand(ctx, repo, "init", "-b", "main")
			require.NoError(t, err)
			_, err = common.ExecuteGitCommand(ctx, repo, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.test", "commit", "--allow-empty", "-m", "Fixture")
			require.NoError(t, err)
			runtime, err := sqliteruntime.NewFromConfig(ctx, sqliteruntime.Config{DBPath: filepath.Join(t.TempDir(), "inspect.db"), Projects: testjobdb.Projects("tenant")})
			require.NoError(t, err)
			t.Cleanup(func() { _ = runtime.Close(ctx) })
			_, err = runtime.CreateCell(ctx, jobdb.CreateCellRequest{TenantID: "tenant", Name: "cell", Repo: "example.test/cell"})
			require.NoError(t, err)
			for id, kind := range map[string]string{"prerequisite": "other", "parent": "recipe"} {
				_, err = runtime.SubmitJob(ctx, jobdb.SubmitJobRequest{Job: jobdb.SubmitJob{TenantId: "tenant", JobID: id, JobType: kind, Cell: "cell", Data: jobdb.NewTaskDataOrPanic(nil)}})
				require.NoError(t, err)
			}
			parent := jobdb.JobKey{TenantId: "tenant", JobId: "parent"}
			child := jobdb.JobKey{TenantId: "tenant", JobId: "child"}
			engine, err := workflow.NewEngineBuilder().WithRuntime(runtime).BuildEngine()
			require.NoError(t, err)
			control := &c2workflow.SWFWorkflowControl{Engine: engine}
			registry, err := workerops.NewActivityRegistry()
			require.NoError(t, err)
			const inspect = "recipe.await_result_soft:inspect"
			if _, registered := registry.Get(inspect); !registered {
				for _, op := range recipeops.GetOps() {
					if op.GetMetadata().Type == "recipe.await_result_soft" {
						require.NoError(t, registry.Register(op))
					}
				}
			}
			guard := executionruntime.New(runtime, execution.Allocation{SchemaVersion: 1})
			guard.Issuer = permissions.JobDBIssuer{}
			tasks := registry.GetTaskWorkers(ops.NewServiceDepsBuilder().WithWorkflowControl(control).Build())
			for index, worker := range tasks {
				tasks[index] = guard.WrapTaskWorker(worker)
			}
			const start = "fixture-submit-child"
			tasks = append(tasks, fixtureChildTask{start, func(tc workflow.TaskContext) (jobdb.TaskData, error) {
				_, err := tc.SubmitJob(tc.Context(), jobdb.SubmitJob{TenantId: "tenant", JobID: child.JobId, JobType: "other", Cell: "cell", Metadata: json.RawMessage(`{"title":"Release validation"}`), Data: jobdb.NewTaskDataOrPanic(nil)})
				if err != nil {
					return nil, err
				}
				output, err := task.NewOutputEnvelope(task.OutputKindActivityInvocationOutput, map[string]any{"jobs": map[string]any{"items": []map[string]string{{"job_id": child.JobId, "tenant_id": "tenant", "parent_invocation_hash": "fixture"}}}})
				if err != nil {
					return nil, err
				}
				return jobdb.NewTaskDataOrPanic(output), nil
			}})
			worker := workflow.ExecutionWorker{JobType: "recipe", Execute: func(exec workflow.ExecutionContext, _ jobdb.JobData) (jobdb.JobData, error) {
				call := func(site, kind string, arguments map[string]any) (jobdb.TaskData, error) {
					return exec.DoTask(workflow.TaskCall{Site: site, TaskType: kind, ContractVersion: 1, Command: json.RawMessage(`{}`)}, func(context.Context) (jobdb.TaskData, error) {
						return workerops.NewInvocationTaskData(workerops.ActivityInvocationRequest{Input: arguments, Const: true, GitTaskContext: gitstate.GlobalGitTaskContext{BaseRepo: repo, BaseRef: "main"}})
					})
				}
				inspectJob := func(site, id, mode string) (jobdb.TaskData, error) {
					return call(site, inspect, map[string]any{
						"target": map[string]string{"job": id}, "wait": map[string]string{"on": "job", "condition": "complete"}, "return_when": mode,
					})
				}
				if scenario.mixed {
					if _, err := call("start-child", start, nil); err != nil {
						return nil, err
					}
					if _, err := inspectJob("inspect-running-child", child.JobId, "current_status"); err != nil {
						return nil, err
					}
					if _, err := inspectJob("read-child", child.JobId, "terminal"); err != nil {
						return nil, err
					}
				}
				if _, err := inspectJob("inspect-independent", "prerequisite", "current_status"); err != nil {
					return nil, err
				}
				return inspectJob("wait-independent", "prerequisite", "terminal")
			}}
			run := func(blockingOn string) jobdb.JobInfo {
				t.Helper()
				runner, err := workflow.GetJobForRun(ctx, guard, workflow.GetJobForRunRequest{JobKey: parent, JobWorker: worker, TaskWorkers: tasks, WorkerID: "fixture", LeaseDuration: time.Minute})
				require.NoError(t, err)
				outcome, err := runner.Run(nil)
				require.NoError(t, err)
				require.Equal(t, workflow.JobRunSuspended, outcome.Status, "%v", outcome.JobError)
				status, err := runtime.GetJob(ctx, parent)
				require.NoError(t, err)
				require.NotNil(t, status.BlockingWait)
				require.Len(t, status.BlockingWait.Dependencies, 1)
				require.Equal(t, blockingOn, status.BlockingWait.Dependencies[0].Target.JobID)
				return status
			}
			const recorded = "  Release cancelled.\n\nKeep the original text.  \n"
			wantChildLists := 0
			if scenario.mixed {
				wantChildLists = 1
			}
			counts := &threadReadCounts{Engine: engine, JobRunReader: runtime}
			history, err := input.NewHistoryService(input.HistoryConfig{Reader: conversationHistoryReader{HistoryReader: control, runtime: counts}})
			require.NoError(t, err)
			server := &Server{engine: counts, history: history, chapters: &countedChapterLookup{chapterReader: runtime, chapterLookup: runtime}}
			poll := func(cursor string, code, scans int) *httptest.ResponseRecorder {
				counts.childLists, counts.lists, counts.scans, counts.details = 0, 0, 0, 0
				request := httptest.NewRequest("GET", "/conversation?thread=true&since_snapshot="+url.QueryEscape(cursor), nil).WithContext(ctx)
				response := httptest.NewRecorder()
				server.handleThreadConversation(response, withHistoryVars(request, parent.TenantId, parent.JobId))
				require.Equal(t, code, response.Code, response.Body.String())
				require.Equal(t, wantChildLists, counts.childLists)
				require.Equal(t, 1+wantChildLists, counts.lists)
				require.Equal(t, 1, counts.details)
				require.Equal(t, scans, counts.scans)
				return response
			}
			var page struct {
				Cursor   string         `json:"thread_cursor"`
				Child    *childActivity `json:"child_activity"`
				Activity struct {
					Value jobWithExecutionRequirements `json:"value"`
				} `json:"activity"`
			}
			if scenario.mixed {
				run(child.JobId)
				pending := poll("", http.StatusOK, 1)
				require.NoError(t, json.Unmarshal(pending.Body.Bytes(), &page))
				require.NotNil(t, page.Child)
				require.Len(t, page.Child.Messages, 2, "the running inspection is not a result read: %+v", page.Child.Messages)
				require.Equal(t, "submission", page.Child.Messages[0].Kind)
				require.Equal(t, "wait", page.Child.Messages[1].Kind)
				require.Equal(t, "PENDING", page.Child.Messages[1].State)
				require.NoError(t, runtime.CancelJob(ctx, jobdb.CancelJobRequest{JobKey: child, Reason: recorded}))
			}
			status := run("prerequisite")
			first := poll("", http.StatusOK, 1)
			require.NoError(t, json.Unmarshal(first.Body.Bytes(), &page))
			require.Equal(t, status.BlockingWait, page.Activity.Value.BlockingWait)
			if scenario.mixed {
				require.NotNil(t, page.Child)
				require.Len(t, page.Child.Messages, 3, "the earlier inspection stays absent after the child finishes: %+v", page.Child.Messages)
				require.Equal(t, "submission", page.Child.Messages[0].Kind)
				require.Equal(t, "wait", page.Child.Messages[1].Kind)
				require.Equal(t, "SATISFIED", page.Child.Messages[1].State)
				result := page.Child.Messages[2]
				require.Equal(t, "result", result.Kind)
				require.Equal(t, child.JobId, result.JobID)
				require.Equal(t, "Release validation", result.Title)
				require.Equal(t, &childResult{Type: "cancelled", Message: recorded}, result.Result)
				require.False(t, result.Completion)
			} else {
				require.Nil(t, page.Child)
			}
			require.NotEmpty(t, page.Cursor)
			poll(page.Cursor, http.StatusNoContent, 0)
		})
	}
}
