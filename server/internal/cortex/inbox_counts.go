package cortex

import (
	"context"
	"fmt"
	"net/http"

	"github.com/colony-2/c2j/pkg/recipejob"
	"github.com/colony-2/jobdb/pkg/jobdb"
)

type inboxCounts struct {
	Active     int `json:"active"`
	Waiting    int `json:"waiting"`
	Failed     int `json:"failed"`
	Successful int `json:"successful"`
}

func (s *Server) handleInboxCounts(w http.ResponseWriter, r *http.Request) {
	ctx, tenant := r.Context(), s.tenantID(r)
	inputs, err := s.pendingInputSummaries(ctx, tenant)
	if err != nil {
		writeError(w, err)
		return
	}
	pending := make(map[string]bool, len(inputs))
	for _, input := range inputs {
		pending[input.ID] = true
	}
	counts, err := countInboxJobs(ctx, s.engine, tenant, pending)
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, counts)
}

func countInboxJobs(ctx context.Context, lister recipejob.Lister, tenant string, pending map[string]bool) (inboxCounts, error) {
	var counts inboxCounts
	req := recipejob.ListRecipeJobsRequest{
		TenantID: tenant, Stores: []jobdb.JobStore{jobdb.JobStoreActive, jobdb.JobStoreArchived},
		PageSize: jobdb.MaxListJobsPageSize,
	}
	seen := map[string]bool{}
	for {
		if err := ctx.Err(); err != nil {
			return inboxCounts{}, err
		}
		if seen[req.PageToken] {
			return inboxCounts{}, fmt.Errorf("job inbox count cursor did not advance")
		}
		seen[req.PageToken] = true
		page, err := recipejob.ListRecipeJobs(ctx, lister, req)
		if err != nil {
			return inboxCounts{}, err
		}
		for _, job := range page.Jobs {
			switch jobDisplayStatus(job) {
			case "ACTIVE", "READY":
				if !pending[job.JobID] {
					counts.Active++
				}
			case "PENDING_JOBS", "AWAITING_FUTURE":
				counts.Waiting++
			case "failed_app", "failed_system", "failed_timeout":
				counts.Failed++
			case "success":
				counts.Successful++
			}
		}
		if page.NextPageToken == "" {
			return counts, nil
		}
		req.PageToken = page.NextPageToken
	}
}
