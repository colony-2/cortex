package cortex

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"
	"time"

	"github.com/colony-2/colony2/server/internal/testjobdb"
	"github.com/colony-2/jobdb/pkg/jobdb"
	"github.com/colony-2/jobdb/pkg/jobdb/celltest"
	"github.com/colony-2/jobdb/pkg/jobdb/runtime/remote"
	sqliteruntime "github.com/colony-2/jobdb/pkg/jobdb/runtime/sqlite"
	"github.com/colony-2/jobdb/pkg/jobdb/runtime/toy"

	"github.com/gorilla/mux"
)

func TestTreeSQLiteHTTPIntegration(t *testing.T) {
	for _, mode := range []string{"sqlite-remote"} {
		t.Run(mode, func(t *testing.T) {
			var runtime jobdb.WorkflowRuntime = toy.New(toy.WithProjects(testjobdb.Projects("a", "b")))
			if mode == "sqlite-remote" {
				embedded, err := sqliteruntime.StartEmbeddedRuntime(testjobdb.Context(context.Background()), sqliteruntime.WithProjects(testjobdb.Projects("a", "b")))
				if err != nil {
					t.Fatal(err)
				}
				defer embedded.Shutdown()
				runtime = embedded.Runtime
			}
			if mode != "toy" {
				backend := httptest.NewServer(testjobdb.Handler(remote.NewServer(runtime)))
				defer backend.Close()
				var err error
				runtime, err = remote.New(backend.URL, nil)
				if err != nil {
					t.Fatal(err)
				}
			}
			ctx := testjobdb.Context(context.Background())
			submit := func(tenant, id string) jobdb.JobHandle {
				t.Helper()
				h, err := celltest.Submit(runtime, ctx, jobdb.SubmitJobRequest{Job: jobdb.SubmitJob{TenantId: tenant, JobID: id, Cell: "platform", CellRepo: "github.com/acme/platform", JobType: "recipe", Data: jobdb.NewTaskDataOrPanic(1)}})
				if err != nil {
					t.Fatal(err)
				}
				return h
			}
			leaseFor := func(key jobdb.JobKey) jobdb.ExecutionLease {
				t.Helper()
				lease, err := runtime.GetJobLease(ctx, jobdb.GetJobLeaseRequest{JobKey: key, WorkerID: "relationships", Routes: []jobdb.Route{{JobType: "recipe"}, {JobType: "generic"}}, LeaseDuration: time.Minute})
				if err != nil || lease == nil {
					t.Fatalf("lease %v %v", lease, err)
				}
				return lease
			}
			_ = submit("a", "same")
			_ = submit("b", "same")
			unrelated := submit("a", "unrelated-root")
			_ = submit("a", "dependency-only")
			parentA := leaseFor(jobdb.JobKey{TenantId: "a", JobId: "same"})
			defer parentA.StopKeepAlive()
			parentB := leaseFor(jobdb.JobKey{TenantId: "b", JobId: "same"})
			defer parentB.StopKeepAlive()
			completeExactFixture(t, runtime, "a", unrelated.JobKey.JobId, "failed_app")
			child := func(parent jobdb.ExecutionLease, id, cell string) jobdb.JobHandle {
				t.Helper()
				h, err := parent.SubmitJob(ctx, jobdb.SubmitJobRequest{Job: jobdb.SubmitJob{TenantId: "b", JobID: id, Cell: cell, CellRepo: "github.com/acme/" + cell, JobType: "generic", Metadata: json.RawMessage(`{"parent_job_id":"copied-attribution","parent_tenant_id":"a"}`), Data: jobdb.NewTaskDataOrPanic(1)}})
				if err != nil {
					t.Fatal(err)
				}
				return h
			}
			// A caller-supplied child tenant cannot override the parent's tenant.
			active := child(parentA, "active", "platform")
			if active.JobKey.TenantId != "a" {
				t.Fatalf("tenant escape: %+v", active)
			}

			hidden := child(parentA, "hidden", "platform")
			completed := child(parentA, "completed", "platform")
			if _, err := parentA.CreateCell(ctx, jobdb.CreateCellRequest{TenantID: "a", Name: "other", Repo: "github.com/acme/other", RequestID: "create-other"}); err != nil {
				t.Fatal(err)
			}
			failed := child(parentA, "failed", "other")
			_ = child(parentB, "active", "platform")
			grandParent := leaseFor(active.JobKey)
			defer grandParent.StopKeepAlive()
			_ = child(grandParent, "grandchild", "platform")
			for _, item := range []struct {
				h      jobdb.JobHandle
				status string
			}{{completed, "success"}, {failed, "failed_app"}, {hidden, "success"}} {
				lease := leaseFor(item.h.JobKey)
				if err := lease.Complete(ctx, jobdb.CompleteExecutionRequest{Status: item.status, Chapter: &jobdb.Chapter{Ordinal: 1, TaskType: "recipe", CreatedAt: time.Now(), Body: jobdb.JobAttemptOutcomeChapter{Outcome: jobdb.ApplicationOutputOutcome{Output: jobdb.ApplicationOutputBytes{Data: []byte(`{"ok":true}`)}}}}}); err != nil {
					t.Fatal(err)
				}
			}
			if _, err := runtime.(jobdb.JobDeletionRuntime).DeleteJobs(ctx, jobdb.DeleteJobsRequest{TenantID: "a", JobIDs: []string{"hidden"}}); err != nil {
				t.Fatal(err)
			}
			deadline := time.Now().Add(time.Hour)
			if err := parentA.Reschedule(ctx, jobdb.RescheduleExecutionRequest{NextRoute: jobdb.Route{JobType: "recipe"}, DependencyWait: &jobdb.DependencyWait{WaitID: "dependencies-only", Deadline: &deadline, Dependencies: []jobdb.Dependency{{Target: jobdb.DependencyTarget{JobID: "dependency-only"}, Condition: jobdb.JobPrereqComplete}, {Target: jobdb.DependencyTarget{JobID: active.JobKey.JobId}, Condition: jobdb.JobPrereqSuccess}}}}); err != nil {
				t.Fatal(err)
			}

			app := &Server{engine: treeIntegrationEngine{childrenRuntimeEngine: childrenRuntimeEngine{runtime: runtime}, source: runtime}}
			router := mux.NewRouter()
			router.HandleFunc("/projects/{projectId}/jobs/{jobId}/tree-waits", app.handleTreeWaits)
			router.HandleFunc("/projects/{projectId}/jobs/{jobId}/tree-node", app.handleTreeNode)
			router.HandleFunc("/projects/{projectId}/jobs/{jobId}/tree-children", app.handleTreeChildren)
			httpServer := httptest.NewServer(testjobdb.Handler(router))
			defer httpServer.Close()
			lookup := func(id string) treeNode {
				t.Helper()
				response, err := http.Get(httpServer.URL + "/projects/a/jobs/" + id + "/tree-node")
				if err != nil {
					t.Fatal(err)
				}
				defer response.Body.Close()
				if response.StatusCode != 200 {
					t.Fatal(response.StatusCode)
				}
				var body struct {
					Node treeNode `json:"node"`
				}
				if err := json.NewDecoder(response.Body).Decode(&body); err != nil {
					t.Fatal(err)
				}
				return body.Node
			}

			response, err := http.Get(httpServer.URL + "/projects/a/jobs/same/tree-waits")
			if err != nil {
				t.Fatal(err)
			}
			var waits treeWaitsResponse
			if err := json.NewDecoder(response.Body).Decode(&waits); err != nil {
				t.Fatal(err)
			}
			response.Body.Close()
			if response.StatusCode != 200 || len(waits.Waits) != 1 || len(waits.Waits[0].Dependencies) != 2 || waits.Waits[0].Dependencies[0].Target.JobID != "dependency-only" || waits.Waits[0].Dependencies[1].Target.JobID != active.JobKey.JobId || waits.Snapshot.State != "available" || lookup("dependency-only").ParentJobID != "" {
				t.Fatalf("wait projection: %+v", waits)
			}
			entry := lookup("grandchild")
			middle := lookup(entry.ParentJobID)
			root := lookup(middle.ParentJobID)
			if entry.JobID != "grandchild" || middle.JobID != "active" || middle.JobType != "generic" || root.JobID != "same" || root.ParentJobID != "" {
				t.Fatalf("ancestry: %+v %+v %+v", entry, middle, root)
			}
			// A direct restart is parentless; lease restart belongs to the submitter.
			restartRequest := jobdb.SubmitRestartJobRequest{Job: jobdb.SubmitRestartJob{Cell: "platform", PriorJobKey: completed.JobKey, JobID: "direct-restart", LastStepToKeep: 0}}
			if _, err := runtime.SubmitRestartJob(ctx, restartRequest); err != nil {
				t.Fatal(err)
			}
			restartRequest.Job.JobID = "lease-restart"
			if _, err := grandParent.SubmitRestartJob(ctx, restartRequest); err != nil {
				t.Fatal(err)
			}
			if lookup("direct-restart").ParentJobID != "" || lookup("lease-restart").ParentJobID != "active" {
				t.Fatal("restart parentage")
			}
			// DAGUI-034: compare HTTP fields with actual compact SQLite records,
			// including cancellation and the new identity of both restart paths.
			cancelled := child(grandParent, "cancelled", "platform")
			if err := runtime.CancelJob(ctx, jobdb.CancelJobRequest{JobKey: cancelled.JobKey, Reason: cortexCancellationPrefix + "original@example.test\n\ntiming contract"}); err != nil {
				t.Fatal(err)
			}
			for _, id := range []string{"same", "active", "grandchild", "completed", "failed", "cancelled", "direct-restart", "lease-restart"} {
				rows, err := runtime.ListJobs(ctx, jobdb.ListJobsRequest{TenantIds: []string{"a"}, JobKeys: []jobdb.JobKey{{TenantId: "a", JobId: id}}, IncludeHidden: true, Stores: []jobdb.JobStore{jobdb.JobStoreActive, jobdb.JobStoreArchived}})
				if err != nil || len(rows.Jobs) != 1 {
					t.Fatalf("compact %s: %+v %v", id, rows, err)
				}
				raw, projected := rows.Jobs[0], lookup(id)
				if raw.CreatedAt.IsZero() || !projected.CreatedAt.Equal(raw.CreatedAt) || projected.ParentJobID != raw.ParentJobID || projected.CancelRequested != raw.CancelRequested {
					t.Fatalf("identity timing %s: %+v vs %+v", id, projected, raw)
				}
				if raw.ArchivedAt != nil {
					if projected.Store != jobdb.JobStoreArchived || projected.ArchivedAt == nil || !projected.ArchivedAt.Equal(*raw.ArchivedAt) || projected.ArchivedAt.Before(projected.CreatedAt) {
						t.Fatalf("end timing %s: %+v", id, projected)
					}
				} else if projected.Store != jobdb.JobStoreActive || projected.ArchivedAt != nil {
					t.Fatalf("live timing %s: %+v", id, projected)
				}
			}
			original := lookup("completed")
			for _, id := range []string{"direct-restart", "lease-restart"} {
				restarted := lookup(id)
				if !restarted.CreatedAt.After(original.CreatedAt) || restarted.ArchivedAt != nil {
					t.Fatalf("restart reused prior timing: %+v vs %+v", restarted, original)
				}
			}
			cancelledNode := lookup("cancelled")
			if cancelledNode.CompletionStatus != "cancelled" || cancelledNode.ArchivedAt == nil || cancelledNode.Cancellation == nil || *cancelledNode.Cancellation != (treeCancellation{Sender: "original@example.test", Note: "timing contract"}) {
				t.Fatalf("cancellation must project logical termination and original attribution: %+v", cancelledNode)
			}
			for _, path := range []string{"a/jobs/missing", "b/jobs/cancelled"} {
				response, err := http.Get(httpServer.URL + "/projects/" + path + "/tree-node")
				if err != nil {
					t.Fatal(err)
				}
				response.Body.Close()
				if response.StatusCode != http.StatusNotFound {
					t.Fatalf("unexpected detail for %s: %d", path, response.StatusCode)
				}
			}
			response, err = http.Get(httpServer.URL + "/projects/a/jobs/" + cancelledNode.ParentJobID + "/tree-children")
			if err != nil {
				t.Fatal(err)
			}
			var children struct{ Nodes []treeNode }
			if err := json.NewDecoder(response.Body).Decode(&children); err != nil {
				t.Fatal(err)
			}
			response.Body.Close()
			foundCancelled := false
			for _, node := range children.Nodes {
				if node.JobID == "cancelled" {
					foundCancelled = true
					if node.Cancellation != nil {
						t.Fatal("discovery must not expose cancellation content")
					}
				}
			}
			if !foundCancelled {
				t.Fatal("cancelled node missing from discovery")
			}
			var found = map[string]bool{}
			token := ""
			for {
				w := httptest.NewRecorder()
				request := mux.SetURLVars(httptest.NewRequest("GET", fmt.Sprintf("/children?pageSize=2&pageToken=%s", url.QueryEscape(token)), nil).WithContext(ctx), map[string]string{"projectId": "a", "jobId": "same"})
				(&Server{engine: childrenRuntimeEngine{runtime: runtime}}).handleTreeChildren(w, request)
				if w.Code != 200 {
					t.Fatalf("%d %s", w.Code, w.Body)
				}
				var page struct {
					Jobs []struct {
						ID     string `json:"job_id"`
						Tenant string `json:"tenant_id"`
					} `json:"nodes"`
					Token string `json:"next_page_token"`
				}
				if err := json.Unmarshal(w.Body.Bytes(), &page); err != nil {
					t.Fatal(err)
				}
				for _, j := range page.Jobs {
					if j.Tenant != "a" {
						t.Fatal(j)
					}
					found[j.ID] = true
				}
				token = page.Token
				if token == "" {
					break
				}
			}

			completeExactFixture(t, runtime, "a", "dependency-only", "success")
			response, err = http.Get(httpServer.URL + "/projects/a/jobs/same/tree-waits")
			if err != nil {
				t.Fatal(err)
			}
			if err := json.NewDecoder(response.Body).Decode(&waits); err != nil {
				t.Fatal(err)
			}
			response.Body.Close()
			if len(waits.Waits) != 1 || waits.Waits[0].Dependencies[0].State != jobdb.DependencySatisfied || waits.Waits[0].Dependencies[1].State != jobdb.DependencyPending {
				t.Fatalf("refreshed waits: %+v", waits)
			}
			if len(found) != 4 || !found["active"] || !found["completed"] || !found["failed"] || !found["hidden"] {
				t.Fatalf("unexpected children: %v", found)
			}
		})
	}
}

// Scoped read adapter keeps the existing ancestry fixture and raw generic snapshot.
type treeIntegrationEngine struct {
	childrenRuntimeEngine
	source jobdb.WorkflowRuntime
}

func (e treeIntegrationEngine) GetJob(ctx context.Context, key jobdb.JobKey) (jobdb.JobInfo, error) {
	return e.source.GetJob(ctx, key)
}

func (e treeIntegrationEngine) ListDependencyWaits(ctx context.Context, q jobdb.ListDependencyWaitsRequest) (jobdb.ListDependencyWaitsResponse, error) {
	return e.source.(treeWaitReader).ListDependencyWaits(ctx, q)
}
