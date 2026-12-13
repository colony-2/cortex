package cortex

import (
	"context"
	"testing"
	"time"

	"github.com/colony-2/c2j/pkg/cellref"
	"github.com/colony-2/c2j/pkg/recipejob"
	"github.com/colony-2/colony2/server/internal/testjobdb"
	"github.com/colony-2/jobdb/pkg/jobdb"
)

func submitExactFixture(t *testing.T, s *Server, tenant, id, cell string, inputs map[string]interface{}) recipejob.RecipeJob {
	t.Helper()
	ctx := testjobdb.Context(context.Background())
	target, err := recipejob.ResolveRegisteredTarget(ctx, recipejob.ResolvedTarget{CellName: cell, TenantID: tenant, DefaultRef: cellref.DefaultRef}, cellref.Registry(s.cells, tenant))
	if err != nil {
		t.Fatalf("fixture %s/%s: %v", tenant, id, err)
	}
	key, err := recipejob.SubmitRecipeJob(ctx, recipejob.BuildStartJobRequest{TenantID: tenant, JobID: id, Target: target, Recipe: "smoke", Inputs: inputs}, nativeSubmitter{Engine: s.engine})
	if err != nil {
		t.Fatalf("fixture %s/%s: %v", tenant, id, err)
	}
	job, err := recipejob.GetRecipeJob(ctx, s.engine, recipejob.GetRecipeJobRequest{TenantID: tenant, JobID: key.JobID})
	if err != nil {
		t.Fatalf("fixture %s/%s: %v", tenant, id, err)
	}
	return job
}

func completeExactFixture(t *testing.T, runtime interface {
	GetJobLease(context.Context, jobdb.GetJobLeaseRequest) (jobdb.ExecutionLease, error)
}, tenant, id, outcome string) {
	t.Helper()
	ctx := testjobdb.Context(context.Background())
	lease, err := runtime.GetJobLease(ctx, jobdb.GetJobLeaseRequest{JobKey: jobdb.JobKey{TenantId: tenant, JobId: id}, WorkerID: "exact-fixture", Routes: []jobdb.Route{{JobType: "recipe"}}, LeaseDuration: time.Minute})
	if err != nil || lease == nil {
		t.Fatalf("fixture lease: %v %v", lease, err)
	}
	defer lease.StopKeepAlive()
	if err := lease.Complete(ctx, jobdb.CompleteExecutionRequest{Status: outcome, Chapter: &jobdb.Chapter{Ordinal: 1, TaskType: "recipe", CreatedAt: time.Now().UTC(), Body: jobdb.JobAttemptOutcomeChapter{Outcome: jobdb.ApplicationOutputOutcome{Output: jobdb.ApplicationOutputBytes{Data: []byte(`{"ok":true}`)}}}}}); err != nil {
		t.Fatalf("fixture %s/%s: %v", tenant, id, err)
	}
}
