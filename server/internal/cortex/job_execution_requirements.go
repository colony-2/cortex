package cortex

import (
	"time"

	"github.com/colony-2/c2j/pkg/execution"
	"github.com/colony-2/c2j/pkg/recipejob"
)

// Retained requirements are presentation data, separate from current scheduling
// demand. Inspect only the metadata and payload already returned by JobDB.
type jobWithExecutionRequirements struct {
	recipejob.RecipeJob
	CancelledBy           string          `json:"cancelled_by,omitempty"`
	LaunchID              string          `json:"launch_id,omitempty"`
	RecordedExecution     *execution.View `json:"recorded_execution,omitempty"`
	CanEditLabels         bool            `json:"can_edit_labels,omitempty"`
	NativeParentConfirmed bool            `json:"native_parent_confirmed,omitempty"`
}

func withExecutionRequirements(job recipejob.RecipeJob) jobWithExecutionRequirements {
	job.GoalID, job.OtherGoalIDs = "", nil
	result := jobWithExecutionRequirements{RecipeJob: job}
	if job.CompletionStatus == "cancelled" || job.Status == "CANCELLED" {
		result.CancelledBy, result.CompletionDetail = cancellationMessage(job.CompletionDetail)
	}
	if job.Execution.Status == "in_flight" || job.Execution.Status == "not_waiting" {
		view := execution.Inspect(job.Metadata, job.ClientPayload)
		result.RecordedExecution = &view
	}
	return result
}

type jobListItem struct {
	jobWithExecutionRequirements
	LastLeaseUpdatedAt *time.Time `json:"last_lease_updated_at,omitempty"`
}

type jobListResponse struct {
	Jobs          []jobListItem `json:"jobs"`
	NextPageToken string        `json:"next_page_token,omitempty"`
}

func withListExecutionRequirements(page recipejob.ListRecipeJobsResponse) jobListResponse {
	jobs := make([]jobListItem, len(page.Jobs))
	for i, job := range page.Jobs {
		job.RestartSource = nil
		jobs[i].jobWithExecutionRequirements = withExecutionRequirements(job)
	}
	return jobListResponse{Jobs: jobs, NextPageToken: page.NextPageToken}
}
