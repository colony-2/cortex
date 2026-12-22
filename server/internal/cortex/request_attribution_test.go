package cortex

import (
	"context"
	"reflect"
	"testing"

	"github.com/colony-2/c2j/pkg/jobcontext"
	"github.com/colony-2/c2j/pkg/recipejob"
	"github.com/colony-2/jobdb/pkg/jobdb"
)

func TestRequestParentCellRequiresAnExactNativeParent(t *testing.T) {
	childKey := jobdb.JobKey{TenantId: "project", JobId: "child"}
	parentKey := jobdb.JobKey{TenantId: "project", JobId: "parent"}
	otherKey := jobdb.JobKey{TenantId: "other", JobId: "parent"}
	for _, test := range []struct {
		name       string
		parent     jobcontext.Parent
		nativeID   string
		result     jobdb.JobKey
		err        error
		wantLookup bool
		wantProof  bool
		wantCell   string
	}{
		{
			name: "delegated recipe", parent: jobcontext.Parent{TenantID: "project", JobID: "parent"},
			nativeID: "parent", result: parentKey, wantLookup: true, wantProof: true, wantCell: "root",
		},
		{
			name: "copied metadata is not native parentage", parent: jobcontext.Parent{JobID: "parent"},
			result: parentKey,
		},
		{
			name: "conflicting native parent", parent: jobcontext.Parent{JobID: "parent"},
			nativeID: "actual-parent", result: parentKey,
		},
		{
			name: "no lookup outside the project", parent: jobcontext.Parent{TenantID: "other", JobID: "parent"},
			nativeID: "parent", result: otherKey,
		},
		{
			name: "mismatched read is not used", parent: jobcontext.Parent{JobID: "parent"},
			nativeID: "parent", result: otherKey, wantLookup: true,
		},
		{
			name: "denied parent leaves attribution unavailable", parent: jobcontext.Parent{JobID: "parent"},
			nativeID: "parent", err: jobdb.ErrLeasePermissionDenied, wantLookup: true,
		},
	} {
		t.Run(test.name, func(t *testing.T) {
			lookups := 0
			observation := &threadObservation{
				key:     childKey,
				summary: &jobdb.ListJobsResponse{Jobs: []jobdb.JobSummary{{JobKey: childKey, ParentJobID: test.nativeID}}},
				reader: childPageFixture{list: func(req jobdb.ListJobsRequest) (jobdb.ListJobsResponse, error) {
					lookups++
					if !reflect.DeepEqual(req.JobKeys, []jobdb.JobKey{parentKey}) ||
						!reflect.DeepEqual(req.TenantIds, []string{childKey.TenantId}) || req.PageSize != 1 {
						t.Fatalf("expected exact parent lookup, got %+v", req)
					}
					return jobdb.ListJobsResponse{Jobs: []jobdb.JobSummary{{JobKey: test.result, Cell: "root"}}}, test.err
				}},
			}
			job := recipejob.RecipeJob{TenantID: childKey.TenantId, JobID: childKey.JobId, Parent: &test.parent}
			confirmed := observation.confirmNativeParent(context.Background(), &job)
			if lookups > 1 || (lookups == 1) != test.wantLookup || job.Parent.CellName != test.wantCell || confirmed != test.wantProof {
				t.Fatalf("got lookups=%d, parent cell %q, confirmed=%t; want lookup=%t, cell %q, confirmed=%t", lookups, job.Parent.CellName, confirmed, test.wantLookup, test.wantCell, test.wantProof)
			}
		})
	}
}
