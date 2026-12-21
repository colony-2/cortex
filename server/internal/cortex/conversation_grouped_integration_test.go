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
	"github.com/colony-2/c2j/pkg/grouping"
	"github.com/colony-2/c2j/pkg/input"
	"github.com/colony-2/c2j/pkg/jobdbschema"
	"github.com/colony-2/c2j/pkg/ops"
	recipeops "github.com/colony-2/c2j/pkg/ops/recipe"
	"github.com/colony-2/c2j/pkg/starter"
	"github.com/colony-2/c2j/pkg/task"
	workerops "github.com/colony-2/c2j/pkg/worker/ops"
	c2workflow "github.com/colony-2/c2j/pkg/worker/workflow"
	"github.com/colony-2/c2j/pkg/workflowctl"
	"github.com/colony-2/colony2/server/internal/testjobdb"
	"github.com/colony-2/jobdb/pkg/jobdb"
	sqliteruntime "github.com/colony-2/jobdb/pkg/jobdb/runtime/sqlite"
	"github.com/colony-2/jobdb/pkg/workflow"
	"github.com/stretchr/testify/require"
)

func TestConversationGroupedWaitSQLite(t *testing.T) {
	for _, scenario := range []struct {
		name          string
		reused, mixed bool
	}{
		{name: "new shared receiver"},
		{name: "reused shared receiver", reused: true},
		{name: "shared receiver and actual child in the same start and wait", mixed: true},
	} {
		t.Run(scenario.name, func(t *testing.T) {
			ctx := testjobdb.Context(context.Background())
			repo := t.TempDir()
			_, err := common.ExecuteGitCommand(ctx, repo, "init", "-b", "main")
			require.NoError(t, err)
			_, err = common.ExecuteGitCommand(ctx, repo, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.test", "commit", "--allow-empty", "-m", "Fixture")
			require.NoError(t, err)
			runtime, err := sqliteruntime.NewFromConfig(ctx, sqliteruntime.Config{DBPath: filepath.Join(t.TempDir(), "grouped.db"), Projects: testjobdb.Projects("tenant")})
			require.NoError(t, err)
			t.Cleanup(func() { _ = runtime.Close(ctx) })
			parentCell, err := runtime.CreateCell(ctx, jobdb.CreateCellRequest{TenantID: "tenant", Name: "cell", Repo: "example.test/cell"})
			require.NoError(t, err)
			_, err = runtime.CreateCell(ctx, jobdb.CreateCellRequest{TenantID: "tenant", Name: "private", Repo: "example.test/private"})
			require.NoError(t, err)
			require.NoError(t, jobdbschema.Register(ctx, runtime, "tenant"))
			parent, err := runtime.SubmitJob(ctx, jobdb.SubmitJobRequest{Job: jobdb.SubmitJob{TenantId: "tenant", JobID: "parent", JobType: "recipe", Cell: "cell", Data: jobdb.NewTaskDataOrPanic(nil)}})
			require.NoError(t, err)
			engine, err := workflow.NewEngineBuilder().WithRuntime(runtime).BuildEngine()
			require.NoError(t, err)
			group := map[string]any{"key": "shared receiver", "content": map[string]any{"value": "contribution"}}
			var reusedID string
			if scenario.reused {
				ref, err := starter.StartOrAppendRecipeJob(ctx, workflowctl.StartJob{TenantId: "tenant", Cell: "cell", RecipeName: "batch", GitRef: "main"},
					grouping.Spec{Present: true, Value: group}, jobdbschema.WorkflowEngine{Engine: engine, Registry: runtime})
				require.NoError(t, err)
				reusedID = ref.JobID
			}
			control := &c2workflow.SWFWorkflowControl{Engine: engine}
			registry, err := workerops.NewActivityRegistry()
			require.NoError(t, err)
			const start, wait = "recipes.run_and_wait:start", "recipes.run_and_wait:await"
			if _, registered := registry.Get(start); !registered {
				for _, op := range recipeops.GetOps() {
					if op.GetMetadata().Type == "recipes.run_and_wait" {
						require.NoError(t, registry.Register(op))
					}
				}
			}
			guard := executionruntime.New(runtime, execution.Allocation{SchemaVersion: 1})
			tasks := registry.GetTaskWorkers(ops.NewServiceDepsBuilder().WithWorkflowControl(control).Build())
			for index, worker := range tasks {
				tasks[index] = guard.WrapTaskWorker(worker)
			}
			var started workerops.ActivityInvocationOutput
			var output recipeops.StartedJobs
			worker := workflow.ExecutionWorker{JobType: "recipe", Execute: func(exec workflow.ExecutionContext, _ jobdb.JobData) (jobdb.JobData, error) {
				call := func(kind string, arguments map[string]any) (jobdb.TaskData, error) {
					return exec.DoTask(workflow.TaskCall{Site: kind, TaskType: kind, ContractVersion: 1, Command: json.RawMessage(`{}`)}, func(context.Context) (jobdb.TaskData, error) {
						return workerops.NewInvocationTaskData(workerops.ActivityInvocationRequest{Input: arguments, Const: true, GitTaskContext: gitstate.GlobalGitTaskContext{BaseRepo: repo, BaseRef: "main"}})
					})
				}
				recipes := []map[string]any{{"name": "batch", "cell_name": "cell", "grouping": group}}
				if scenario.mixed {
					recipes = append(recipes, map[string]any{"name": "validate", "cell_name": "private", "title": "Private validation"})
				}
				data, err := call(start, map[string]any{"git_ref": "main", "recipes": recipes, "wait": map[string]string{"on": "job", "condition": "complete"}})
				if err != nil {
					return nil, err
				}
				var envelope task.OutputEnvelope
				require.NoError(t, json.Unmarshal(data.GetDataOrPanic(), &envelope))
				require.NoError(t, envelope.DecodePayload(&started))
				require.NoError(t, ops.DecodeWithJsonTags(started.OpOutput, &output))
				require.Len(t, output.Items, len(recipes))
				return call(wait, started.OpOutput)
			}}
			run := func() {
				t.Helper()
				runner, err := workflow.GetJobForRun(ctx, guard, workflow.GetJobForRunRequest{JobKey: parent.JobKey, JobWorker: worker, TaskWorkers: tasks, WorkerID: "fixture", LeaseDuration: time.Minute})
				require.NoError(t, err)
				outcome, err := runner.Run(nil)
				require.NoError(t, err)
				require.Equal(t, workflow.JobRunSuspended, outcome.Status, "%v", outcome.JobError)
			}
			run()
			receiverID := output.Items[0].JobID
			require.Equal(t, receiverID, started.Jobs.Items[0].JobID)
			require.Empty(t, started.Jobs.Items[0].ParentInvocationHash)
			if scenario.reused {
				require.Equal(t, reusedID, receiverID)
			}
			jobKey := func(id string) jobdb.JobKey { return jobdb.JobKey{TenantId: "tenant", JobId: id} }
			receiver, err := runtime.ListJobs(ctx, jobdb.ListJobsRequest{TenantIds: []string{"tenant"}, JobKeys: []jobdb.JobKey{jobKey(receiverID)}, PageSize: 1})
			require.NoError(t, err)
			require.Len(t, receiver.Jobs, 1)
			require.Empty(t, receiver.Jobs[0].ParentJobID)
			parentStatus, err := runtime.GetJob(ctx, parent.JobKey)
			require.NoError(t, err)
			require.NotNil(t, parentStatus.BlockingWait)
			var dependencyIDs []string
			for _, dependency := range parentStatus.BlockingWait.Dependencies {
				dependencyIDs = append(dependencyIDs, dependency.Target.JobID)
			}
			wantChildLists := 0
			var childID string
			if scenario.mixed {
				childID = output.Items[1].JobID
				require.Equal(t, childID, started.Jobs.Items[1].JobID)
				require.NotEmpty(t, started.Jobs.Items[1].ParentInvocationHash)
				wantChildLists = 1
			}
			require.Equal(t, []string{receiverID}, dependencyIDs)

			counts := &threadReadCounts{Engine: engine, JobRunReader: runtime}
			history, err := input.NewHistoryService(input.HistoryConfig{Reader: conversationHistoryReader{HistoryReader: control, runtime: counts}})
			require.NoError(t, err)
			server := &Server{engine: counts, history: history, chapters: &countedChapterLookup{chapterReader: runtime, chapterLookup: runtime}}
			type responsePage struct {
				Cursor    string         `json:"thread_cursor"`
				Child     *childActivity `json:"child_activity"`
				ChildOnly bool           `json:"child_activity_only"`
				Activity  struct {
					Value jobWithExecutionRequirements `json:"value"`
				} `json:"activity"`
			}
			poll := func(cursor string, code, scans int) (responsePage, string) {
				t.Helper()
				counts.childLists, counts.lists, counts.scans, counts.details = 0, 0, 0, 0
				request := httptest.NewRequest("GET", "/conversation?thread=true&since_snapshot="+url.QueryEscape(cursor), nil).WithContext(ctx)
				response := httptest.NewRecorder()
				server.handleThreadConversation(response, withHistoryVars(request, parent.JobKey.TenantId, parent.JobKey.JobId))
				require.Equal(t, code, response.Code, response.Body.String())
				require.Equal(t, wantChildLists, counts.childLists)
				require.Equal(t, 1+wantChildLists, counts.lists)
				require.Equal(t, 1, counts.details)
				require.Equal(t, scans, counts.scans)
				var page responsePage
				if code == http.StatusOK {
					require.NoError(t, json.Unmarshal(response.Body.Bytes(), &page))
					require.NotEmpty(t, page.Cursor)
				}
				return page, response.Body.String()
			}
			initial, _ := poll("", http.StatusOK, 1)
			require.NotNil(t, initial.Activity.Value.BlockingWait)
			require.Len(t, initial.Activity.Value.BlockingWait.Dependencies, 1)
			require.Equal(t, receiverID, initial.Activity.Value.BlockingWait.Dependencies[0].Target.JobID)
			require.NotContains(t, initial.Activity.Value.WaitFor, childID)
			poll(initial.Cursor, http.StatusNoContent, 0)
			if !scenario.mixed {
				require.Nil(t, initial.Child)
				return
			}
			require.NotNil(t, initial.Child)
			require.Len(t, initial.Child.Messages, 1)
			message := initial.Child.Messages[0]
			require.Equal(t, childID, message.JobID)
			require.Equal(t, "Private validation", message.Title)
			require.Equal(t, "submission", message.Kind)
			require.Nil(t, message.Result)
			counts.childContext = func(requestContext context.Context) context.Context {
				authority, _ := jobdb.CellAuthorityFromContext(requestContext)
				authority.Cells = map[string]bool{parentCell.ID: true}
				return jobdb.WithCellAuthority(requestContext, authority)
			}
			revoked, body := poll(initial.Cursor, http.StatusOK, 0)
			require.True(t, revoked.ChildOnly)
			require.NotNil(t, revoked.Child)
			require.Empty(t, revoked.Child.Messages)
			require.NotContains(t, body, childID)
			require.NotContains(t, body, "Private validation")
			poll(revoked.Cursor, http.StatusNoContent, 0)
			fresh, body := poll("", http.StatusOK, 1)
			require.Empty(t, fresh.Child.Messages)
			require.NotContains(t, body, childID)
			require.Len(t, fresh.Activity.Value.BlockingWait.Dependencies, 1)
			require.Equal(t, receiverID, fresh.Activity.Value.BlockingWait.Dependencies[0].Target.JobID)

			require.NoError(t, runtime.CancelJob(ctx, jobdb.CancelJobRequest{JobKey: jobKey(receiverID), Reason: "Finished grouped fixture"}))
			run()
			parentStatus, err = runtime.GetJob(ctx, parent.JobKey)
			require.NoError(t, err)
			require.NotNil(t, parentStatus.BlockingWait)
			require.Len(t, parentStatus.BlockingWait.Dependencies, 1)
			require.Equal(t, childID, parentStatus.BlockingWait.Dependencies[0].Target.JobID)
			stillRevoked, body := poll(fresh.Cursor, http.StatusOK, 1)
			require.Empty(t, stillRevoked.Child.Messages)
			require.Empty(t, stillRevoked.Activity.Value.BlockingWait.Dependencies)
			require.NotContains(t, body, childID)
		})
	}
}
