package cortex

import (
	"context"
	"encoding/json"
	"testing"

	"github.com/colony-2/c2j/pkg/input"
	"github.com/colony-2/c2j/pkg/jobinspect"
	"github.com/colony-2/jobdb/pkg/jobdb"
	"github.com/stretchr/testify/require"
)

func TestWorkspaceDiffReviewPoint(t *testing.T) {
	key := jobdb.JobKey{TenantId: "tenant", JobId: "job"}
	const prefix = `/scope:"$job"#1/attempt:2`
	const generate = prefix + `/task:"generate"#1`
	const collection = prefix + `/task:"collect"#1`
	const generationAttempt = generate + `/attempt:3`
	const collectionAttempt = collection + `/attempt:1`
	event := func(ordinal int64, kind, id string) jobdb.ExecutionHistoryEntry {
		return jobdb.ExecutionHistoryEntry{Ordinal: ordinal, Record: jobdb.ExecutionRecord{Kind: kind, ID: id, Version: jobdb.ExecutionPatternVersion}}
	}
	result := event(10, "result", generationAttempt)
	result.Record.Output = &jobdb.ExecutionSnapshot{Data: json.RawMessage(`{"v":2,"kind":"activity_output","payload":{"workspace_after":{"scope_id":"detached","repository":"example.test/detached","base_commit":"base","head_commit":"earlier"}}}`)}
	wait := event(20, "wait", collectionAttempt)
	wait.Record.Input = &jobdb.ExecutionSnapshot{Data: json.RawMessage(`{"context":{"base_repo":"example.test/main","workspace":{"scope_id":"main"}}}`)}
	genOrdinal := result.Ordinal
	entry := input.JobInputStoryEntry{Kind: "review", Locator: input.HistoryLocator{
		InvocationID: generationAttempt, GenerationOrdinal: &genOrdinal, JobAttempt: 2, TaskAttempt: 3,
		CollectionOrdinals: []int64{wait.Ordinal, wait.Ordinal + 1}, CollectionInvocationIDs: []string{collection},
	}}
	run := jobdb.GetJobRunResponse{Job: jobdb.JobRunSummary{JobKey: key}, Execution: []jobdb.ExecutionHistoryEntry{
		event(1, "task", generate), event(8, "attempt", generationAttempt), result,
		event(15, "task", collection), wait, event(21, "result", collectionAttempt),
	}}
	assertUnavailable := func(t *testing.T, run jobdb.GetJobRunResponse, entry input.JobInputStoryEntry) {
		t.Helper()
		_, err := recordedReviewDiffPoint(key, run, entry)
		var diagnostic *jobinspect.WorkspaceDiffError
		require.ErrorAs(t, err, &diagnostic)
		require.Equal(t, "review_diff_unavailable", diagnostic.Code)
	}
	t.Run("uses generation even when collection has a different workspace", func(t *testing.T) {
		point, err := recordedReviewDiffPoint(key, run, entry)
		require.NoError(t, err)
		require.Equal(t, generate, *point.Task)
		require.Equal(t, 3, *point.Attempt)
		require.Equal(t, "after", *point.Boundary)
		require.Equal(t, "detached", *point.Workspace)
		observed := point.workspace
		require.True(t, reviewWorkspaceMatches(point.workspace, &observed))
		observed.HeadCommit = "later"
		require.False(t, reviewWorkspaceMatches(point.workspace, &observed))
	})
	t.Run("never substitutes collection if generation is not representable", func(t *testing.T) {
		wrong := entry
		wrong.Locator.JobAttempt++
		assertUnavailable(t, run, wrong)
		wrong = entry
		wrong.Locator.TaskAttempt++
		assertUnavailable(t, run, wrong)
		missing := run
		missing.Execution = append([]jobdb.ExecutionHistoryEntry(nil), run.Execution...)
		missing.Execution[2].Record.Output = nil
		assertUnavailable(t, missing, entry)
	})
	t.Run("collection only selects its first native wait", func(t *testing.T) {
		collectionOnly := entry
		collectionOnly.Locator.GenerationOrdinal = nil
		point, err := recordedReviewDiffPoint(key, run, collectionOnly)
		require.NoError(t, err)
		require.Equal(t, collection, *point.Task)
		require.Equal(t, 1, *point.Attempt)
		require.Equal(t, "before", *point.Boundary)
		require.Equal(t, "main", *point.Workspace)
		ambiguous := run
		ambiguous.Execution = append(append([]jobdb.ExecutionHistoryEntry(nil), run.Execution...), event(22, "wait", collectionAttempt))
		assertUnavailable(t, ambiguous, collectionOnly)
		ambiguous.Execution[len(ambiguous.Execution)-1] = event(19, "attempt", collectionAttempt)
		assertUnavailable(t, ambiguous, collectionOnly)
		collectionOnly.Diagnostics = []input.HistoryDiagnostic{{Code: "ambiguous_lineage"}}
		assertUnavailable(t, run, collectionOnly)
	})
}

type reviewDiffRecordReader struct {
	input.HistoryReader
	run jobdb.GetJobRunResponse
}

func (reader reviewDiffRecordReader) GetJobRun(context.Context, jobdb.GetJobRunRequest) (jobdb.GetJobRunResponse, error) {
	return reader.run, nil
}

func TestWorkspaceDiffReviewPointRejectsOmittedFirstWait(t *testing.T) {
	key := jobdb.JobKey{TenantId: "tenant", JobId: "job"}
	const collection = `/scope:"$job"#1/attempt:1/task:"collect"#1`
	reader := reviewDiffRecordReader{run: jobdb.GetJobRunResponse{
		Job: jobdb.JobRunSummary{JobKey: key},
		Execution: []jobdb.ExecutionHistoryEntry{
			{Ordinal: 1, Record: jobdb.ExecutionRecord{Kind: "task", ID: collection, Version: jobdb.ExecutionPatternVersion,
				Descriptor: json.RawMessage(`{"call":{"task_type":"input:collect_user_input"}}`)}},
			{Ordinal: 2, Record: jobdb.ExecutionRecord{Kind: "wait", ID: collection + "/attempt:1", Attempt: 1, Version: jobdb.ExecutionPatternVersion,
				Input: &jobdb.ExecutionSnapshot{Data: json.RawMessage(`{"context":{"base_repo":"example.test/main","persist_hash":"earlier","workspace":{"scope_id":"main"}}}`)}}},
			{Ordinal: 3, Record: jobdb.ExecutionRecord{Kind: "wait", ID: collection + "/attempt:2", Attempt: 2, Version: jobdb.ExecutionPatternVersion,
				Input: &jobdb.ExecutionSnapshot{Data: json.RawMessage(`{"context":{"base_repo":"example.test/main","persist_hash":"later","workspace":{"scope_id":"main"}},"input":{"kind":"review","request_id":"review"}}`)}}},
		},
	}}
	project := func(reader reviewDiffRecordReader) input.JobInputStoryEntry {
		t.Helper()
		history, err := input.NewHistoryService(input.HistoryConfig{Reader: reader})
		require.NoError(t, err)
		page, err := history.ListJobInputStory(t.Context(), input.ListJobInputStoryRequest{TenantID: key.TenantId, JobID: key.JobId})
		require.NoError(t, err)
		require.Len(t, page.Entries, 1)
		entry := page.Entries[0]
		require.Nil(t, entry.Locator.GenerationOrdinal)
		require.Equal(t, []string{collection}, entry.Locator.CollectionInvocationIDs)
		return entry
	}
	entry := project(reader)
	require.Equal(t, []int64{3}, entry.Locator.CollectionOrdinals)
	point, err := recordedReviewDiffPoint(key, reader.run, entry)
	var diagnostic *jobinspect.WorkspaceDiffError
	require.ErrorAs(t, err, &diagnostic, "unexpected workspace head %q", point.workspace.HeadCommit)
	require.Equal(t, "review_diff_unavailable", diagnostic.Code)

	reader.run.Execution[1].Record.Input = &jobdb.ExecutionSnapshot{Data: json.RawMessage(`{"context":{"base_repo":"example.test/main","persist_hash":"earlier","workspace":{"scope_id":"main"}},"input":{"kind":"review","request_id":"review"}}`)}
	entry = project(reader)
	require.Equal(t, []int64{2, 3}, entry.Locator.CollectionOrdinals)
	point, err = recordedReviewDiffPoint(key, reader.run, entry)
	require.NoError(t, err)
	require.Equal(t, 1, *point.Attempt)
	require.Equal(t, "earlier", point.workspace.HeadCommit)
}
