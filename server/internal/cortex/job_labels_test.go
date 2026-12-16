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
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/colony-2/c2j/pkg/joblabel"
	"github.com/colony-2/colony2/server/internal/testjobdb"
	"github.com/colony-2/jobdb/pkg/jobdb"
	"github.com/colony-2/jobdb/pkg/jobdb/celltest"
	"github.com/colony-2/jobdb/pkg/jobdb/runtime/remote"
	"github.com/colony-2/jobdb/pkg/jobdb/runtime/sqlite"
	"github.com/stretchr/testify/require"
)

type labelFixtureMode string

func labelFixtureAuthorizer(request *http.Request, key jobdb.JobKey) bool {
	return request.Header.Get("Authorization") == "Bearer fixture-only" && key == (jobdb.JobKey{TenantId: "tenant", JobId: "allowed"})
}

func labelHTTPFixture(t *testing.T, authorize func(*http.Request, jobdb.JobKey) bool) (*sqlite.Runtime, *Server, *atomic.Value, func() []string) {
	t.Helper()
	ctx := testjobdb.Context(context.Background())
	store, err := sqlite.NewFromConfig(ctx, sqlite.Config{Projects: celltest.UnrestrictedProjects{}, DBPath: filepath.Join(t.TempDir(), "jobdb.db")})
	require.NoError(t, err)
	t.Cleanup(func() { require.NoError(t, store.Close(ctx)) })
	mode := new(atomic.Value)
	mode.Store(labelFixtureMode(""))
	var lock sync.Mutex
	var calls []string
	handler := testjobdb.Handler(remote.NewServer(store))
	backend := httptest.NewServer(http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		lock.Lock()
		calls = append(calls, request.Method+" "+request.URL.Path)
		lock.Unlock()
		if request.Method == http.MethodPatch && strings.HasSuffix(request.URL.Path, "/extended-metadata") {
			switch mode.Load().(labelFixtureMode) {
			case "backend-denied":
				response.WriteHeader(http.StatusForbidden)
				return
			case "unsupported":
				response.WriteHeader(http.StatusNotImplemented)
				return
			case "commit-without-receipt":
				record := httptest.NewRecorder()
				handler.ServeHTTP(record, request)
				response.WriteHeader(http.StatusBadGateway)
				return
			}
		}
		if mode.Load().(labelFixtureMode) == "unverified" && request.Method == http.MethodGet && strings.HasSuffix(request.URL.Path, "/jobs/allowed") {
			record := httptest.NewRecorder()
			handler.ServeHTTP(record, request)
			for name, values := range record.Header() {
				response.Header()[name] = values
			}
			response.WriteHeader(record.Code)
			var info map[string]json.RawMessage
			if err := json.Unmarshal(record.Body.Bytes(), &info); err != nil {
				_, _ = io.Copy(response, record.Body)
				return
			}
			delete(info, "extendedMetadataComplete")
			info["extendedMetadata"] = json.RawMessage(`{"unrelated":{"present":true,"version":"1","value":true}}`)
			_ = json.NewEncoder(response).Encode(info)
			return
		}
		handler.ServeHTTP(response, request)
	}))
	t.Cleanup(backend.Close)
	server, err := NewRemoteServer(Config{JobDBURL: backend.URL, DefaultTenantID: "tenant", AuthorizeJobLabelEdit: authorize})
	require.NoError(t, err)
	return store, server, mode, func() []string {
		lock.Lock()
		defer lock.Unlock()
		result := calls
		calls = nil
		return result
	}
}

func submitLabelFixtureJob(t *testing.T, store *sqlite.Runtime, key jobdb.JobKey, pending bool) {
	t.Helper()
	ctx := testjobdb.Context(context.Background())
	_, err := celltest.Submit(store, ctx, jobdb.SubmitJobRequest{Job: jobdb.SubmitJob{
		TenantId: key.TenantId, JobID: key.JobId, JobType: "recipe", Cell: "platform", CellRepo: "github.com/acme/platform",
		Data: jobdb.NewTaskDataOrPanic(1), Metadata: json.RawMessage(`{"title":"Fixture thread"}`),
	}})
	require.NoError(t, err)
	if pending {
		lease, err := store.GetJobLease(ctx, jobdb.GetJobLeaseRequest{JobKey: key, WorkerID: "fixture-worker", Routes: []jobdb.Route{{JobType: "recipe"}}})
		require.NoError(t, err)
		require.NotNil(t, lease)
		created := time.Now().UTC()
		form, err := json.Marshal(map[string]any{"input": map[string]any{
			"request_id": "review-" + key.JobId, "requested_at": created.Format(time.RFC3339Nano),
		}})
		require.NoError(t, err)
		wait, err := json.Marshal(jobdb.ExecutionRecord{Version: jobdb.ExecutionPatternVersion,
			Kind: "wait", ID: "input/attempt:1", At: created, Descriptor: json.RawMessage(`"input:collect_user_input"`), Input: &jobdb.ExecutionSnapshot{Data: form}})
		require.NoError(t, err)
		require.NoError(t, store.PutChapter(ctx, jobdb.PutChapterRequest{
			LeaseID: lease.LeaseID(), Ref: jobdb.ChapterRef{JobKey: key, Ordinal: 1},
			Chapter: jobdb.Chapter{Ordinal: 1, TaskType: "__execution__", CreatedAt: created, Body: jobdb.ExecutionChapter{Record: wait}},
		}))
		require.NoError(t, lease.Reschedule(ctx, jobdb.RescheduleExecutionRequest{
			NextRoute: jobdb.Route{JobType: "recipe", TaskType: "input:collect_user_input"},
			TaskWait:  &jobdb.TaskWait{InputOrdinal: 1, OutputOrdinal: 2, ResumeJobType: "recipe", InputHash: "sample"},
		}))
	}
}

func labelFixtureRequest(server *Server, method, path, body string, authorized bool) *httptest.ResponseRecorder {
	request := httptest.NewRequest(method, path, strings.NewReader(body))
	request.Header.Set("Cookie", "colony2:user:email=fixture%40example.com")
	request.Header.Set("Content-Type", "application/json")
	if authorized {
		request.Header.Set("Authorization", "Bearer fixture-only")
	}
	response := httptest.NewRecorder()
	server.ServeHTTP(response, request)
	return response
}

func TestJobLabelsOverSupportedHTTP(t *testing.T) {
	store, server, mode, calls := labelHTTPFixture(t, labelFixtureAuthorizer)
	key := jobdb.JobKey{TenantId: "tenant", JobId: "allowed"}
	other := jobdb.JobKey{TenantId: "other", JobId: "allowed"}
	for _, target := range []jobdb.JobKey{key, other, {TenantId: "tenant", JobId: "denied"}} {
		submitLabelFixtureJob(t, store, target, false)
	}
	const detail = "/api/projects/tenant/jobs/allowed"
	const set = `{"action":"set","key":"team","value":"Cortex","color":"blue","expected_version":"0"}`
	const remove = `{"action":"remove","key":"team","expected_version":"1"}`
	request := func(method, path, body string, authorized bool, code int) string {
		t.Helper()
		response := labelFixtureRequest(server, method, path, body, authorized)
		require.Equal(t, code, response.Code, response.Body.String())
		return response.Body.String()
	}
	request("POST", detail+"/labels", set, false, 403)
	request("POST", "/api/projects/other/jobs/allowed/labels", set, true, 403)
	request("POST", "/api/projects/tenant/jobs/denied/labels", set, true, 403)
	server.cfg.ReadOnlyJobLabels = true
	request("GET", detail+"/labels?key=team", "", true, 403)
	request("POST", detail+"/labels", set, true, 403)
	require.Empty(t, calls(), "authorization must run before JobDB calls")
	require.NotContains(t, request("GET", detail, "", true, 200), "can_edit_labels")
	server.cfg.ReadOnlyJobLabels = false
	require.NotContains(t, request("GET", detail, "", false, 200), "can_edit_labels")
	require.Contains(t, request("GET", detail, "", true, 200), `"can_edit_labels":true`)
	mode.Store(labelFixtureMode("unverified"))
	require.Contains(t, request("GET", detail, "", true, 200), `"labels_projection":"unknown"`)
	require.JSONEq(t, `{"status":"unknown"}`, request("GET", detail+"/labels?key=team", "", true, 200))
	mode.Store(labelFixtureMode(""))
	neverWritten := request("GET", detail, "", true, 200)
	require.Contains(t, neverWritten, `"labels":[]`)
	require.Contains(t, neverWritten, `"labels_projection":"projected"`)
	require.JSONEq(t, `{"status":"absent","version":"0"}`, request("GET", detail+"/labels?key=team", "", true, 200))
	require.Contains(t, request("POST", detail+"/labels", set, true, 200), `"version":"1"`)
	require.Contains(t, request("GET", detail, "", true, 200), `"value":"Cortex"`)
	request("POST", detail+"/labels", set, true, 409)
	require.Contains(t, request("GET", detail, "", true, 200), `"version":"1"`)
	require.JSONEq(t, `{"status":"tombstone","version":"2"}`, request("POST", detail+"/labels", remove, true, 200))
	confirmedEmpty := request("GET", detail, "", true, 200)
	require.Contains(t, confirmedEmpty, `"labels":[]`)
	require.Contains(t, confirmedEmpty, `"labels_projection":"projected"`)
	require.JSONEq(t, `{"status":"tombstone","version":"2"}`, request("GET", detail+"/labels?key=team", "", true, 200))
	mode.Store(labelFixtureMode("unsupported"))
	recreate := strings.Replace(set, `"0"`, `"2"`, 1)
	calls()
	require.Contains(t, request("POST", detail+"/labels", recreate, true, 501), "job_label_unsupported")
	require.Len(t, metadataEdits(calls()), 1, "unsupported runtime must not fall back")
	mode.Store(labelFixtureMode("backend-denied"))
	request("POST", detail+"/labels", recreate, true, 403)
	require.Len(t, metadataEdits(calls()), 1, "backend denial must not fall back")
	require.Contains(t, request("GET", detail, "", true, 200), `"labels":[]`)
	mode.Store(labelFixtureMode("commit-without-receipt"))
	calls()
	require.Contains(t, request("POST", detail+"/labels", recreate, true, 502), "job_label_write_uncertain")
	require.Contains(t, request("GET", detail, "", true, 200), `"version":"3"`)
	require.Len(t, metadataEdits(calls()), 1, "uncertainty must not retry the write")
	view, err := joblabel.ListJobLabels(testjobdb.Context(context.Background()), store, other)
	require.NoError(t, err)
	require.Empty(t, view.Labels, "denied cross-tenant edit must not persist")
}

func metadataEdits(calls []string) []string {
	var edits []string
	for _, call := range calls {
		if strings.HasPrefix(call, "PATCH ") {
			edits = append(edits, call)
		}
	}
	return edits
}

func TestJobLabelsDefaultForUnsignedViewer(t *testing.T) {
	store, server, _, calls := labelHTTPFixture(t, nil)
	ctx := testjobdb.Context(context.Background())
	key := jobdb.JobKey{TenantId: "tenant", JobId: "allowed"}
	submitLabelFixtureJob(t, store, key, false)
	const detail = "/api/projects/tenant/jobs/allowed"
	const thread = detail + "/conversation?thread=true"
	const set = `{"action":"set","key":"team","value":"Cortex","color":"blue","expected_version":"0"}`
	const remove = `{"action":"remove","key":"team","expected_version":"1"}`
	request := func(method, path, body string, code int) string {
		t.Helper()
		req := httptest.NewRequest(method, path, strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		response := httptest.NewRecorder()
		server.ServeHTTP(response, req)
		require.Equal(t, code, response.Code, response.Body.String())
		return response.Body.String()
	}
	require.Contains(t, request("GET", detail, "", 200), `"can_edit_labels":true`)
	var initial struct {
		ThreadCursor string `json:"thread_cursor"`
	}
	body := request("GET", thread, "", 200)
	require.Contains(t, body, `"can_edit_labels":true`)
	require.NoError(t, json.Unmarshal([]byte(body), &initial))
	require.NotEmpty(t, initial.ThreadCursor)
	poll := thread + "&since_snapshot=" + url.QueryEscape(initial.ThreadCursor)
	request("GET", poll, "", 204)
	server.cfg.ReadOnlyJobLabels = true
	require.NotContains(t, request("GET", poll, "", 200), "can_edit_labels")
	server.cfg.ReadOnlyJobLabels = false
	require.JSONEq(t, `{"status":"absent","version":"0"}`, request("GET", detail+"/labels?key=team", "", 200))
	request("POST", detail+"/labels", set, 200)
	require.Contains(t, request("GET", thread, "", 200), `"value":"Cortex"`)
	require.JSONEq(t, `{"status":"tombstone","version":"2"}`, request("POST", detail+"/labels", remove, 200))
	require.JSONEq(t, `{"status":"tombstone","version":"2"}`, request("GET", detail+"/labels?key=team", "", 200))
	lease, err := store.GetJobLease(ctx, jobdb.GetJobLeaseRequest{JobKey: key, WorkerID: "fixture-worker", Routes: []jobdb.Route{{JobType: "recipe"}}})
	require.NoError(t, err)
	require.NotNil(t, lease)
	require.NoError(t, lease.Complete(ctx, jobdb.CompleteExecutionRequest{Status: "success", Chapter: &jobdb.Chapter{
		Ordinal: 1, TaskType: "recipe", CreatedAt: time.Now().UTC(), Body: jobdb.JobAttemptOutcomeChapter{
			Outcome: jobdb.ApplicationOutputOutcome{Output: jobdb.ApplicationOutputBytes{Data: []byte(`{}`)}},
		},
	}}))
	archived := request("GET", detail, "", 200)
	require.Contains(t, archived, `"store":"ARCHIVED"`)
	require.Contains(t, archived, `"can_edit_labels":true`)
	recreate := strings.Replace(set, `"0"`, `"2"`, 1)
	request("POST", detail+"/labels", recreate, 200)
	_, err = store.DeleteJobs(ctx, jobdb.DeleteJobsRequest{TenantID: key.TenantId, JobIDs: []string{key.JobId}})
	require.NoError(t, err)
	calls()
	require.NotContains(t, request("GET", detail, "", 200), "can_edit_labels")
	require.NotContains(t, request("GET", thread, "", 200), "can_edit_labels")
	request("GET", detail+"/labels?key=team", "", 404)
	request("POST", detail+"/labels", strings.Replace(remove, `"1"`, `"3"`, 1), 404)
	request("POST", "/api/projects/other/jobs/allowed/labels", set, 404)
	request("POST", "/api/projects/tenant/jobs/missing/labels", set, 404)
	require.Empty(t, metadataEdits(calls()))
}

func TestJobLabelListHTTPCallCounts(t *testing.T) {
	for _, count := range []int{1, 12} {
		t.Run(fmt.Sprint(count), func(t *testing.T) {
			store, server, _, calls := labelHTTPFixture(t, nil)
			ctx := testjobdb.Context(context.Background())
			for index := range count {
				key := jobdb.JobKey{TenantId: "tenant", JobId: fmt.Sprintf("job-%02d", index)}
				submitLabelFixtureJob(t, store, key, true)
				if index > 1 {
					continue
				}
				_, err := joblabel.SetJobLabel(ctx, store, key, "team", "Cortex", joblabel.Blue, 0)
				require.NoError(t, err)
				if index == 1 {
					_, err = joblabel.RemoveJobLabel(ctx, store, key, "team", 1)
					require.NoError(t, err)
				}
			}
			const base = "/api/projects/tenant"
			const compact = "POST /v1/tenants/tenant/jobs/query"
			threads := labelFixtureRequest(server, "GET", base+"/jobs", "", false)
			require.Equal(t, 200, threads.Code, threads.Body.String())
			require.Contains(t, threads.Body.String(), `"value":"Cortex"`)
			require.Equal(t, []string{compact}, calls())
			reviews := labelFixtureRequest(server, "GET", base+"/user-inputs/pending", "", false)
			require.Equal(t, 200, reviews.Code, reviews.Body.String())
			require.Contains(t, reviews.Body.String(), `"value":"Cortex"`)
			require.Equal(t, count, strings.Count(reviews.Body.String(), `"request_id":"review-job-`))
			cold := calls()
			var listCalls, timingCalls int
			for _, call := range cold {
				require.NotContains(t, call, "extended-metadata")
				if call == compact {
					listCalls++
				} else if strings.HasPrefix(call, "GET /v1/tenants/tenant/jobs/") {
					timingCalls++
				}
			}
			t.Logf("cold Reviews JobDB calls: %d list, %d exact job and wait chapter, %d other", listCalls, timingCalls, len(cold)-listCalls-timingCalls)
			warm := labelFixtureRequest(server, "GET", base+"/user-inputs/pending", "", false)
			require.Equal(t, 200, warm.Code, warm.Body.String())
			require.Equal(t, []string{compact}, calls())
			_, err := joblabel.SetJobLabel(ctx, store, jobdb.JobKey{TenantId: "tenant", JobId: "job-00"}, "team", "updated", joblabel.Green, 1)
			require.NoError(t, err)
			updated := labelFixtureRequest(server, "GET", base+"/user-inputs/pending", "", false)
			require.Contains(t, updated.Body.String(), `"value":"updated"`)
			require.Contains(t, updated.Body.String(), `"request_id":"review-job-00"`)
			require.Equal(t, []string{compact}, calls(), "label-only updates must reuse timing and do no per-row work")
			if count > 1 {
				for _, body := range []string{threads.Body.String(), reviews.Body.String()} {
					require.Contains(t, body, `"labels":[],"labels_projection":"projected"`)
				}
				var first, second struct {
					Jobs []struct {
						ID string `json:"job_id"`
					} `json:"jobs"`
					Next string `json:"next_page_token"`
				}
				page := labelFixtureRequest(server, "GET", base+"/jobs?pageSize=1", "", false)
				require.Equal(t, 200, page.Code, page.Body.String())
				require.NoError(t, json.Unmarshal(page.Body.Bytes(), &first))
				require.Len(t, first.Jobs, 1)
				require.NotEmpty(t, first.Next)
				page = labelFixtureRequest(server, "GET", base+"/jobs?pageSize=1&pageToken="+first.Next, "", false)
				require.Equal(t, 200, page.Code, page.Body.String())
				require.NoError(t, json.Unmarshal(page.Body.Bytes(), &second))
				require.Len(t, second.Jobs, 1)
				require.NotEqual(t, first.Jobs[0].ID, second.Jobs[0].ID)
				require.Equal(t, []string{compact, compact}, calls())
			}
		})
	}
}

func TestJobLabelRemovalPreservesWarmReviews(t *testing.T) {
	const pendingPath = "/api/projects/tenant/user-inputs/pending"
	const compact = "POST /v1/tenants/tenant/jobs/query"
	for _, count := range []int{1, 12} {
		t.Run(fmt.Sprint(count), func(t *testing.T) {
			store, server, _, calls := labelHTTPFixture(t, labelFixtureAuthorizer)
			key := jobdb.JobKey{TenantId: "tenant", JobId: "allowed"}
			submitLabelFixtureJob(t, store, key, true)
			for index := 1; index < count; index++ {
				submitLabelFixtureJob(t, store, jobdb.JobKey{TenantId: "tenant", JobId: fmt.Sprintf("job-%02d", index)}, true)
			}
			_, err := joblabel.SetJobLabel(testjobdb.Context(context.Background()), store, key, "team", "Cortex", joblabel.Blue, 0)
			require.NoError(t, err)

			readReviews := func() map[string]pendingInputSummary {
				t.Helper()
				response := labelFixtureRequest(server, "GET", pendingPath, "", false)
				require.Equal(t, 200, response.Code, response.Body.String())
				var rows []pendingInputSummary
				require.NoError(t, json.Unmarshal(response.Body.Bytes(), &rows))
				byID := make(map[string]pendingInputSummary, len(rows))
				for _, row := range rows {
					byID[row.ID] = row
				}
				require.Len(t, byID, count)
				return byID
			}
			readReviews()
			calls()
			before := readReviews()
			baseline := calls()
			require.Equal(t, []string{compact}, baseline)
			require.Len(t, before[key.JobId].Labels, 1)

			remove := labelFixtureRequest(server, "POST", "/api/projects/tenant/jobs/allowed/labels", `{"action":"remove","key":"team","expected_version":"1"}`, true)
			require.Equal(t, 200, remove.Code, remove.Body.String())
			require.JSONEq(t, `{"status":"tombstone","version":"2"}`, remove.Body.String())
			calls()

			after := readReviews()
			require.Empty(t, after[key.JobId].Labels)
			require.Equal(t, joblabel.Projected, after[key.JobId].LabelsProjection)
			for id, old := range before {
				require.Equal(t, "review-"+id, old.RequestID)
				require.NotEmpty(t, old.RequestedAt)
				require.NotNil(t, old.TaskOrdinal)
				require.Equal(t, old.RequestID, after[id].RequestID)
				require.Equal(t, old.RequestedAt, after[id].RequestedAt)
				require.Equal(t, old.TaskOrdinal, after[id].TaskOrdinal)
			}
			observed := calls()
			t.Logf("warm Reviews JobDB calls: before removal %d, after removal %d", len(baseline), len(observed))
			require.Equal(t, baseline, observed)
		})
	}
}
