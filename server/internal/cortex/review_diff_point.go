package cortex

import (
	"context"
	"encoding/json"
	"errors"
	"slices"
	"strconv"
	"strings"

	"github.com/colony-2/c2j/pkg/git/gitstate"
	"github.com/colony-2/c2j/pkg/input"
	"github.com/colony-2/c2j/pkg/jobinspect"
	coretask "github.com/colony-2/c2j/pkg/task"
	"github.com/colony-2/jobdb/pkg/jobdb"
)

type reviewDiffSelection struct {
	Entry   string `json:"entry_id,omitempty"`
	Request string `json:"request_id,omitempty"`
}

type reviewDiffPoint struct {
	jobinspect.WorkspaceDiffRequest
	workspace coretask.WorkspaceState
	history   *reviewDiffHistory
}

type reviewDiffHistory struct {
	key      jobdb.JobKey
	chapters []jobdb.Chapter
}

type reviewDiffHistoryKey struct{}

type reviewDiffRuntime struct{ jobdb.WorkflowRuntime }

func (runtime reviewDiffRuntime) ListChapters(ctx context.Context, request jobdb.ListChaptersRequest) ([]jobdb.Chapter, error) {
	history, _ := ctx.Value(reviewDiffHistoryKey{}).(*reviewDiffHistory)
	if history != nil && request == (jobdb.ListChaptersRequest{JobKey: history.key}) {
		return slices.Clone(history.chapters), nil
	}
	return runtime.WorkflowRuntime.ListChapters(ctx, request)
}

func reviewDiffUnavailable(detail string) *jobinspect.WorkspaceDiffError {
	return jobinspect.WorkspaceDiffDiagnostic("review_diff_unavailable", detail, nil)
}

func (s *Server) reviewDiffPoint(ctx context.Context, key jobdb.JobKey, selected reviewDiffSelection) (reviewDiffPoint, error) {
	var request reviewDiffPoint
	if s.history == nil {
		return request, reviewDiffUnavailable("Retained input history is unavailable.")
	}
	if err := s.checkProducerVisibility(ctx, key); err != nil {
		return request, err
	}
	history := &reviewDiffHistory{key: key}
	inventory := &conversationInventory{key: key, reviewDiff: history}
	ctx = context.WithValue(ctx, inventoryContextKey{}, inventory)
	query := input.ListJobInputStoryRequest{TenantID: key.TenantId, JobID: key.JobId, PageSize: 500}
	var match *input.JobInputStoryEntry
	for {
		page, err := s.history.ListJobInputStory(ctx, query)
		if err != nil {
			if errors.Is(err, input.ErrHistoryUnsupported) {
				return request, reviewDiffUnavailable("The review's retained input history uses an unsupported format.")
			}
			return request, err
		}
		for _, entry := range page.Entries {
			if selected.Entry != "" && selected.Entry != entry.EntryID || selected.Request != "" && selected.Request != entry.RequestID {
				continue
			}
			if match != nil {
				return request, reviewDiffUnavailable("The selected request matches more than one recorded occurrence.")
			}
			match = &entry
		}
		if page.NextPageToken == "" || selected.Entry != "" && match != nil {
			break
		}
		query.PageToken = page.NextPageToken
	}
	if match == nil || inventory.run == nil || len(history.chapters) == 0 {
		return request, reviewDiffUnavailable("The selected review could not be located in retained execution history.")
	}
	point, err := recordedReviewDiffPoint(key, *inventory.run, *match)
	point.history = history
	return point, err
}

func recordedReviewDiffPoint(key jobdb.JobKey, run jobdb.GetJobRunResponse, entry input.JobInputStoryEntry) (reviewDiffPoint, error) {
	request := reviewDiffPoint{WorkspaceDiffRequest: jobinspect.WorkspaceDiffRequest{JobID: key.JobId}}
	if run.Job.JobKey != key {
		return request, reviewDiffUnavailable("Retained execution belongs to a different job.")
	}
	var presentation struct{ Type string }
	_ = json.Unmarshal(entry.FormFields["presentation"], &presentation)
	if entry.Kind != "review" && presentation.Type != "review/v2" {
		return request, reviewDiffUnavailable("The selected occurrence is not a review.")
	}
	locator := entry.Locator
	var ordinal int64
	var collectionID string
	kind, boundary := "result", "after"
	if locator.GenerationOrdinal != nil {
		ordinal = *locator.GenerationOrdinal
	} else {
		if len(locator.CollectionOrdinals) == 0 || len(locator.CollectionInvocationIDs) != 1 ||
			slices.ContainsFunc(entry.Diagnostics, func(diagnostic input.HistoryDiagnostic) bool {
				return diagnostic.Code == "ambiguous_lineage" || diagnostic.Code == "frozen_form_mismatch"
			}) {
			return request, reviewDiffUnavailable("No unambiguous form generation or first collection wait was recorded.")
		}
		collectionID = locator.CollectionInvocationIDs[0]
		ordinal, kind, boundary = locator.CollectionOrdinals[0], "wait", "before"
	}
	var record *jobdb.ExecutionRecord
	for _, event := range run.Execution {
		if event.Ordinal > ordinal || event.Record.Kind != kind {
			continue
		}
		candidate := event.Record
		attemptParent, _, hasAttempt := splitReviewAttempt(candidate.ID)
		if kind == "wait" {
			if attemptParent != collectionID && candidate.ID != collectionID {
				continue
			}
			if event.Ordinal < ordinal {
				return request, reviewDiffUnavailable("The review locator omits the first retained collection wait.")
			}
		} else if event.Ordinal != ordinal || candidate.ID != locator.InvocationID {
			continue
		}
		if !hasAttempt || candidate.Version != jobdb.ExecutionPatternVersion {
			return request, reviewDiffUnavailable("The selected review's native boundary could not be mapped.")
		}
		if record != nil {
			return request, reviewDiffUnavailable("More than one native boundary matches the selected review.")
		}
		record = &candidate
	}
	if record == nil || record.ErrorKind != "" {
		return request, reviewDiffUnavailable("The selected review's native boundary was not recorded.")
	}
	nativeID, attempt, _ := splitReviewAttempt(record.ID)
	if record.Attempt != 0 && record.Attempt != attempt || locator.GenerationOrdinal != nil && locator.TaskAttempt != 0 && locator.TaskAttempt != attempt {
		return request, reviewDiffUnavailable("The recorded attempts disagree.")
	}
	if kind == "result" && locator.JobAttempt != 0 && !strings.HasPrefix(record.ID, `/scope:"$job"#1/attempt:`+strconv.Itoa(locator.JobAttempt)+"/") {
		return request, reviewDiffUnavailable("The recorded job attempt does not match the review.")
	}
	var nativeKind string
	var declarations, boundaries, starts, waits, results int
	var distinctStart bool
	for index, event := range run.Execution {
		switch {
		case event.Record.ID == nativeID && (event.Record.Kind == "task" || event.Record.Kind == "scope"):
			nativeKind = event.Record.Kind
			declarations++
		case event.Record.ID == record.ID:
			if event.Record.Kind == kind {
				boundaries++
			}
			if event.Record.Kind == "wait" {
				waits++
			}
			if event.Record.Kind == "attempt" {
				starts++
				distinctStart = event.Ordinal != ordinal || index+1 == len(run.Execution) ||
					run.Execution[index+1].Record.Kind != "wait" || run.Execution[index+1].Record.ID != record.ID
			}
			if event.Record.Kind == "result" {
				results++
			}
		}
	}
	if declarations != 1 || boundaries != 1 || results > 1 || kind == "wait" && (nativeKind != "task" || waits != 1 || starts > 1 || distinctStart) {
		return request, reviewDiffUnavailable("The native selector does not identify one recorded boundary.")
	}
	workspace := recordedReviewWorkspace(*record, boundary)
	if workspace.ScopeID == "" || workspace.Repository == "" {
		return request, reviewDiffUnavailable("No active workspace was recorded at the review boundary.")
	}
	request.Attempt, request.Boundary, request.Workspace = &attempt, &boundary, &workspace.ScopeID
	request.workspace = workspace
	if nativeKind == "scope" {
		request.Scope = &nativeID
	} else {
		request.Task = &nativeID
	}
	return request, request.Validate()
}

func splitReviewAttempt(id string) (string, int, bool) {
	const separator = "/attempt:"
	index := strings.LastIndex(id, separator)
	if index < 1 {
		return "", 0, false
	}
	suffix := id[index+len(separator):]
	attempt, err := strconv.Atoi(suffix)
	return id[:index], attempt, err == nil && attempt > 0 && suffix == strconv.Itoa(attempt)
}

func recordedReviewWorkspace(record jobdb.ExecutionRecord, boundary string) coretask.WorkspaceState {
	if boundary == "after" {
		if record.Output == nil {
			return coretask.WorkspaceState{}
		}
		var saved struct {
			After coretask.WorkspaceState `json:"workspace_after"`
		}
		var envelope struct {
			Payload json.RawMessage `json:"payload"`
		}
		raw := record.Output.Data
		if json.Unmarshal(raw, &envelope) == nil && len(envelope.Payload) > 0 {
			raw = envelope.Payload
		}
		if json.Unmarshal(raw, &saved) == nil {
			return saved.After
		}
		return coretask.WorkspaceState{}
	}
	if record.Input != nil {
		var incoming struct {
			Context gitstate.GlobalGitTaskContext `json:"context"`
		}
		if json.Unmarshal(record.Input.Data, &incoming) == nil && incoming.Context.Workspace != nil {
			git := incoming.Context
			base := git.ResolvedBaseHash
			if base == "" {
				base = git.ParentHash
			}
			return coretask.WorkspaceState{
				Repository: git.BaseRepo, Cell: git.GetWorkspaceCellName(), ScopeID: git.Workspace.ScopeID,
				BaseCommit: base, HeadCommit: git.PersistHash, EmptyBase: git.Workspace.HasEmptyBase(git.ResolvedBaseHash, git.ParentHash),
			}
		}
	}
	return coretask.WorkspaceState{}
}

func reviewWorkspaceMatches(expected coretask.WorkspaceState, observed *coretask.WorkspaceState) bool {
	return observed != nil && expected.ScopeID == observed.ScopeID && expected.Repository == observed.Repository &&
		expected.Cell == observed.Cell && expected.BaseCommit == observed.BaseCommit && expected.HeadCommit == observed.HeadCommit &&
		expected.EmptyBase == observed.EmptyBase
}
