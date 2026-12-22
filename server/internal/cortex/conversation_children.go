package cortex

import (
	"cmp"
	"context"
	"crypto/sha256"
	"encoding/json"
	"slices"
	"strings"
	"time"

	"github.com/colony-2/c2j/pkg/jobcontext"
	"github.com/colony-2/c2j/pkg/task"
	"github.com/colony-2/jobdb/pkg/jobdb"
)

type childMessage struct {
	ID         string       `json:"id"`
	Ordinal    int64        `json:"ordinal"`
	At         time.Time    `json:"at,omitzero"`
	Kind       string       `json:"kind"`
	JobID      string       `json:"job_id"`
	Title      string       `json:"title"`
	State      string       `json:"state,omitempty"`
	Result     *childResult `json:"result,omitempty"`
	Completion bool         `json:"completion,omitempty"`
}

type childResult struct {
	Type    string `json:"type,omitempty"`
	Message string `json:"message,omitempty"`
}

const childWaitOutcomeNotRecorded = "OUTCOME_NOT_RECORDED"

type childActivity struct {
	Messages   []childMessage `json:"messages"`
	Incomplete bool           `json:"incomplete,omitempty"`
}

func childActivityHash(activity *childActivity) [sha256.Size]byte {
	raw, _ := json.Marshal(activity)
	return sha256.Sum256(raw)
}

func (t *threadObservation) childActivity(ctx context.Context, messages []childMessage) *childActivity {
	if len(messages) == 0 {
		return nil
	}
	if t.stream {
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(ctx, 15*time.Second)
		defer cancel()
	}
	result := &childActivity{Messages: []childMessage{}}
	page, err := t.reader.ListJobs(ctx, jobdb.ListJobsRequest{
		TenantIds: []string{t.key.TenantId}, ParentJobIDs: []string{t.key.JobId},
		Stores: []jobdb.JobStore{jobdb.JobStoreActive, jobdb.JobStoreArchived}, IncludeHidden: true,
		PageSize: jobdb.MaxListJobsPageSize,
	})
	if err != nil {
		result.Incomplete = true
		return result
	}
	result.Incomplete = len(page.Jobs) >= jobdb.MaxListJobsPageSize || page.NextPageToken != ""
	matched := make(map[string]jobdb.JobSummary, len(page.Jobs))
	for _, child := range page.Jobs {
		if child.JobKey.TenantId == t.key.TenantId && child.ParentJobID == t.key.JobId && child.JobKey.JobId != "" && child.JobKey != t.key {
			matched[child.JobKey.JobId] = child
		}
	}
	for _, message := range messages {
		child, ok := matched[message.JobID]
		if !ok {
			continue
		}
		message.Title = projectTreeNode(child).Title
		if message.Title == "" {
			message.Title = message.JobID
		}
		if message.Kind == "result" && message.Result == nil && (child.CompletionStatus != "" || child.CompletionDetail != "") {
			message.Result = &childResult{Type: child.CompletionStatus, Message: child.CompletionDetail}
			message.Completion = true
		}
		result.Messages = append(result.Messages, message)
	}
	return result
}

type recordedChild struct {
	TenantID string `json:"tenant_id"`
	Terminal *bool  `json:"terminal"`
	Result   struct {
		Job string `json:"job"`
	} `json:"result"`
	Outputs struct {
		Status json.RawMessage `json:"status"`
	} `json:"outputs"`
	Status  string `json:"status"`
	Failure string `json:"failure_message"`
	Error   string `json:"error"`
}

type childHistory struct {
	key       jobdb.JobKey
	messages  []childMessage
	positions map[string]int
}

func (h *childHistory) add(identity string, message childMessage) {
	if message.JobID == "" {
		return
	}
	id, _ := json.Marshal([3]string{message.Kind, identity, message.JobID})
	message.ID = string(id)
	if position, exists := h.positions[message.ID]; exists {
		if message.Kind == "wait" {
			h.messages[position].State = message.State
		}
		return
	}
	h.positions[message.ID] = len(h.messages)
	h.messages = append(h.messages, message)
}

func (h *childHistory) addWait(wait jobdb.DependencyWaitInfo, ordinal int64) {
	if wait.JobKey != h.key || wait.WaitID == "" {
		return
	}
	for _, dependency := range wait.Dependencies {
		state := dependency.State
		if state == "" || (state == jobdb.DependencyPending && wait.State != jobdb.DependencyPending) {
			state = wait.State
		}
		h.add(wait.WaitID, childMessage{Ordinal: ordinal, Kind: "wait", JobID: dependency.Target.JobID, State: string(state)})
	}
}

func (h *childHistory) addOutput(taskType, identity string, ordinal int64, at time.Time, raw json.RawMessage, failed bool) {
	var envelope task.OutputEnvelope
	if json.Unmarshal(raw, &envelope) != nil || (envelope.Version != 1 && envelope.Version != task.OutputEnvelopeVersion) || envelope.Kind != task.OutputKindActivityInvocationOutput {
		return
	}
	var payload struct {
		Output json.RawMessage               `json:"output"`
		Jobs   jobcontext.StartedJobsContext `json:"jobs"`
	}
	if envelope.DecodePayload(&payload) != nil {
		return
	}
	for _, started := range payload.Jobs.Items {
		if started.TenantID == h.key.TenantId && started.ParentInvocationHash != "" {
			h.add(identity, childMessage{Ordinal: ordinal, At: at, Kind: "submission", JobID: started.JobID})
		}
	}
	if failed {
		return
	}
	addResult := func(child recordedChild, inspected bool) {
		if child.TenantID != "" && child.TenantID != h.key.TenantId {
			return
		}
		var fields childResult
		_ = json.Unmarshal(child.Outputs.Status, &fields)
		if fields == (childResult{}) && inspected && child.Status != "" {
			message := child.Failure
			if message == "" {
				message = child.Error
			}
			fields = childResult{Type: child.Status, Message: message}
		}
		var result *childResult
		if fields != (childResult{}) {
			result = &fields
		}
		h.add(identity, childMessage{Ordinal: ordinal, At: at, Kind: "result", JobID: child.Result.Job, Result: result})
	}
	switch taskType {
	case "recipe.get_result:get", "recipe.await_result:wait_and_get", "recipe.run_and_get_result:finish", "recipe.await_result_soft:inspect",
		"recipe.run_and_get_result:await_replacement", "recipe.await_result:await_replacement", "recipe.await_result_soft:await_replacement":
		var child recordedChild
		if json.Unmarshal(payload.Output, &child) == nil {
			if taskType == "recipe.await_result_soft:inspect" && child.Terminal != nil && !*child.Terminal {
				return
			}
			addResult(child, strings.HasPrefix(taskType, "recipe.await_result_soft:"))
		}
	case "recipe.child_group.run_and_get_result:collect":
		var set struct {
			Children []recordedChild `json:"children"`
		}
		if json.Unmarshal(payload.Output, &set) == nil {
			for _, child := range set.Children {
				addResult(child, true)
			}
		}
	}
}

func recordedChildMessages(run *jobdb.GetJobRunResponse, nextOrdinal int64, prior *threadCursor) []childMessage {
	history := childHistory{key: run.Job.JobKey, positions: make(map[string]int)}
	taskTypes := make(map[string]string)
	for _, event := range run.Execution {
		record := event.Record
		switch record.Kind {
		case "task":
			var descriptor struct {
				Call struct {
					TaskType string `json:"task_type"`
				} `json:"call"`
			}
			if json.Unmarshal(record.Descriptor, &descriptor) == nil {
				taskTypes[record.ID] = descriptor.Call.TaskType
			}
		case "dispatch":
			taskTypes[record.ID] = record.ExecutionTaskType
		case "dependency_binding":
			var wait jobdb.DependencyWaitInfo
			if json.Unmarshal(record.Payload, &wait) == nil && wait.WaitID == record.ID {
				history.addWait(wait, event.Ordinal)
			}
		case "result":
			if record.Output == nil {
				continue
			}
			taskType := taskTypes[record.ID]
			if attempt := strings.LastIndex(record.ID, "/attempt:"); taskType == "" && attempt >= 0 {
				taskType = taskTypes[record.ID[:attempt]]
			}
			history.addOutput(taskType, record.ID, event.Ordinal, record.At, record.Output.Data, record.ErrorKind != "")
		}
	}
	for _, attempt := range run.Attempts {
		for _, taskRun := range attempt.Tasks {
			for _, invocation := range taskRun.Attempts {
				if invocation.Output != nil {
					history.addOutput(taskRun.TaskType, taskRun.TaskRunID+":"+invocation.InputHash, invocation.Ordinal, invocation.CreatedAt, invocation.Output.Data, invocation.State != jobdb.TaskAttemptStateSucceeded)
				}
			}
		}
	}
	if wait := run.Job.BlockingWait; wait != nil && wait.State == jobdb.DependencyPending {
		history.addWait(*wait, nextOrdinal)
	}
	if prior != nil {
		for _, message := range prior.children {
			if message.Kind != "wait" {
				continue
			}
			if position, exists := history.positions[message.ID]; exists {
				history.messages[position].Ordinal = message.Ordinal
			} else if run.Job.BlockingWait == nil {
				if run.Job.ArchivedAt != nil && (message.State == string(jobdb.DependencyPending) || message.State == childWaitOutcomeNotRecorded) {
					message.State = childWaitOutcomeNotRecorded
					history.messages = append(history.messages, message)
				} else if run.Job.ArchivedAt == nil && message.State == string(jobdb.DependencyPending) {
					history.messages = append(history.messages, message)
				}
			}
		}
	}
	submittedChildren := make(map[string]bool)
	for _, message := range history.messages {
		if message.Kind == "submission" {
			submittedChildren[message.JobID] = true
		}
	}
	history.messages = slices.DeleteFunc(history.messages, func(message childMessage) bool {
		return !submittedChildren[message.JobID]
	})
	slices.SortStableFunc(history.messages, func(first, second childMessage) int {
		return cmp.Compare(first.Ordinal, second.Ordinal)
	})
	return history.messages
}

func (activity jobWithExecutionRequirements) withoutChildDependencies(messages []childMessage) jobWithExecutionRequirements {
	childTargets := make(map[string]bool)
	for _, message := range messages {
		if message.Kind == "submission" {
			childTargets[message.JobID] = true
		}
	}
	if len(childTargets) == 0 {
		return activity
	}
	activity.WaitFor = slices.DeleteFunc(slices.Clone(activity.WaitFor), func(id string) bool { return childTargets[id] })
	if activity.BlockingWait != nil {
		wait := *activity.BlockingWait
		wait.Dependencies = slices.DeleteFunc(slices.Clone(wait.Dependencies), func(dependency jobdb.DependencyResolution) bool {
			return childTargets[dependency.Target.JobID]
		})
		activity.BlockingWait = &wait
	}
	return activity
}
