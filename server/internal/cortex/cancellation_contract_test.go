package cortex

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/colony-2/colony2/server/internal/testjobdb"
	"github.com/colony-2/jobdb/pkg/jobdb"
	"github.com/colony-2/jobdb/pkg/jobdb/celltest"
	"github.com/colony-2/jobdb/pkg/jobdb/runtime/remote"
	"github.com/colony-2/jobdb/pkg/jobdb/runtime/sqlite"
	"github.com/colony-2/jobdb/pkg/workflow"
)

type archiveRaceEngine struct {
	workflow.Engine
	ready, resume chan struct{}
}

func (engine archiveRaceEngine) CancelJob(ctx context.Context, request jobdb.CancelJob) error {
	if request.Reason == cortexCancellationPrefix+"archive@example.test\n\nlosing draft" {
		close(engine.ready)
		select {
		case <-engine.resume:
		case <-ctx.Done():
			return ctx.Err()
		}
	}
	return engine.Engine.CancelJob(ctx, request)
}

func TestArchiveHTTPPreservesWinnerAfterEligibilityRead(t *testing.T) {
	for _, winner := range []string{"worker", "operator"} {
		t.Run(winner, func(t *testing.T) {
			ctx, cancel := context.WithTimeout(testjobdb.Context(context.Background()), 10*time.Second)
			defer cancel()
			runtime, err := sqlite.NewFromConfig(ctx, sqlite.Config{DBPath: filepath.Join(t.TempDir(), "jobs.db"), Projects: testjobdb.Projects("tenant", "other")})
			if err != nil {
				t.Fatal(err)
			}
			defer runtime.Close(ctx)
			backend := httptest.NewServer(testjobdb.Handler(remote.NewServer(runtime)))
			defer backend.Close()
			srv, err := NewRemoteServer(Config{JobDBURL: backend.URL, DefaultTenantID: "tenant", WorkingDir: writeC2JConfig(t)})
			if err != nil {
				t.Fatal(err)
			}
			engine := archiveRaceEngine{Engine: srv.engine, ready: make(chan struct{}), resume: make(chan struct{})}
			srv.engine = engine
			httpServer := httptest.NewServer(srv)
			defer httpServer.Close()
			key := jobdb.JobKey{TenantId: "tenant", JobId: "job"}
			if _, err := celltest.Submit(runtime, ctx, jobdb.SubmitJobRequest{Job: jobdb.SubmitJob{TenantId: key.TenantId, JobID: key.JobId, Cell: "test", CellRepo: "example.test/test", JobType: "recipe", Data: jobdb.NewTaskDataOrPanic(nil)}}); err != nil {
				t.Fatal(err)
			}
			mutate := func(method, suffix, email, body string) (int, error) {
				request, err := http.NewRequestWithContext(ctx, method, httpServer.URL+"/api/projects/tenant/jobs/job"+suffix, strings.NewReader(body))
				if err != nil {
					return 0, err
				}
				request.Header.Set("Content-Type", "application/json")
				request.Header.Set("Cookie", "colony2:user:email="+email)
				response, err := http.DefaultClient.Do(request)
				if err != nil {
					return 0, err
				}
				defer response.Body.Close()
				return response.StatusCode, nil
			}
			archived := make(chan error, 1)
			go func() {
				status, err := mutate(http.MethodDelete, "", "archive@example.test", `{"reason":"losing draft"}`)
				if err == nil && status != http.StatusNoContent {
					err = fmt.Errorf("archive status = %d", status)
				}
				archived <- err
			}()
			defer cancel()
			select {
			case <-engine.ready:
			case err := <-archived:
				t.Fatalf("archive failed to reach cancellation: %v", err)
			case <-ctx.Done():
				t.Fatal(ctx.Err())
			}
			wantStatus, wantDetail := "cancelled", cortexCancellationPrefix+"winner@example.test\n\nwinning note"
			if winner == "operator" {
				if status, err := mutate(http.MethodPost, "/cancel", "winner@example.test", `{"reason":"winning note"}`); err != nil || status != http.StatusNoContent {
					t.Fatalf("winner status = %d, %v", status, err)
				}
			} else {
				lease, err := runtime.GetJobLease(ctx, jobdb.GetJobLeaseRequest{JobKey: key, Routes: []jobdb.Route{{JobType: "recipe"}}, WorkerID: "worker", LeaseDuration: time.Minute})
				if err != nil || lease == nil {
					t.Fatalf("lease = %v, %v", lease, err)
				}
				wantStatus, wantDetail = "success", "worker outcome"
				if err := lease.Complete(ctx, jobdb.CompleteExecutionRequest{Status: wantStatus, Detail: wantDetail, Chapter: &jobdb.Chapter{Ordinal: 1, TaskType: "recipe", CreatedAt: time.Now(), Body: jobdb.JobAttemptOutcomeChapter{Outcome: jobdb.ApplicationOutputOutcome{Output: jobdb.ApplicationOutputBytes{Data: []byte(`{}`)}}}}}); err != nil {
					t.Fatal(err)
				}
			}
			close(engine.resume)
			if err := <-archived; err != nil {
				t.Fatal(err)
			}
			query := jobdb.ListJobsRequest{TenantIds: []string{"tenant"}, JobKeys: []jobdb.JobKey{key}}
			if visible, err := runtime.ListJobs(ctx, query); err != nil || len(visible.Jobs) != 0 {
				t.Fatalf("archive left job visible: %v, %v", visible.Jobs, err)
			}
			query.IncludeHidden = true
			stored, err := runtime.ListJobs(ctx, query)
			if err != nil || len(stored.Jobs) != 1 || stored.Jobs[0].CompletionStatus != wantStatus || stored.Jobs[0].CompletionDetail != wantDetail {
				t.Fatalf("stored outcome = %+v, %v", stored.Jobs, err)
			}
		})
	}
}

// Verify the pinned runtime contract using persisted reads, including reopening SQLite.
func TestCancellationArchiveContract(t *testing.T) {
	for _, leased := range []bool{false, true} {
		t.Run(map[bool]string{false: "queued", true: "leased"}[leased], func(t *testing.T) {
			ctx := celltest.Context(context.Background())
			cfg := sqlite.Config{DBPath: filepath.Join(t.TempDir(), "jobs.db"), Projects: testjobdb.Projects("tenant")}
			rt, err := sqlite.NewFromConfig(ctx, cfg)
			if err != nil {
				t.Fatal(err)
			}
			key := jobdb.JobKey{TenantId: "tenant", JobId: "job"}
			_, err = celltest.Submit(rt, ctx, jobdb.SubmitJobRequest{Job: jobdb.SubmitJob{TenantId: key.TenantId, JobID: key.JobId, Cell: "test", CellRepo: "example.test/test", JobType: "job", Data: jobdb.NewTaskDataOrPanic(nil)}})
			if err != nil {
				t.Fatal(err)
			}
			if leased {
				lease, err := rt.GetJobLease(ctx, jobdb.GetJobLeaseRequest{JobKey: key, Routes: []jobdb.Route{{JobType: "job"}}, WorkerID: "worker", LeaseDuration: time.Hour})
				if err != nil || lease == nil {
					t.Fatalf("lease: %v, %v", lease, err)
				}
			}
			reason := strings.Repeat("Operator 🧪\nretained reason\n", 2000)
			if err := rt.CancelJob(ctx, jobdb.CancelJobRequest{JobKey: key, Reason: reason}); err != nil {
				t.Fatal(err)
			}
			if err := rt.CancelJob(ctx, jobdb.CancelJobRequest{JobKey: key, Reason: "replacement"}); err != nil {
				t.Fatal(err)
			}
			for range 2 {
				if _, err := rt.DeleteJobs(ctx, jobdb.DeleteJobsRequest{TenantID: key.TenantId, JobIDs: []string{key.JobId}}); err != nil {
					t.Fatal(err)
				}
			}
			if err := rt.Close(ctx); err != nil {
				t.Fatal(err)
			}
			rt, err = sqlite.NewFromConfig(ctx, cfg)
			if err != nil {
				t.Fatal(err)
			}
			defer rt.Close(ctx)
			run, err := rt.ListJobs(ctx, jobdb.ListJobsRequest{TenantIds: []string{key.TenantId}, JobKeys: []jobdb.JobKey{key}, IncludeHidden: true})
			if err != nil {
				t.Fatal(err)
			}
			if _, err := rt.GetChapter(ctx, jobdb.ChapterRef{JobKey: key, Ordinal: 0}); err != nil {
				t.Fatalf("archived history lost: %v", err)
			}
			if run.Jobs[0].CompletionDetail != reason {
				t.Fatalf("persisted reason = %q, want %q", run.Jobs[0].CompletionDetail, reason)
			}
		})
	}
}

// A completion winning the confirmation race must retain its terminal outcome.
func TestCancellationAfterCompletionContract(t *testing.T) {
	ctx := celltest.Context(context.Background())
	rt, err := sqlite.NewFromConfig(ctx, sqlite.Config{DBPath: filepath.Join(t.TempDir(), "jobs.db"), Projects: testjobdb.Projects("tenant")})
	if err != nil {
		t.Fatal(err)
	}
	defer rt.Close(ctx)
	key := jobdb.JobKey{TenantId: "tenant", JobId: "finished"}
	_, err = celltest.Submit(rt, ctx, jobdb.SubmitJobRequest{Job: jobdb.SubmitJob{TenantId: key.TenantId, JobID: key.JobId, Cell: "test", CellRepo: "example.test/test", JobType: "job", Data: jobdb.NewTaskDataOrPanic(nil)}})
	if err != nil {
		t.Fatal(err)
	}
	lease, err := rt.GetJobLease(ctx, jobdb.GetJobLeaseRequest{JobKey: key, Routes: []jobdb.Route{{JobType: "job"}}, WorkerID: "worker", LeaseDuration: time.Hour})
	if err != nil || lease == nil {
		t.Fatalf("lease: %v", err)
	}
	if err := lease.Complete(ctx, jobdb.CompleteExecutionRequest{Status: "success", Detail: "original outcome", Chapter: &jobdb.Chapter{Ordinal: 1, TaskType: "job", CreatedAt: time.Now(), Body: jobdb.JobAttemptOutcomeChapter{Outcome: jobdb.ApplicationOutputOutcome{Output: jobdb.ApplicationOutputBytes{Data: []byte(`{}`)}}}}}); err != nil {
		t.Fatal(err)
	}
	if err := rt.CancelJob(ctx, jobdb.CancelJobRequest{JobKey: key, Reason: "late cancellation"}); err != nil {
		t.Fatal(err)
	}
	if _, err := rt.DeleteJobs(ctx, jobdb.DeleteJobsRequest{TenantID: key.TenantId, JobIDs: []string{key.JobId}}); err != nil {
		t.Fatal(err)
	}
	listed, err := rt.ListJobs(ctx, jobdb.ListJobsRequest{TenantIds: []string{key.TenantId}, JobKeys: []jobdb.JobKey{key}, IncludeHidden: true})
	if err != nil {
		t.Fatal(err)
	}
	if listed.Jobs[0].CompletionStatus != "success" || listed.Jobs[0].CompletionDetail != "original outcome" {
		t.Fatalf("terminal outcome changed: %#v", listed.Jobs)
	}
}
