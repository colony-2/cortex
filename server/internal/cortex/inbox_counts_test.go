package cortex

import (
	"context"
	"testing"

	"github.com/colony-2/jobdb/pkg/jobdb"
)

func TestInboxCountsCoverAllVisiblePages(t *testing.T) {
	jobs := compactJobs(9)
	jobs[2].Status, jobs[2].CompletionStatus = jobdb.JobStatusActive, "failed_app"
	jobs[3].Status = jobdb.JobStatusPendingJobs
	jobs[4].Status = jobdb.JobStatusAwaitingFuture
	jobs[5].Status, jobs[5].CompletionStatus = jobdb.JobStatusCompleted, "success"
	jobs[6].Status, jobs[6].CompletionStatus = jobdb.JobStatusCompleted, "failed_timeout"
	jobs[7].Status, jobs[7].CompletionStatus = jobdb.JobStatusCompleted, "failed_system"
	jobs[8].CancelRequested = true
	engine := &compactListEngine{pages: map[string]jobdb.ListJobsResponse{
		"":      {Jobs: jobs[:3], NextPageToken: "empty"},
		"empty": {NextPageToken: "last"},
		"last":  {Jobs: jobs[3:]},
	}}
	counts, err := countInboxJobs(context.Background(), engine, "tenant", map[string]bool{jobs[0].JobKey.JobId: true})
	if want := (inboxCounts{Active: 2, Waiting: 2, Failed: 2, Successful: 1}); err != nil || counts != want {
		t.Fatalf("counts = %+v, error = %v; want %+v", counts, err, want)
	}
	if len(engine.requests) != 3 {
		t.Fatalf("expected exactly three list pages, got %d", len(engine.requests))
	}
	for _, req := range engine.requests {
		if req.IncludeHidden || len(req.TenantIds) != 1 || req.TenantIds[0] != "tenant" {
			t.Fatalf("count request is outside the visible tenant scope: %+v", req)
		}
	}
	engine.pages["last"] = jobdb.ListJobsResponse{NextPageToken: "empty"}
	if counts, err := countInboxJobs(context.Background(), engine, "tenant", nil); err == nil || counts != (inboxCounts{}) {
		t.Fatalf("repeated cursor must not report partial counts: %+v, %v", counts, err)
	}
}
