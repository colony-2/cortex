package main

import (
	"context"
	"encoding/json"
	"fmt"
	"time"

	"github.com/colony-2/c2j/pkg/starter"
	"github.com/colony-2/jobdb/pkg/jobdb"
)

func (f *fixture) seedRequestParents(ctx context.Context) error {
	root := jobdb.SubmitJob{
		TenantId: tenant, Cell: "history-fixture", CellRepo: "example.test/history", JobType: "recipe",
		JobID: "actual-parent", Data: jobdb.NewTaskDataOrPanic(nil),
	}
	parent, err := f.runtime.SubmitJob(ctx, jobdb.SubmitJobRequest{Job: root})
	if err != nil {
		return err
	}
	lease, err := f.runtime.GetJobLease(ctx, jobdb.GetJobLeaseRequest{
		JobKey: parent.JobKey, WorkerID: "subject-test", Routes: []jobdb.Route{{JobType: "recipe"}}, LeaseDuration: time.Minute,
	})
	if err != nil {
		return err
	}
	for _, fixture := range []struct{ id, parentID string }{
		{"conflicting-parent", "metadata-parent"},
		{"confirmed-parent", parent.JobKey.JobId},
	} {
		child := root
		child.JobID = fixture.id
		child.Metadata, err = json.Marshal(starter.JobMetadata{
			Version: 1, Title: "Check import trace [43a805367f694150a997885b8c6a0a83]", Prompt: "Look up the trace named in this subject.",
			ParentTenantID: tenant, ParentJobID: fixture.parentID, ParentJobType: "recipe",
			ParentRepositorySource: "https://github.com/colony-2/recipes.git", ParentGitRef: "b09047508788162dfce47cc4bea39ca394a9fe4a",
			ParentOpType: "recipes.run", ParentOpStep: "start", ParentOpTaskType: "recipes.run:start",
			ParentInvocationPath: "build/workflow/adaptive4/work/work/adaptive4-loop/dispatch/dispatch/adaptive4-dispatch/delegate/delegate/adaptive4-delegate/run/adaptive4-exchange/exchange/adaptive4-coordination/delivery/delivery/adaptive4-deliver/submit",
		})
		if err != nil {
			return err
		}
		submitted, err := lease.SubmitJob(ctx, jobdb.SubmitJobRequest{Job: child})
		if err != nil {
			return err
		}
		page, err := f.runtime.ListJobs(ctx, jobdb.ListJobsRequest{
			TenantIds: []string{tenant}, JobKeys: []jobdb.JobKey{submitted.JobKey}, Stores: []jobdb.JobStore{jobdb.JobStoreActive},
		})
		if err != nil {
			return err
		}
		if len(page.Jobs) != 1 || page.Jobs[0].ParentJobID != parent.JobKey.JobId {
			return fmt.Errorf("%s: missing fixture's native parent %s", fixture.id, parent.JobKey.JobId)
		}
	}
	return nil
}
