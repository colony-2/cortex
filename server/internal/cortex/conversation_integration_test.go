package cortex

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/colony-2/c2j/pkg/artifacts"
	"github.com/colony-2/c2j/pkg/input"
	"github.com/colony-2/c2j/pkg/jobdbschema"
	"github.com/colony-2/c2j/pkg/story"
	"github.com/colony-2/c2j/pkg/task"
	workerops "github.com/colony-2/c2j/pkg/worker/ops"
	c2workflow "github.com/colony-2/c2j/pkg/worker/workflow"
	"github.com/colony-2/colony2/server/internal/testjobdb"
	"github.com/colony-2/jobdb/pkg/jobdb"
	sqliteruntime "github.com/colony-2/jobdb/pkg/jobdb/runtime/sqlite"
	"github.com/colony-2/jobdb/pkg/workflow"
	"github.com/gorilla/mux"
	"github.com/stretchr/testify/require"
)

// Reads go through Cortex HTTP and the public history reader over file-backed
// SQLite. A controlled worker only creates the two retained review occurrences.
func TestConversationSQLiteReopening(t *testing.T) {
	ctx := testjobdb.Context(context.Background())
	path := filepath.Join(t.TempDir(), "history.db")
	cfg := sqliteruntime.Config{DBPath: path, Projects: testjobdb.Projects("tenant")}
	rt, err := sqliteruntime.NewFromConfig(ctx, cfg)
	require.NoError(t, err)
	defer func() { _ = rt.Close(ctx) }()
	_, err = rt.CreateCell(ctx, jobdb.CreateCellRequest{TenantID: "tenant", Name: "test", Repo: "example.test/test"})
	require.NoError(t, err)
	_, err = rt.CreateCell(ctx, jobdb.CreateCellRequest{TenantID: "tenant", Name: "documents", Repo: "example.test/documents"})
	require.NoError(t, err)
	original := jobdb.NewArtifactFromBytes("original.md", []byte("first original document"))
	_, err = rt.SubmitJob(ctx, jobdb.SubmitJobRequest{Job: jobdb.SubmitJob{TenantId: "tenant", JobID: "producer", JobType: "source", Data: jobdb.NewTaskDataOrPanic(nil, original), Cell: "documents", CellRepo: "example.test/documents"}})
	require.NoError(t, err)
	key, err := original.ArtifactKey()
	require.NoError(t, err)
	forms := []input.InputForm{}
	for _, id := range []string{"review-one", "review-two"} {
		forms = append(forms, input.InputForm{Kind: "review", Title: id, RequestID: id, Documents: map[string]artifacts.Ref{"brief": artifacts.NewStoredRef(key)}, Fields: []input.FormField{{ID: "decision", Type: input.FieldTypeShortAnswer, Question: "Decision", Required: true}, {ID: "attachment", Type: input.FieldTypeFileUpload, Question: "Attachment"}}})
	}
	// Force the second frozen form into JobDB's artifact store.
	forms[1].Fields[0].Question = strings.Repeat("Explain the decision. ", 6500)
	worker := workflow.ExecutionWorker{JobType: "recipe", Execute: func(c workflow.ExecutionContext, _ jobdb.JobData) (jobdb.JobData, error) {
		for i, form := range forms {
			raw, e := json.Marshal(form)
			if e != nil {
				return nil, e
			}
			var value map[string]any
			if e = json.Unmarshal(raw, &value); e != nil {
				return nil, e
			}
			_, e = c.DoTask(workflow.TaskCall{Site: fmt.Sprint("input-", i), TaskType: "input:collect_user_input", ContractVersion: 1, Command: raw}, func(context.Context) (jobdb.TaskData, error) {
				return workerops.NewInvocationTaskData(workerops.ActivityInvocationRequest{Input: value})
			})
			if e != nil {
				return nil, e
			}
		}
		output := map[string]any{
			"summary": "Legacy summary must not take precedence",
			"result": conversationResult{Type: "result/v1", Summary: "The terminal report.", Documents: []resultDocument{
				{DocumentID: "review/options.md", Title: "Installation options"},
				{DocumentID: "checks/clean-install.txt"},
			}},
			"artifact_refs": map[string]artifacts.Ref{
				"review/options.md":        {Kind: artifacts.RefKindAttached, Name: "options.md"},
				"checks/clean-install.txt": {Kind: artifacts.RefKindAttached, Name: "install.txt"},
				"unlisted.txt":             {Kind: artifacts.RefKindAttached, Name: "unlisted.txt"},
			},
		}
		return jobdb.NewTaskData(output, jobdb.NewArtifactFromBytes("options.md", []byte("# Options\n\nWorking recipe.")), jobdb.NewArtifactFromBytes("install.txt", []byte("clean install log")), jobdb.NewArtifactFromBytes("unlisted.txt", []byte("unlisted export")))
	}}
	policy := jobdb.DefaultRunPolicy()
	policy.Retry.MaximumAttempts = 1
	handle, err := rt.SubmitJob(ctx, jobdb.SubmitJobRequest{Job: jobdb.SubmitJob{TenantId: "tenant", JobID: "job", JobType: "recipe", Data: jobdb.NewTaskDataOrPanic(map[string]any{}), RunPolicy: policy, Cell: "test", CellRepo: "example.test/test"}})
	require.NoError(t, err)
	run := func(key jobdb.JobKey) {
		r, e := workflow.GetJobForRun(ctx, rt, workflow.GetJobForRunRequest{JobKey: key, JobWorker: worker, WorkerID: "fixture", LeaseDuration: time.Minute})
		require.NoError(t, e)
		_, e = r.Run(nil)
		require.NoError(t, e)
	}
	var server *Server
	var runtime *input.Runtime
	var reader *countingHistoryReader
	setup := func() {
		engine, e := workflow.NewEngineBuilder().WithRuntime(rt).BuildEngine()
		require.NoError(t, e)
		ctl := &c2workflow.SWFWorkflowControl{Engine: engine}
		reader = &countingHistoryReader{HistoryReader: ctl}
		history, e := input.NewHistoryService(input.HistoryConfig{Reader: conversationHistoryReader{HistoryReader: reader}})
		require.NoError(t, e)
		runtime, e = input.NewRuntime(ctl, nil)
		require.NoError(t, e)
		server = &Server{engine: engine, history: history, inputs: runtime}
	}
	setup()
	readContext := ctx
	read := func(tenant, suffix string, status int) string {
		r := httptest.NewRequest("GET", "/"+tenant+"/job"+suffix, nil).WithContext(readContext)
		// The same mux variables and guard as registered production routes.
		r = withHistoryVars(r, tenant, "job")
		w := httptest.NewRecorder()
		switch {
		case strings.HasPrefix(suffix, "/artifact"):
			server.requireArchivedJob(server.handleConversationArtifact)(w, r)
		case strings.HasPrefix(suffix, "/entry"):
			server.requireArchivedJob(server.handleConversationEntry)(w, r)
		default:
			server.requireArchivedJob(server.handleConversation)(w, r)
		}
		require.Equal(t, status, w.Code, w.Body.String())
		return w.Body.String()
	}
	newThreadServer := func() (*Server, *threadReadCounts, *singleEntryThreadHistory, *countedChapterLookup) {
		engine := &threadReadCounts{Engine: server.engine, JobRunReader: rt}
		history, err := input.NewHistoryService(input.HistoryConfig{Reader: conversationHistoryReader{HistoryReader: reader, runtime: engine}})
		require.NoError(t, err)
		pages := &singleEntryThreadHistory{HistoryService: history, HistorySnapshotService: history.(input.HistorySnapshotService)}
		storyReader, err := story.New(story.ServiceConfig{Engine: snapshotStoryEngine{jobdbschema.WorkflowEngine{Engine: engine, Registry: rt}}})
		require.NoError(t, err)
		lookup := &countedChapterLookup{chapterReader: rt, chapterLookup: rt}
		threadServer := &Server{engine: engine, history: pages, story: storyReader, chapters: lookup}
		return threadServer, engine, pages, lookup
	}
	var previousCursor *threadCursor
	checkThread := func(expected *input.UserInputDetails, count int) {
		beforeArtifacts := reader.artifactReads
		threadServer, engine, pages, lookup := newThreadServer()
		path := "/conversation?thread=true"
		if previousCursor != nil {
			threadServer.threadCursors.remember(previousCursor)
			path += "&since_snapshot=" + url.QueryEscape(previousCursor.token)
		}
		w := httptest.NewRecorder()
		threadServer.handleThreadConversation(w, withHistoryVars(httptest.NewRequest("GET", path, nil).WithContext(ctx), "tenant", "job"))
		require.Equal(t, http.StatusOK, w.Code, w.Body.String())
		var result struct {
			ThreadCursor   string `json:"thread_cursor"`
			ReusedEntries  int    `json:"reused_entries"`
			Entries        []conversationEntry
			NextPageToken  string              `json:"next_page_token"`
			CurrentInput   json.RawMessage     `json:"current_input"`
			Documents      conversationSection `json:"final_documents"`
			InputArtifacts json.RawMessage     `json:"input_artifacts"`
		}
		require.NoError(t, json.Unmarshal(w.Body.Bytes(), &result))
		require.NotEmpty(t, result.ThreadCursor)
		reused := 0
		if expected == nil {
			reused = 1
		}
		require.Equal(t, reused, result.ReusedEntries)
		require.Len(t, result.Entries, count-reused)
		if previousCursor != nil {
			require.Equal(t, "answered", result.Entries[0].State)
			require.Equal(t, []int64{previousCursor.nextOrdinal}, lookup.ordinals)
		}
		previousCursor = threadServer.threadCursors.find(handle.JobKey, result.ThreadCursor)
		require.NotNil(t, previousCursor)
		require.Equal(t, 1, engine.lists)
		require.Equal(t, 1, engine.details)
		lookup.ordinals = nil
		poll := httptest.NewRecorder()
		path = "/conversation?thread=true&since_snapshot=" + url.QueryEscape(result.ThreadCursor)
		threadServer.handleThreadConversation(poll, withHistoryVars(httptest.NewRequest("GET", path, nil).WithContext(ctx), "tenant", "job"))
		require.Equal(t, http.StatusNoContent, poll.Code, poll.Body.String())
		require.Empty(t, poll.Body.Bytes())
		require.Equal(t, []int64{previousCursor.nextOrdinal}, lookup.ordinals)
		require.Equal(t, count, pages.reads, "continuations are served by the same retained snapshot")
		require.Empty(t, result.NextPageToken)
		require.NotEmpty(t, result.InputArtifacts)
		require.Equal(t, "available", result.Documents.Availability)
		expectedJSON, err := json.Marshal(expected)
		require.NoError(t, err)
		require.JSONEq(t, string(expectedJSON), string(result.CurrentInput))
		require.Equal(t, 1, engine.scans)
		require.Equal(t, 2, engine.lists)
		require.Zero(t, engine.childLists)
		require.Equal(t, 2, engine.details)
		require.Equal(t, count-1, reader.artifactReads-beforeArtifacts, "only the second frozen form needs an artifact read")
	}
	run(handle.JobKey)
	current, err := runtime.GetDetails(ctx, "tenant", "job")
	require.NoError(t, err)
	checkThread(current, 1)
	var first input.JobInputStoryPage
	body := read("tenant", "", 200)
	require.NoError(t, json.Unmarshal([]byte(body), &first))
	// CV-027: actual retained-history HTTP response also composes current sections.
	var aggregate struct {
		Activity struct {
			Availability string
			Value        struct {
				JobID string `json:"job_id"`
			}
		}
		Documents struct {
			Availability string
			Value        struct{ State string }
		} `json:"final_documents"`
		Merges []input.HistoryMergeEntry
	}
	require.NoError(t, json.Unmarshal([]byte(body), &aggregate))
	require.Equal(t, "available", aggregate.Activity.Availability)
	require.Equal(t, "job", aggregate.Activity.Value.JobID)
	require.Equal(t, "available", aggregate.Documents.Availability)
	require.Equal(t, "pending", aggregate.Documents.Value.State)
	require.Len(t, first.Entries, 1)
	firstID := first.Entries[0].EntryID
	_, err = runtime.SubmitFormResponse(ctx, "tenant", "job", input.FormSubmission{RequestID: forms[0].RequestID, SubmissionID: "accept-one", Fields: map[string]any{"decision": "approve", "attachment": jobdb.NewArtifactFromBytes("answer.md", []byte("accepted response attachment"))}}, input.Actor{ID: "reviewer", Kind: "human"})
	require.NoError(t, err)
	run(handle.JobKey)
	current, err = runtime.GetDetails(ctx, "tenant", "job")
	require.NoError(t, err)
	checkThread(current, 2)
	var second input.JobInputStoryPage
	require.NoError(t, json.Unmarshal([]byte(read("tenant", "", 200)), &second))
	require.Len(t, second.Entries, 2)
	require.Equal(t, "answered", second.Entries[0].State)
	require.NotEqual(t, firstID, second.Entries[1].EntryID)
	require.NoError(t, rt.Close(ctx))
	rt, err = sqliteruntime.NewFromConfig(ctx, cfg)
	require.NoError(t, err)
	setup()
	var paged input.JobInputStoryPage
	var reviewPage struct {
		input.JobInputStoryPage
		Entries []conversationEntry `json:"entries"`
	}
	require.NoError(t, json.Unmarshal([]byte(read("tenant", "?page_size=1&include_review_attachments=true", 200)), &reviewPage))
	paged = reviewPage.JobInputStoryPage
	require.NotEmpty(t, paged.NextPageToken)
	require.Equal(t, 1, reader.runReads, "the thread and attachment manifests share one JobDB run read")
	require.Len(t, reviewPage.Entries, 1)
	require.Equal(t, firstID, reviewPage.Entries[0].EntryID)
	manifests := reviewPage.Entries[0].ReviewAttachments
	require.NotNil(t, manifests)
	require.Len(t, manifests.Request, 1)
	require.NotEmpty(t, manifests.Response)
	beforeReads, err := server.engine.GetJobRun(ctx, jobdb.GetJobRunRequest{JobKey: handle.JobKey})
	require.NoError(t, err)
	var later input.JobInputStoryEntryDetail
	require.NoError(t, json.Unmarshal([]byte(read("tenant", "/entry?entry_id="+url.QueryEscape(second.Entries[1].EntryID)+"&snapshot_token="+url.QueryEscape(paged.SnapshotToken), 200)), &later))
	require.Equal(t, "review-two", later.RequestID)
	require.Equal(t, "pending", later.State)
	require.Equal(t, "read_only", later.Actionability.Observation)
	require.Equal(t, 1, reader.runReads, "cached detail must skip the live actionability read")
	var detail input.JobInputStoryEntryDetail
	require.NoError(t, json.Unmarshal([]byte(read("tenant", "/entry?entry_id="+url.QueryEscape(firstID), 200)), &detail))
	require.Equal(t, "review-one", detail.RequestID)
	require.True(t, detail.AcceptedResponse.Present)
	require.False(t, detail.Actionability.Actionable)
	require.Len(t, detail.RequestManifest, 1)
	memberQuery := "/artifact?entry_id=" + url.QueryEscape(firstID) + "&artifact_id=" + url.QueryEscape(detail.RequestManifest[0].ArtifactID)
	require.Equal(t, 2, reader.runReads, "a standalone detail captures one snapshot")
	require.Equal(t, "first original document", read("tenant", memberQuery+"&snapshot_token="+url.QueryEscape(paged.SnapshotToken), 200))
	require.Equal(t, 2, reader.runReads, "opening a cached attachment needs only its bytes")
	require.Equal(t, "first original document", read("tenant", memberQuery, 200))
	require.Equal(t, 3, reader.runReads, "a standalone attachment reuses the snapshot obtained for the membership lookup")
	require.NotEmpty(t, detail.ResponseManifest)
	attachmentQuery := "/artifact?entry_id=" + url.QueryEscape(firstID) + "&artifact_id=" + url.QueryEscape(detail.ResponseManifest[0].ArtifactID)
	require.Equal(t, "accepted response attachment", read("tenant", attachmentQuery, 200))
	// A cached snapshot never grants access to the original producer. This
	// context can inspect the review job but cannot inspect its document cell.
	readContext = jobdb.WithCellAuthority(context.Background(), jobdb.CellAuthority{Principal: "review-reader", TenantID: "tenant", Permissions: map[string]bool{"jobs.list": true}, Cells: map[string]bool{handle.CellID: true}})
	read("tenant", "/entry?entry_id="+url.QueryEscape(firstID)+"&snapshot_token="+url.QueryEscape(detail.SnapshotToken), 200)
	read("tenant", memberQuery+"&snapshot_token="+url.QueryEscape(detail.SnapshotToken), 404)
	// Read authority is sufficient to reopen retained bytes, but cannot acquire
	// execution work. The reads above and below must not advance the job.
	readContext = jobdb.WithCellAuthority(context.Background(), jobdb.CellAuthority{Principal: "history-reader", TenantID: "tenant", Permissions: map[string]bool{"jobs.list": true}})
	require.Equal(t, "first original document", read("tenant", memberQuery, 200))
	_, err = rt.PollWork(readContext, jobdb.PollWorkRequest{TenantId: "tenant", WorkerID: "forbidden-reader", Routes: []jobdb.Route{{JobType: "recipe"}}, Limit: 1})
	require.ErrorIs(t, err, jobdb.ErrCellForbidden)
	readContext = ctx
	read("foreign", memberQuery, 404)
	read("tenant", "/artifact?entry_id="+url.QueryEscape(firstID)+"&artifact_id=arbitrary", 404)
	afterReads, err := server.engine.GetJobRun(ctx, jobdb.GetJobRunRequest{JobKey: handle.JobKey})
	require.NoError(t, err)
	require.Equal(t, len(beforeReads.Execution), len(afterReads.Execution), "historical reads must not advance execution")
	_, err = runtime.SubmitFormResponse(ctx, "tenant", "job", input.FormSubmission{RequestID: forms[0].RequestID, SubmissionID: "stale", Fields: map[string]any{"decision": "approve"}}, input.Actor{ID: "reviewer", Kind: "human"})
	require.Error(t, err)
	_, err = runtime.SubmitFormResponse(ctx, "tenant", "job", input.FormSubmission{RequestID: forms[1].RequestID, SubmissionID: "accept-two", Fields: map[string]any{"decision": "approve"}}, input.Actor{ID: "reviewer", Kind: "human"})
	require.NoError(t, err)
	run(handle.JobKey)
	checkThread(nil, 2)
	threadServer, _, _, _ := newThreadServer()
	terminal := httptest.NewRecorder()
	threadServer.handleThreadConversation(terminal, withHistoryVars(httptest.NewRequest("GET", "/conversation?thread=true", nil).WithContext(ctx), "tenant", "job"))
	require.Equal(t, http.StatusOK, terminal.Code, terminal.Body.String())
	var completed struct {
		Entries        []conversationEntry
		CurrentInput   *input.UserInputDetails `json:"current_input"`
		Activity       conversationSection
		FinalDocuments struct {
			Value struct {
				story.FinalDocuments
				ManifestID string `json:"manifest_id"`
				Result     conversationResult
			}
		} `json:"final_documents"`
	}
	require.NoError(t, json.Unmarshal(terminal.Body.Bytes(), &completed))
	require.Nil(t, completed.CurrentInput)
	require.Len(t, completed.Entries, 2)
	require.Equal(t, "answered", completed.Entries[0].State)
	final := completed.FinalDocuments.Value
	require.NotNil(t, final.AttemptOrdinal)
	require.Equal(t, final.AttemptOrdinal, completed.Activity.AttemptOrdinal)
	require.Equal(t, "The terminal report.", final.Result.Summary)
	require.Equal(t, []resultDocument{{DocumentID: "review/options.md", Title: "Installation options"}, {DocumentID: "checks/clean-install.txt"}}, final.Result.Documents)
	require.Len(t, final.Documents, 3)
	for _, file := range []struct{ alias, body string }{{"review/options.md", "# Options\n\nWorking recipe."}, {"checks/clean-install.txt", "clean install log"}} {
		response := httptest.NewRecorder()
		query := url.Values{"manifest_id": {final.ManifestID}, "alias": {file.alias}}
		threadServer.handleFinalDocument(response, withHistoryVars(httptest.NewRequest("GET", "/final-documents/document?"+query.Encode(), nil).WithContext(ctx), "tenant", "job"))
		require.Equal(t, http.StatusOK, response.Code, response.Body.String())
		require.Equal(t, file.body, response.Body.String())
	}
	require.Equal(t, "first original document", read("tenant", memberQuery, 200))
	var continued input.JobInputStoryPage
	require.NoError(t, json.Unmarshal([]byte(read("tenant", "?page_size=1&page_token="+url.QueryEscape(paged.NextPageToken), 200)), &continued))
	require.Len(t, continued.Entries, 1)
	require.Equal(t, second.Entries[1].EntryID, continued.Entries[0].EntryID)
	require.Equal(t, "pending", continued.Entries[0].State)
	require.False(t, continued.Entries[0].AcceptedResponse.Present)
	archived, err := rt.ListJobs(ctx, jobdb.ListJobsRequest{TenantIds: []string{"tenant"}, JobKeys: []jobdb.JobKey{handle.JobKey}, Stores: []jobdb.JobStore{jobdb.JobStoreArchived}})
	require.NoError(t, err)
	require.Len(t, archived.Jobs, 1)
	_, err = rt.DeleteJobs(ctx, jobdb.DeleteJobsRequest{TenantID: "tenant", JobIDs: []string{"job"}})
	require.NoError(t, err)
	visible, err := rt.ListJobs(ctx, jobdb.ListJobsRequest{TenantIds: []string{"tenant"}, JobKeys: []jobdb.JobKey{handle.JobKey}, Stores: []jobdb.JobStore{jobdb.JobStoreArchived}})
	require.NoError(t, err)
	require.Empty(t, visible.Jobs)
	require.Equal(t, "first original document", read("tenant", memberQuery, 200))
	require.Equal(t, "accepted response attachment", read("tenant", attachmentQuery, 200))
	t.Log("CT-029 bounded retained SQLite restart/archive reopening passed; protected lifetime remains upstream-dependent")

	t.Run("activity_only_cancellation", func(t *testing.T) {
		job, err := rt.SubmitJob(ctx, jobdb.SubmitJobRequest{Job: jobdb.SubmitJob{TenantId: "tenant", JobID: "cancel-review", JobType: "recipe", Data: jobdb.NewTaskDataOrPanic(map[string]any{}), RunPolicy: policy, Cell: "test", CellRepo: "example.test/test"}})
		require.NoError(t, err)
		run(job.JobKey)
		threadServer, _, _, lookup := newThreadServer()
		poll := func(token string) *httptest.ResponseRecorder {
			path := "/conversation?thread=true&since_snapshot=" + url.QueryEscape(token)
			response := httptest.NewRecorder()
			threadServer.handleThreadConversation(response, withHistoryVars(httptest.NewRequest("GET", path, nil).WithContext(ctx), job.JobKey.TenantId, job.JobKey.JobId))
			return response
		}
		type observedThread struct {
			Cursor       string                  `json:"thread_cursor"`
			CurrentInput *input.UserInputDetails `json:"current_input"`
			Activity     struct {
				Value struct {
					Completion string `json:"completion_status"`
				} `json:"value"`
			} `json:"activity"`
		}
		first := poll("")
		require.Equal(t, http.StatusOK, first.Code, first.Body.String())
		var pending observedThread
		require.NoError(t, json.Unmarshal(first.Body.Bytes(), &pending))
		require.NotEmpty(t, pending.Cursor)
		require.NotNil(t, pending.CurrentInput)
		cursor := threadServer.threadCursors.find(job.JobKey, pending.Cursor)
		require.NotNil(t, cursor)
		require.Equal(t, http.StatusNoContent, poll(pending.Cursor).Code)

		require.NoError(t, rt.CancelJob(ctx, jobdb.CancelJobRequest{JobKey: job.JobKey, Reason: "Canceled while waiting for review"}))
		_, err = lookup.chapterLookup.GetChapter(ctx, jobdb.ChapterRef{JobKey: job.JobKey, Ordinal: cursor.nextOrdinal})
		require.ErrorIs(t, err, jobdb.ErrChapterNotFound)
		for range 2 {
			updated := poll(pending.Cursor)
			require.Equal(t, http.StatusOK, updated.Code, updated.Body.String())
			var cancelled observedThread
			require.NoError(t, json.Unmarshal(updated.Body.Bytes(), &cancelled))
			require.Equal(t, "cancelled", cancelled.Activity.Value.Completion)
			require.Nil(t, cancelled.CurrentInput)
			require.NotEmpty(t, cancelled.Cursor)
			require.NotEqual(t, pending.Cursor, cancelled.Cursor)
			require.Equal(t, http.StatusNoContent, poll(cancelled.Cursor).Code)
		}
	})
}

func TestConversationChildActivitySQLite(t *testing.T) {
	ctx := testjobdb.Context(context.Background())
	rt, err := sqliteruntime.NewFromConfig(ctx, sqliteruntime.Config{DBPath: filepath.Join(t.TempDir(), "history.db"), Projects: testjobdb.Projects("tenant")})
	require.NoError(t, err)
	t.Cleanup(func() { _ = rt.Close(ctx) })
	parentCell, err := rt.CreateCell(ctx, jobdb.CreateCellRequest{TenantID: "tenant", Name: "parent", Repo: "example.test/parent"})
	require.NoError(t, err)
	_, err = rt.CreateCell(ctx, jobdb.CreateCellRequest{TenantID: "tenant", Name: "private", Repo: "example.test/private"})
	require.NoError(t, err)
	policy := jobdb.DefaultRunPolicy()
	policy.Retry.MaximumAttempts = 1
	parent, err := rt.SubmitJob(ctx, jobdb.SubmitJobRequest{Job: jobdb.SubmitJob{TenantId: "tenant", JobID: "parent", JobType: "recipe", Cell: "parent", Data: jobdb.NewTaskDataOrPanic(nil), RunPolicy: policy}})
	require.NoError(t, err)
	const title = "Private release worker"
	const recorded = "  Approved as recorded.\n\nSecond line with trailing spaces.  \n"
	const publicTitle = "Public release worker"
	worker := workflow.ExecutionWorker{JobType: "recipe", Execute: func(exec workflow.ExecutionContext, _ jobdb.JobData) (jobdb.JobData, error) {
		for _, kind := range []string{"recipes.run_and_wait:start", "recipes.run_and_wait:await", "recipe.get_result:get", "recipe.await_result_soft:inspect"} {
			_, err := exec.DoTask(workflow.TaskCall{Site: kind, TaskType: kind, ContractVersion: 1, Command: json.RawMessage(`{}`)}, func(context.Context) (jobdb.TaskData, error) {
				return workerops.NewInvocationTaskData(workerops.ActivityInvocationRequest{})
			})
			if err != nil {
				return nil, err
			}
		}
		return jobdb.NewTaskDataOrPanic(nil), nil
	}}
	var tasks []workflow.TaskWorker
	for _, kind := range []string{"recipes.run_and_wait:start", "recipes.run_and_wait:await", "recipe.get_result:get", "recipe.await_result_soft:inspect"} {
		tasks = append(tasks, fixtureChildTask{kind, func(tc workflow.TaskContext) (jobdb.TaskData, error) {
			jobs := map[string]any{"items": []map[string]string{
				{"job_id": "private-child", "tenant_id": "tenant", "parent_invocation_hash": "fixture"},
				{"job_id": "fallback-child", "tenant_id": "tenant", "parent_invocation_hash": "fixture"},
				{"job_id": "unrelated", "tenant_id": "tenant", "parent_invocation_hash": "fixture"},
			}}
			var output any = jobs
			switch kind {
			case "recipes.run_and_wait:start":
				for _, child := range []struct{ id, cell, title string }{{"private-child", "private", title}, {"fallback-child", "parent", publicTitle}} {
					metadata, err := json.Marshal(map[string]string{"title": child.title})
					if err != nil {
						return nil, err
					}
					_, err = tc.SubmitJob(tc.Context(), jobdb.SubmitJob{TenantId: "tenant", JobID: child.id, JobType: "child", Cell: child.cell, Metadata: metadata, Data: jobdb.NewTaskDataOrPanic(nil)})
					if err != nil {
						return nil, err
					}
				}
			case "recipes.run_and_wait:await":
				_, err := tc.AwaitDependencies(jobdb.Dependency{Target: jobdb.DependencyTarget{JobID: "private-child"}, Condition: jobdb.JobPrereqComplete})
				if err != nil {
					return nil, err
				}
			case "recipe.get_result:get":
				output = map[string]any{"result": map[string]string{"job": "private-child"}, "outputs": map[string]any{"status": childResult{Type: "approved", Message: recorded}}}
			case "recipe.await_result_soft:inspect":
				output = map[string]any{"result": map[string]string{"job": "private-child"}}
			}
			payload := map[string]any{"output": output}
			if kind == "recipes.run_and_wait:start" {
				payload["jobs"] = jobs
			}
			envelope, err := task.NewOutputEnvelope(task.OutputKindActivityInvocationOutput, payload)
			if err != nil {
				return nil, err
			}
			return jobdb.NewTaskDataOrPanic(envelope), nil
		}})
	}
	childWorker := workflow.ExecutionWorker{JobType: "child", Execute: func(workflow.ExecutionContext, jobdb.JobData) (jobdb.JobData, error) {
		return jobdb.NewTaskDataOrPanic(nil), nil
	}}
	_, err = rt.SubmitJob(ctx, jobdb.SubmitJobRequest{Job: jobdb.SubmitJob{TenantId: "tenant", JobID: "unrelated", JobType: "child", Cell: "parent", Metadata: json.RawMessage(`{"title":"Unrelated job"}`), Data: jobdb.NewTaskDataOrPanic(nil)}})
	require.NoError(t, err)
	run := func(key jobdb.JobKey, jobWorker workflow.JobWorker, taskWorkers []workflow.TaskWorker) {
		runner, err := workflow.GetJobForRun(ctx, rt, workflow.GetJobForRunRequest{JobKey: key, JobWorker: jobWorker, TaskWorkers: taskWorkers, WorkerID: "fixture", LeaseDuration: time.Minute})
		require.NoError(t, err)
		_, err = runner.Run(nil)
		require.NoError(t, err)
	}
	run(parent.JobKey, worker, tasks)
	engine, err := workflow.NewEngineBuilder().WithRuntime(rt).BuildEngine()
	require.NoError(t, err)
	counts := &threadReadCounts{Engine: engine, JobRunReader: rt}
	history, err := input.NewHistoryService(input.HistoryConfig{Reader: conversationHistoryReader{HistoryReader: &c2workflow.SWFWorkflowControl{Engine: engine}, runtime: counts}})
	require.NoError(t, err)
	lookup := &countedChapterLookup{chapterReader: rt, chapterLookup: rt}
	server := &Server{engine: counts, history: history, chapters: lookup}
	type response struct {
		Cursor    string         `json:"thread_cursor"`
		Child     *childActivity `json:"child_activity"`
		ChildOnly bool           `json:"child_activity_only"`
	}
	poll := func(t *testing.T, token string, code, scans int) (response, string) {
		counts.scans, counts.lists, counts.details, counts.childLists = 0, 0, 0, 0
		lookup.ordinals = nil
		path := "/conversation?thread=true&since_snapshot=" + url.QueryEscape(token)
		w := httptest.NewRecorder()
		server.handleThreadConversation(w, withHistoryVars(httptest.NewRequest("GET", path, nil).WithContext(ctx), "tenant", "parent"))
		require.Equal(t, code, w.Code, w.Body.String())
		require.Equal(t, 2, counts.lists)
		require.Equal(t, 1, counts.childLists)
		require.Equal(t, 1, counts.details)
		require.Equal(t, scans, counts.scans)
		if token != "" {
			require.Len(t, lookup.ordinals, 1)
		}
		var result response
		if code == http.StatusOK {
			require.NoError(t, json.Unmarshal(w.Body.Bytes(), &result))
			require.NotEmpty(t, result.Cursor)
			require.NotNil(t, result.Child)
		} else {
			require.Empty(t, w.Body.String())
		}
		return result, w.Body.String()
	}
	first, body := poll(t, "", http.StatusOK, 1)
	require.NotContains(t, body, "unrelated")
	require.Len(t, first.Child.Messages, 3)
	require.Equal(t, childMessage{ID: first.Child.Messages[2].ID, Ordinal: first.Child.Messages[2].Ordinal, Kind: "wait", JobID: "private-child", Title: title, State: "PENDING"}, first.Child.Messages[2])
	require.NotContains(t, body, `"target":{"jobId":"private-child"}`)
	poll(t, first.Cursor, http.StatusNoContent, 0)
	for _, id := range []string{"private-child", "fallback-child"} {
		run(jobdb.JobKey{TenantId: "tenant", JobId: id}, childWorker, nil)
	}
	var gap response
	t.Run("archive keeps authorized activity visible before worker binding", func(t *testing.T) {
		_, err := rt.DeleteJobs(ctx, jobdb.DeleteJobsRequest{TenantID: "tenant", JobIDs: []string{"private-child"}})
		require.NoError(t, err)
		archived, err := rt.ListJobs(ctx, jobdb.ListJobsRequest{TenantIds: []string{"tenant"}, Stores: []jobdb.JobStore{jobdb.JobStoreArchived}, ParentJobIDs: []string{"parent"}})
		require.NoError(t, err)
		require.Len(t, archived.Jobs, 1, "Cortex archive hides the private child from ordinary lists")
		require.Equal(t, "fallback-child", archived.Jobs[0].JobKey.JobId)
		job, err := rt.GetJob(ctx, parent.JobKey)
		require.NoError(t, err)
		require.Nil(t, job.BlockingWait)
		cursor := server.threadCursors.find(parent.JobKey, first.Cursor)
		_, err = rt.GetChapter(ctx, jobdb.ChapterRef{JobKey: parent.JobKey, Ordinal: cursor.nextOrdinal})
		require.ErrorIs(t, err, jobdb.ErrChapterNotFound)
		gap, _ = poll(t, first.Cursor, http.StatusOK, 1)
		require.Equal(t, first.Child.Messages, gap.Child.Messages, "no result and no wait state change before binding")
		poll(t, gap.Cursor, http.StatusNoContent, 0)
	})
	require.NotEmpty(t, gap.Cursor)
	run(parent.JobKey, worker, tasks)
	updated, _ := poll(t, gap.Cursor, http.StatusOK, 1)
	require.Len(t, updated.Child.Messages, 5, "%+v", updated.Child.Messages)
	wait, result, fallback := updated.Child.Messages[2], updated.Child.Messages[3], updated.Child.Messages[4]
	require.Equal(t, first.Child.Messages[2].ID, wait.ID)
	require.Equal(t, "SATISFIED", wait.State)
	require.Nil(t, wait.Result)
	require.Equal(t, &childResult{Type: "approved", Message: recorded}, result.Result)
	require.False(t, result.Completion)
	require.Equal(t, first.Child.Messages[2].Ordinal, wait.Ordinal)
	require.Equal(t, &childResult{Type: "success"}, fallback.Result)
	require.True(t, fallback.Completion)
	poll(t, updated.Cursor, http.StatusNoContent, 0)
	t.Run("access revocation removes archived child activity without a new chapter", func(t *testing.T) {
		counts.childContext = func(requestContext context.Context) context.Context {
			authority, _ := jobdb.CellAuthorityFromContext(requestContext)
			authority.Cells = map[string]bool{parentCell.ID: true}
			return jobdb.WithCellAuthority(requestContext, authority)
		}
		cursor := server.threadCursors.find(parent.JobKey, updated.Cursor)
		_, err = rt.GetChapter(ctx, jobdb.ChapterRef{JobKey: parent.JobKey, Ordinal: cursor.nextOrdinal})
		require.ErrorIs(t, err, jobdb.ErrChapterNotFound)
		revoked, body := poll(t, updated.Cursor, http.StatusOK, 0)
		require.True(t, revoked.ChildOnly)
		require.NotEqual(t, updated.Cursor, revoked.Cursor)
		require.Len(t, revoked.Child.Messages, 1)
		require.Equal(t, publicTitle, revoked.Child.Messages[0].Title)
		for _, forbidden := range []string{"private-child", title, "Approved as recorded.", `"completion":true`, `"type":"success"`} {
			require.NotContains(t, body, forbidden)
		}
		poll(t, revoked.Cursor, http.StatusNoContent, 0)
	})
	t.Run("browser frames retain the authorized parent on batch failure and reject project denial", func(t *testing.T) {
		counts.childContext = nil
		request := func(context context.Context, token string, code, children, scans, probes, details int) *httptest.ResponseRecorder {
			counts.scans, counts.lists, counts.details, counts.childLists = 0, 0, 0, 0
			lookup.ordinals = nil
			path := "/conversation?thread=true&thread_format=ndjson&since_snapshot=" + url.QueryEscape(token)
			writer := httptest.NewRecorder()
			server.handleThreadConversation(writer, withHistoryVars(httptest.NewRequest("GET", path, nil).WithContext(context), "tenant", "parent"))
			require.Equal(t, code, writer.Code, writer.Body.String())
			require.Equal(t, 1+children, counts.lists)
			require.Equal(t, children, counts.childLists)
			require.Equal(t, details, counts.details)
			require.Equal(t, scans, counts.scans)
			require.Len(t, lookup.ordinals, probes)
			return writer
		}
		initial := request(ctx, "", http.StatusOK, 1, 1, 0, 1)
		require.Equal(t, threadStreamType, initial.Header().Get("Content-Type"))
		require.True(t, initial.Flushed)
		decoder := json.NewDecoder(initial.Body)
		var base struct {
			Phase string          `json:"phase"`
			Page  json.RawMessage `json:"page"`
		}
		require.NoError(t, decoder.Decode(&base))
		require.Equal(t, "parent", base.Phase)
		for _, forbidden := range []string{"private-child", "fallback-child", title, publicTitle, "Approved as recorded", "child_activity", "thread_cursor"} {
			require.NotContains(t, string(base.Page), forbidden)
		}
		var enriched threadChildUpdate
		require.NoError(t, decoder.Decode(&enriched))
		require.Equal(t, "complete", enriched.Phase)
		require.Len(t, enriched.ChildActivity.Messages, 5)
		require.Equal(t, recorded, enriched.ChildActivity.Messages[3].Result.Message)
		require.ErrorIs(t, decoder.Decode(new(any)), io.EOF)
		request(ctx, enriched.ThreadCursor, http.StatusNoContent, 1, 0, 1, 1)

		authority, _ := jobdb.CellAuthorityFromContext(ctx)
		authority.TenantID = "other-project"
		denied := jobdb.WithCellAuthority(ctx, authority)
		counts.childContext = func(context.Context) context.Context { return denied }
		failed := request(ctx, enriched.ThreadCursor, http.StatusOK, 1, 0, 1, 1)
		var incomplete threadChildUpdate
		require.NoError(t, json.Unmarshal(failed.Body.Bytes(), &incomplete))
		require.Equal(t, "complete", incomplete.Phase)
		require.Equal(t, &childActivity{Messages: []childMessage{}, Incomplete: true}, incomplete.ChildActivity)
		require.NotEqual(t, enriched.ThreadCursor, incomplete.ThreadCursor)
		request(ctx, incomplete.ThreadCursor, http.StatusOK, 1, 0, 1, 1) // Failed again; never a stale 204.
		for _, token := range []string{"", enriched.ThreadCursor} {
			forbidden := request(denied, token, http.StatusForbidden, 0, 0, 0, 0)
			require.NotEqual(t, threadStreamType, forbidden.Header().Get("Content-Type"))
			require.NotContains(t, forbidden.Body.String(), "snapshot")
		}
	})
}

func TestConversationIndependentDependencySQLite(t *testing.T) {
	ctx := testjobdb.Context(context.Background())
	rt, err := sqliteruntime.NewFromConfig(ctx, sqliteruntime.Config{DBPath: filepath.Join(t.TempDir(), "dependency.db"), Projects: testjobdb.Projects("tenant")})
	require.NoError(t, err)
	t.Cleanup(func() { _ = rt.Close(ctx) })
	_, err = rt.CreateCell(ctx, jobdb.CreateCellRequest{TenantID: "tenant", Name: "cell", Repo: "example.test/cell"})
	require.NoError(t, err)
	submit := func(id, kind string) jobdb.JobKey {
		handle, err := rt.SubmitJob(ctx, jobdb.SubmitJobRequest{Job: jobdb.SubmitJob{TenantId: "tenant", JobID: id, JobType: kind, Cell: "cell", Data: jobdb.NewTaskDataOrPanic(nil)}})
		require.NoError(t, err)
		return handle.JobKey
	}
	provider := submit("prerequisite", "other")
	consumer := submit("waiting", "recipe")
	const taskType = "independent-dependency"
	worker := workflow.ExecutionWorker{JobType: "recipe", Execute: func(exec workflow.ExecutionContext, _ jobdb.JobData) (jobdb.JobData, error) {
		return exec.DoTask(workflow.TaskCall{Site: taskType, TaskType: taskType, ContractVersion: 1, Command: json.RawMessage(`{}`)}, func(context.Context) (jobdb.TaskData, error) {
			return workerops.NewInvocationTaskData(workerops.ActivityInvocationRequest{})
		})
	}}
	tasks := []workflow.TaskWorker{fixtureChildTask{taskType, func(tc workflow.TaskContext) (jobdb.TaskData, error) {
		_, err := tc.AwaitDependencies(jobdb.Dependency{Target: jobdb.DependencyTarget{JobID: provider.JobId}, Condition: jobdb.JobPrereqComplete})
		return jobdb.NewTaskDataOrPanic(nil), err
	}}}
	runner, err := workflow.GetJobForRun(ctx, rt, workflow.GetJobForRunRequest{JobKey: consumer, JobWorker: worker, TaskWorkers: tasks, WorkerID: "fixture", LeaseDuration: time.Minute})
	require.NoError(t, err)
	_, err = runner.Run(nil)
	require.NoError(t, err)
	status, err := rt.GetJob(ctx, consumer)
	require.NoError(t, err)
	require.NotNil(t, status.BlockingWait)
	require.True(t, strings.HasPrefix(status.BlockingWait.WaitID, "task-join-"), "real standalone dependency uses the same prefix")
	engine, err := workflow.NewEngineBuilder().WithRuntime(rt).BuildEngine()
	require.NoError(t, err)
	counts := &threadReadCounts{Engine: engine, JobRunReader: rt}
	history, err := input.NewHistoryService(input.HistoryConfig{Reader: conversationHistoryReader{HistoryReader: &c2workflow.SWFWorkflowControl{Engine: engine}, runtime: counts}})
	require.NoError(t, err)
	server := &Server{engine: counts, history: history, chapters: &countedChapterLookup{chapterReader: rt, chapterLookup: rt}}
	poll := func(cursor string, code, scans int) *httptest.ResponseRecorder {
		counts.childLists, counts.lists, counts.scans = 0, 0, 0
		request := httptest.NewRequest("GET", "/conversation?thread=true&thread_format=ndjson&since_snapshot="+url.QueryEscape(cursor), nil).WithContext(ctx)
		response := httptest.NewRecorder()
		server.handleThreadConversation(response, withHistoryVars(request, consumer.TenantId, consumer.JobId))
		require.Equal(t, code, response.Code, response.Body.String())
		require.Zero(t, counts.childLists)
		require.Equal(t, 1, counts.lists)
		require.Equal(t, scans, counts.scans)
		return response
	}
	var page struct {
		Cursor   string         `json:"thread_cursor"`
		Child    *childActivity `json:"child_activity"`
		Activity struct {
			Value struct {
				Wait *jobdb.DependencyWaitInfo `json:"blocking_wait"`
			} `json:"value"`
		} `json:"activity"`
	}
	first := poll("", http.StatusOK, 1)
	require.NoError(t, json.Unmarshal(first.Body.Bytes(), &page))
	require.Nil(t, page.Child)
	require.Equal(t, status.BlockingWait, page.Activity.Value.Wait)
	require.NotEmpty(t, page.Cursor)
	poll(page.Cursor, http.StatusNoContent, 0)
}
func TestConversationChildActivityOnePage(t *testing.T) {
	parent := jobdb.JobKey{TenantId: "tenant", JobId: "parent"}
	verified := jobdb.JobSummary{JobKey: jobdb.JobKey{TenantId: "tenant", JobId: "verified"}, ParentJobID: parent.JobId, Metadata: json.RawMessage(`{"title":"Verified child"}`)}
	wrongParent := verified
	wrongParent.JobKey.JobId, wrongParent.ParentJobID = "wrong-parent", "different-parent"
	wrongTenant := verified
	wrongTenant.JobKey = jobdb.JobKey{TenantId: "other", JobId: "wrong-tenant"}
	jobs := make([]jobdb.JobSummary, jobdb.MaxListJobsPageSize)
	copy(jobs, []jobdb.JobSummary{verified, wrongParent, wrongTenant})
	for _, token := range []string{"", "another-page"} {
		calls := 0
		thread := &threadObservation{key: parent, reader: childPageFixture{list: func(req jobdb.ListJobsRequest) (jobdb.ListJobsResponse, error) {
			calls++
			require.Equal(t, jobdb.ListJobsRequest{TenantIds: []string{"tenant"}, ParentJobIDs: []string{"parent"}, Stores: []jobdb.JobStore{jobdb.JobStoreActive, jobdb.JobStoreArchived}, IncludeHidden: true, PageSize: 200}, req)
			return jobdb.ListJobsResponse{Jobs: jobs, NextPageToken: token}, nil
		}}}
		messages := []childMessage{{JobID: "verified"}, {JobID: "wrong-parent"}, {JobID: "wrong-tenant"}, {JobID: "not-on-page", Result: &childResult{Message: "Unverified message"}}}
		activity := thread.childActivity(context.Background(), messages)
		require.Equal(t, 1, calls)
		require.True(t, activity.Incomplete)
		require.Equal(t, []childMessage{{JobID: "verified", Title: "Verified child"}}, activity.Messages)
	}
}

type childPageFixture struct {
	jobdb.JobRunReader
	list func(jobdb.ListJobsRequest) (jobdb.ListJobsResponse, error)
}

func (fixture childPageFixture) ListJobs(_ context.Context, req jobdb.ListJobsRequest) (jobdb.ListJobsResponse, error) {
	return fixture.list(req)
}

type fixtureChildTask struct {
	name string
	run  func(workflow.TaskContext) (jobdb.TaskData, error)
}

func (f fixtureChildTask) Name() string { return f.name }
func (f fixtureChildTask) Run(ctx workflow.TaskContext, _ jobdb.TaskData) (jobdb.TaskData, error) {
	return f.run(ctx)
}

type countingHistoryReader struct {
	input.HistoryReader
	runReads, artifactReads int
}

func (r *countingHistoryReader) GetArtifactLazy(ctx context.Context, tenant string, key jobdb.ArtifactKey) jobdb.Artifact {
	r.artifactReads++
	return r.HistoryReader.GetArtifactLazy(ctx, tenant, key)
}

func (r *countingHistoryReader) GetJobRun(ctx context.Context, req jobdb.GetJobRunRequest) (jobdb.GetJobRunResponse, error) {
	r.runReads++
	return r.HistoryReader.GetJobRun(ctx, req)
}

func withHistoryVars(r *http.Request, tenant, job string) *http.Request {
	return mux.SetURLVars(r, map[string]string{"projectId": tenant, "jobId": job})
}

type countedChapterLookup struct {
	chapterReader
	chapterLookup
	ordinals []int64
}

func (r *countedChapterLookup) GetChapter(ctx context.Context, ref jobdb.ChapterRef) (jobdb.Chapter, error) {
	r.ordinals = append(r.ordinals, ref.Ordinal)
	return r.chapterLookup.GetChapter(ctx, ref)
}

type threadReadCounts struct {
	workflow.Engine
	jobdb.JobRunReader
	scans, lists, details int
	childLists            int
	childContext          func(context.Context) context.Context
}

func (r *threadReadCounts) GetJobRun(ctx context.Context, req jobdb.GetJobRunRequest) (jobdb.GetJobRunResponse, error) {
	return jobdb.GetJobRun(ctx, r, req)
}
func (r *threadReadCounts) ListJobs(ctx context.Context, req jobdb.ListJobsRequest) (jobdb.ListJobsResponse, error) {
	r.lists++
	if len(req.ParentJobIDs) > 0 {
		r.childLists++
		if r.childContext != nil {
			ctx = r.childContext(ctx)
		}
	}
	return r.JobRunReader.ListJobs(ctx, req)
}
func (r *threadReadCounts) GetJob(ctx context.Context, key jobdb.JobKey) (jobdb.JobInfo, error) {
	r.details++
	return r.JobRunReader.GetJob(ctx, key)
}
func (r *threadReadCounts) ListChapters(ctx context.Context, req jobdb.ListChaptersRequest) ([]jobdb.Chapter, error) {
	r.scans++
	if req.StartOrdinal != 0 || req.EndOrdinal != nil {
		panic("expected one unbounded chapter scan")
	}
	return r.JobRunReader.ListChapters(ctx, req)
}

// Exercise the continuation path with a two-message SQLite fixture.
type singleEntryThreadHistory struct {
	input.HistoryService
	input.HistorySnapshotService
	reads int
}

func (h *singleEntryThreadHistory) ListJobInputStory(ctx context.Context, req input.ListJobInputStoryRequest) (*input.JobInputStoryPage, error) {
	h.reads++
	req.PageSize = 1
	return h.HistoryService.ListJobInputStory(ctx, req)
}
