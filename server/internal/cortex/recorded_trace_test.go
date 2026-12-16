package cortex

import (
	"encoding/json"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/colony-2/c2j/pkg/story/live"
	"github.com/colony-2/c2j/pkg/task"
	"github.com/colony-2/jobdb/pkg/jobdb"
	"github.com/gorilla/mux"
	"github.com/stretchr/testify/require"
)

func TestRecordedConfigurationFromSelectedAttempt(t *testing.T) {
	const diagnostics = `{"revision":"base-a","values":{"feature.unfamiliar":{"n":9007199254740993},"nullable":null,"_c2j_hidden":"omit","git-profile-ro":"omit"},"missing":["cache.mode"]}`
	activity := func(version, configuration string) *jobdb.ExecutionSnapshot {
		return &jobdb.ExecutionSnapshot{Data: json.RawMessage(`{"v":` + version + `,"kind":"activity_output","payload":{"configuration":` + configuration + `}}`)}
	}
	engine := &inboxReadEngine{run: jobdb.GetJobRunResponse{Job: jobdb.JobRunSummary{JobType: "recipe"}, Execution: []jobdb.ExecutionHistoryEntry{
		{Ordinal: 2, Record: jobdb.ExecutionRecord{Kind: "task", ID: "work"}},
		{Ordinal: 2, Record: jobdb.ExecutionRecord{Kind: "attempt", ID: "work/attempt:1", Attempt: 1}},
		{Ordinal: 2, Record: jobdb.ExecutionRecord{Kind: "result", ID: "work/attempt:1", ErrorKind: "AppError", Error: json.RawMessage(`{"message":"configuration type mismatch"}`), Output: activity("2", diagnostics)}},
		{Ordinal: 2, Record: jobdb.ExecutionRecord{Kind: "attempt", ID: "work/attempt:2", Attempt: 2}},
		{Ordinal: 2, Record: jobdb.ExecutionRecord{Kind: "result", ID: "work/attempt:2", Output: activity("2", `{"revision":"base-b","values":{"feature.unfamiliar":false}}`)}},
		{Ordinal: 2, Record: jobdb.ExecutionRecord{Kind: "attempt", ID: "work/attempt:3", Attempt: 3}},
		{Ordinal: 2, Record: jobdb.ExecutionRecord{Kind: "result", ID: "work/attempt:3", Output: activity("1", diagnostics)}},
	}}}
	server := &Server{engine: engine}
	req := mux.SetURLVars(httptest.NewRequest("GET", "/", nil), map[string]string{"projectId": "tenant", "jobId": "job"})
	res := httptest.NewRecorder()
	server.handleRecordedTrace(res, req)
	require.Equal(t, 200, res.Code, res.Body.String())
	var trace struct{ Tasks []recordedTask }
	require.NoError(t, json.Unmarshal(res.Body.Bytes(), &trace))
	require.Len(t, trace.Tasks, 3)
	first, second := trace.Tasks[0], trace.Tasks[1]
	require.Equal(t, "failed", first.Status)
	require.NotNil(t, first.Configuration)
	require.JSONEq(t, `{"feature.unfamiliar":{"n":9007199254740993},"nullable":null}`, string(mustMarshalConfiguration(t, first.Configuration.Values)))
	require.Equal(t, []string{"cache.mode"}, first.Configuration.Missing)
	require.NotNil(t, second.Configuration)
	require.Equal(t, "base-b", second.Configuration.Revision)
	require.Equal(t, `false`, string(second.Configuration.Values["feature.unfamiliar"]))
	require.Empty(t, second.Configuration.Missing)
	require.Nil(t, trace.Tasks[2].Configuration)
	for _, invalid := range []string{`[]`, `null`, `{}`, `{"revision":"base","values":{}}`, `{"revision":"base","values":false}`} {
		var row recordedTask
		row.readOutput(activity("2", invalid).Data)
		require.Nil(t, row.Configuration)
	}
}

func mustMarshalConfiguration(t *testing.T, values map[string]json.RawMessage) []byte {
	t.Helper()
	raw, err := json.Marshal(values)
	require.NoError(t, err)
	return raw
}

func TestRecordedTraceCompactAttemptsAndBoundaries(t *testing.T) {
	run := jobdb.GetJobRunResponse{Job: jobdb.JobRunSummary{JobType: "recipe"}}
	base := time.Date(2026, 11, 1, 12, 0, 0, 0, time.UTC)
	record := func(chapter int64, r jobdb.ExecutionRecord) {
		r.At = base.Add(time.Duration(len(run.Execution)) * time.Second)
		run.Execution = append(run.Execution, jobdb.ExecutionHistoryEntry{Ordinal: chapter, Record: r})
	}
	const scope = "root/build"
	const taskID = scope + "/attempt:1/task:build"
	const first = taskID + "/attempt:1"
	record(2, jobdb.ExecutionRecord{Kind: "scope", ID: scope, Descriptor: json.RawMessage(`{"restart":true,"title":"Build"}`)})
	record(2, jobdb.ExecutionRecord{Kind: "task", ID: taskID, Descriptor: json.RawMessage(`{"call":{"task_type":"build","command":{"node":"build/test","op":"nix:github:acme/ops#check"}}}`)})
	record(2, jobdb.ExecutionRecord{Kind: "attempt", ID: first, Attempt: 1})
	record(2, jobdb.ExecutionRecord{Kind: "result", ID: first, ErrorKind: "AppError", Error: json.RawMessage(`{"message":"build failed","code":"failed_build"}`),
		Input:  &jobdb.ExecutionSnapshot{Data: json.RawMessage(`{"input":{"n":9007199254740993},"context":{"invoke_seq":12,"node_path":"build/test"}}`)},
		Output: &jobdb.ExecutionSnapshot{Data: json.RawMessage(`{"v":2,"kind":"activity_output","payload":{"output":{"n":9007199254740993}}}`), Artifacts: []jobdb.ExecutionArtifact{{Key: &jobdb.ArtifactKey{Name: "log"}}}}})
	record(3, jobdb.ExecutionRecord{Kind: "attempt", ID: taskID + "/attempt:2", Attempt: 2})
	record(4, jobdb.ExecutionRecord{Kind: "wait", ID: taskID + "/attempt:2", Input: &jobdb.ExecutionSnapshot{Data: json.RawMessage(`{"retry":true}`)}})
	record(9, jobdb.ExecutionRecord{Kind: "scope", ID: scope, Descriptor: json.RawMessage(`{"restart":true,"title":"Build"}`)})
	record(9, jobdb.ExecutionRecord{Kind: "task", ID: taskID})
	run.Attempts = []jobdb.JobAttempt{{Ordinal: 8, Attempt: 1, Outcome: jobdb.TaskOutcome{Status: "FAILED"}}}

	rows := recordedTasks(run, live.RecordedRestartScopes(run), nil)
	if len(rows) != 3 {
		t.Fatalf("got %d tasks", len(rows))
	}
	a, b, c := rows[0], rows[1], rows[2]
	if a.Started == nil || !a.Started.Equal(base.Add(2*time.Second)) || a.Finished == nil || !a.Finished.Equal(base.Add(3*time.Second)) || b.Started == nil || !b.Started.Equal(base.Add(4*time.Second)) || c.Started != nil {
		t.Fatalf("incorrect per-attempt timing: %+v %+v %+v", a, b, c)
	}
	for _, row := range []*recordedTask{a, b} {
		if row.OpType != "nix:github:acme/ops#check" || len(row.Path) != 2 || row.Path[1] != "test" {
			t.Fatalf("missing recorded op identity on attempt %d: %+v", row.Attempt, row)
		}
	}
	if a.Title != "build" || a.Status != "failed" || a.Error.Message != "build failed" || a.Error.Code != "failed_build" || string(a.Input) != `{"n":9007199254740993}` || string(a.Output) != string(a.Input) || len(a.Artifacts) != 1 || len(a.Path) != 2 || *a.InvokeSeq != 12 {
		t.Fatalf("first recorded attempt: %+v", a)
	}
	if b.Title != "build" || b.Status != "running" || b.Attempt != 2 || b.Finished != nil || string(b.Input) != `{"retry":true}` || b.Scope != scope || *b.Boundary != 2 {
		t.Fatalf("open retry: %+v", b)
	}
	if c.JobAttempt != 2 || c.Status != "pending" || c.Scope != scope || *c.Boundary != 9 {
		t.Fatalf("repeated visit: %+v", c)
	}
}

func TestRecordedCheckpointStatus(t *testing.T) {
	const checkpointType = `{"call":{"task_type":"` + task.RecipeStatusTaskType + `"}}`
	const internalV2 = `{"v":2,"kind":"internal_result","payload":{}`
	const firstText = `scoping baseline repair`
	const firstResult = internalV2 + `,"status":"` + firstText + `"}`
	const changed = `{"value":"` + firstText + `","changed":true}`
	const repeat = `{"value":"` + firstText + `"}`
	const payload = `{"status":"ready","n":9007199254740993}`
	const ordinaryResult = `{"v":2,"kind":"internal_result","payload":` + payload + `,"status":null}`
	run := jobdb.GetJobRunResponse{
		Job:      jobdb.JobRunSummary{JobType: "recipe"},
		Attempts: []jobdb.JobAttempt{{Ordinal: 11, Attempt: 1, Outcome: jobdb.TaskOutcome{Status: "FAILED"}}},
	}
	appendRecord := func(ordinal int64, record jobdb.ExecutionRecord) {
		run.Execution = append(run.Execution, jobdb.ExecutionHistoryEntry{Ordinal: ordinal, Record: record})
	}
	addAttempt := func(ordinal int64, id, descriptor string, attempt int, result string) string {
		if attempt == 1 {
			appendRecord(ordinal, jobdb.ExecutionRecord{Kind: "task", ID: id, Descriptor: json.RawMessage(descriptor)})
			id += "/attempt:1"
		} else {
			id += "/attempt:2"
		}
		appendRecord(ordinal, jobdb.ExecutionRecord{Kind: "attempt", ID: id, Attempt: attempt})
		appendRecord(ordinal, jobdb.ExecutionRecord{Kind: "result", ID: id, Output: &jobdb.ExecutionSnapshot{Data: json.RawMessage(result)}})
		return id
	}
	type expectedRow struct {
		id, checkpoint, output string
		jobAttempt             int
	}
	var want []expectedRow
	add := func(name, descriptor, result, checkpoint, output string) {
		id := addAttempt(10, name, descriptor, 1, result)
		want = append(want, expectedRow{id, checkpoint, output, 1})
	}
	add("first", checkpointType, firstResult, changed, `{}`)
	add("ordinary", `{"call":{"task_type":"review"}}`, ordinaryResult, "", payload)
	add("same-label", `{"call":{"site":"c2j-recipe-status"}}`, ordinaryResult, "", payload)
	add("missing", checkpointType, internalV2+`}`, "", `{}`)
	add("blank", checkpointType, internalV2+`,"status":" \t "}`, "", `{}`)
	add("number", checkpointType, internalV2+`,"status":3}`, "", `{}`)
	add("structured", checkpointType, internalV2+`,"status":{"value":null}}`, "", `{}`)
	add("older", checkpointType, `{"v":1,"kind":"internal_result","payload":{},"status":null}`, "", `{}`)
	add("other-kind", checkpointType, `{"v":2,"kind":"activity_output","payload":{"output":{}},"status":null}`, "", `{}`)
	add("repeat", checkpointType, internalV2+`,"status":"  `+firstText+`\t"}`, repeat, `{}`)
	retry := addAttempt(10, "repeat", checkpointType, 2, firstResult)
	want = append(want, expectedRow{retry, repeat, `{}`, 1})
	add("change", checkpointType, internalV2+`,"status":"verifying candidate"}`, `{"value":"verifying candidate","changed":true}`, `{}`)
	add("return", checkpointType, firstResult, changed, `{}`)
	add("clear", checkpointType, internalV2+`,"status":null}`, `{"value":null}`, `{}`)
	add("return-after-clear", checkpointType, firstResult, changed, `{}`)
	nextAttempt := addAttempt(12, "first", checkpointType, 1, firstResult)
	want = append(want, expectedRow{nextAttempt, changed, `{}`, 2})

	server := &Server{engine: &inboxReadEngine{run: run}}
	request := mux.SetURLVars(httptest.NewRequest("GET", "/", nil), map[string]string{"projectId": "tenant", "jobId": "job"})
	response := httptest.NewRecorder()
	server.handleRecordedTrace(response, request)
	require.Equal(t, 200, response.Code, response.Body.String())
	var trace struct {
		Tasks []struct {
			ID               string
			Status           string
			JobAttempt       int             `json:"job_attempt"`
			CheckpointStatus json.RawMessage `json:"checkpoint_status"`
			Output           json.RawMessage
		}
	}
	require.NoError(t, json.Unmarshal(response.Body.Bytes(), &trace))
	require.Len(t, trace.Tasks, len(want))
	for index, expected := range want {
		row := trace.Tasks[index]
		require.Equal(t, expected.id, row.ID)
		require.Equal(t, expected.jobAttempt, row.JobAttempt, row.ID)
		require.Equal(t, "succeeded", row.Status, row.ID)
		require.Equal(t, expected.output, string(row.Output), row.ID)
		require.Equal(t, expected.checkpoint, string(row.CheckpointStatus), row.ID)
	}
}

func TestRecordedReadsWithoutStoryService(t *testing.T) {
	engine := &inboxReadEngine{run: jobdb.GetJobRunResponse{Job: jobdb.JobRunSummary{JobType: "recipe"}}}
	server := &Server{engine: engine}
	req := mux.SetURLVars(httptest.NewRequest("GET", "/", nil), map[string]string{"projectId": "tenant", "jobId": "job"})
	points := httptest.NewRecorder()
	server.handleRestartPoints(points, req)
	var scopes []struct{ Title string }
	if points.Code != 200 || json.Unmarshal(points.Body.Bytes(), &scopes) != nil || len(scopes) != 1 || scopes[0].Title != "Job submission" {
		t.Fatalf("restart points: %v", points.Body)
	}
	if engine.request.JobKey.JobId != "job" || engine.request.JobKey.TenantId != "tenant" || engine.request.IncludeInputs || engine.request.IncludeOutputs {
		t.Fatalf("points request: %+v", engine.request)
	}
	trace := httptest.NewRecorder()
	server.handleRecordedTrace(trace, req)
	if trace.Code != 200 || !engine.request.IncludeInputs || !engine.request.IncludeOutputs || !engine.request.IncludeArtifacts {
		t.Fatalf("task request: %+v", engine.request)
	}
}

func TestRecordedMetricsFromResultEnvelopes(t *testing.T) {
	const reports = `{"runtime":{"status":"valid","report":{"version":1,"mutations":[{"name":"c2j_task_duration_seconds","kind":"histogram","number_type":"float64","op":"observe","value":1.25}]}},"producer":{"status":"valid","report":{"version":1,"mutations":[{"name":"tokens","kind":"counter","number_type":"int64","op":"add","value":9007199254740993}]}}}`
	for _, kind := range []string{"internal_result", "activity_output"} {
		payload := `{"metrics":"business value"}`
		if kind == "activity_output" {
			payload = `{"output":` + payload + `}`
		}
		raw := json.RawMessage(`{"v":2,"kind":"` + kind + `","payload":` + payload + `,"metrics":` + reports + `}`)
		physical := jobdb.GetJobRunResponse{Attempts: []jobdb.JobAttempt{{Tasks: []jobdb.TaskRun{{Attempts: []jobdb.TaskAttempt{{Output: &jobdb.TaskIO{Data: raw}}}}}}}}
		logical := jobdb.GetJobRunResponse{Execution: []jobdb.ExecutionHistoryEntry{
			{Record: jobdb.ExecutionRecord{Kind: "task", ID: "work"}},
			{Record: jobdb.ExecutionRecord{Kind: "attempt", ID: "work/attempt:1", Attempt: 1}},
			{Record: jobdb.ExecutionRecord{Kind: "result", ID: "work/attempt:1", Output: &jobdb.ExecutionSnapshot{Data: raw}}},
		}}
		for _, history := range []jobdb.GetJobRunResponse{physical, logical} {
			row := recordedTasks(history, nil, nil)[0]
			if string(row.Output) != `{"metrics":"business value"}` || row.Metrics == nil {
				t.Fatalf("unexpected %s output or metrics: %+v", kind, row)
			}
			producer := row.Metrics.Producer.Report.Mutations[0]
			if producer.Value != int64(9007199254740993) || row.Metrics.Runtime.Report.Mutations[0].Value != 1.25 {
				t.Fatalf("lost metric precision: %+v", row.Metrics)
			}
		}
	}
	for _, raw := range []string{`{"metrics":{"runtime":{"status":"valid"}}}`, `{"v":1,"kind":"internal_result","metrics":` + reports + `}`} {
		var row recordedTask
		row.readOutput(json.RawMessage(raw))
		if row.Metrics != nil {
			t.Fatalf("interpreted uninstrumented output as metrics: %s", raw)
		}
	}
}

func TestRecordedPhysicalTaskTimes(t *testing.T) {
	start := time.Date(2026, 11, 1, 12, 0, 0, 0, time.UTC)
	end := start.Add(time.Second)
	run := jobdb.GetJobRunResponse{Attempts: []jobdb.JobAttempt{{Tasks: []jobdb.TaskRun{{Attempts: []jobdb.TaskAttempt{
		{Ordinal: 3, CreatedAt: end.Add(time.Second), Outcome: jobdb.TaskOutcome{Status: jobdb.TaskOutcomeStatusSucceeded}},
		{Ordinal: 4, State: jobdb.TaskAttemptStateReady},
	}}}}}}
	rows := recordedTasks(run, nil, map[int64]taskTimes{3: {started: &start, finished: &end}})
	if len(rows) != 2 || rows[0].Started != &start || rows[0].Finished != &end || rows[1].Started != nil || rows[1].Finished != nil {
		t.Fatalf("unexpected physical task times: %+v", rows)
	}
}
