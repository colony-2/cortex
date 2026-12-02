package cortex

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"github.com/colony-2/colony2/server/internal/testjobdb"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/colony-2/c2j/pkg/joblabel"
	"github.com/colony-2/jobdb/pkg/jobdb"
	jobworkflow "github.com/colony-2/jobdb/pkg/workflow"
	"github.com/gorilla/mux"
)

type inputStreamEngine struct {
	jobworkflow.Engine
	snapshots chan []jobdb.JobSummary
	requests  chan jobdb.ListJobsRequest
	failAt    int
	calls     int
}

func (e *inputStreamEngine) ListJobs(ctx context.Context, req jobdb.ListJobsRequest) (jobdb.ListJobsResponse, error) {
	e.requests <- req
	e.calls++
	if e.calls == e.failAt {
		return jobdb.ListJobsResponse{}, errors.New("storage unavailable")
	}
	select {
	case snapshot := <-e.snapshots:
		return jobdb.ListJobsResponse{Jobs: snapshot}, nil
	case <-ctx.Done():
		return jobdb.ListJobsResponse{}, ctx.Err()
	}
}
func streamSummary(revision int64) []jobdb.JobSummary {
	return []jobdb.JobSummary{{JobKey: jobdb.JobKey{TenantId: "tenant-a", JobId: "same-job"}, JobType: "recipe", Status: jobdb.JobStatusReady, ClientPayloadRevision: revision}}
}

func TestInputStreamTracksSequentialTasksAndRemoval(t *testing.T) {
	engine := &inputStreamEngine{
		snapshots: make(chan []jobdb.JobSummary, 5),
		requests:  make(chan jobdb.ListJobsRequest, 10),
	}
	engine.snapshots <- streamSummary(7)
	engine.snapshots <- streamSummary(7) // no duplicate event
	labeled := streamSummary(7)
	labeled[0].ExtendedMetadata = map[string]jobdb.JobMetadataEntry{
		"c2j.label.team": {Version: 1, Present: true, Value: json.RawMessage(`{"value":"Cortex","color":"blue"}`)},
	}
	engine.snapshots <- labeled
	engine.snapshots <- streamSummary(9) // no empty snapshot between prompts
	engine.snapshots <- nil              // expiry/cancellation by another process
	s := &Server{engine: engine}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		s.handleInputStream(w, mux.SetURLVars(r, map[string]string{"projectId": "tenant-a"}))
	}))
	defer server.Close()
	ctx, cancel := context.WithTimeout(testjobdb.Context(context.Background()), 10*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, server.URL, nil)
	if err != nil {
		t.Fatal(err)
	}
	response, err := server.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	scanner := bufio.NewScanner(response.Body)
	next := func() (string, map[string]any) {
		t.Helper()
		var event string
		var data map[string]any
		for scanner.Scan() {
			line := scanner.Text()
			if line == "" && event != "" {
				return event, data
			}
			if strings.HasPrefix(line, "event: ") {
				event = strings.TrimPrefix(line, "event: ")
			}
			if strings.HasPrefix(line, "data: ") {
				if err := json.Unmarshal([]byte(strings.TrimPrefix(line, "data: ")), &data); err != nil {
					t.Fatal(err)
				}
			}
		}
		t.Fatalf("stream ended: %v", scanner.Err())
		return "", nil
	}
	if event, _ := next(); event != "connected" {
		t.Fatalf("first event = %s", event)
	}
	for index, ordinal := range []float64{7, 7, 9} {
		event, data := next()
		if event != "inputs_changed" || len(data["inputs"].([]any)) != 1 || data["inputs"].([]any)[0].(map[string]any)["client_payload_revision"] != ordinal {
			t.Fatalf("expected pending task %v, got %s %v", ordinal, event, data)
		}
		if index == 1 {
			row := data["inputs"].([]any)[0].(map[string]any)
			if row["labels_projection"] != string(joblabel.Projected) || len(row["labels"].([]any)) != 1 {
				t.Fatalf("label-only update not projected: %v", row)
			}
		}
	}
	if event, data := next(); event != "inputs_changed" || len(data["inputs"].([]any)) != 0 {
		t.Fatalf("expected removed input, got %s %v", event, data)
	}
	for range 5 {
		req := <-engine.requests
		if !reflect.DeepEqual(req.TenantIds, []string{"tenant-a"}) || !reflect.DeepEqual(req.JobTasks, []jobdb.JobTaskFilter{{JobType: "recipe", TaskType: "input:collect_user_input"}}) {
			t.Fatalf("incorrect task filter: %+v", req)
		}
	}
}

func TestInputStreamRepublishesIdenticalSnapshotAfterFailure(t *testing.T) {
	engine := &inputStreamEngine{snapshots: make(chan []jobdb.JobSummary, 2), requests: make(chan jobdb.ListJobsRequest, 10), failAt: 2}
	engine.snapshots <- streamSummary(7)
	engine.snapshots <- streamSummary(7)
	s := &Server{engine: engine, logger: slog.New(slog.NewTextHandler(io.Discard, nil))}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		s.handleInputStream(w, mux.SetURLVars(r, map[string]string{"projectId": "tenant-a"}))
	}))
	defer server.Close()
	ctx, cancel := context.WithTimeout(testjobdb.Context(context.Background()), 6*time.Second)
	defer cancel()
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, server.URL, nil)
	response, err := server.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	scanner := bufio.NewScanner(response.Body)
	events := []string{}
	for scanner.Scan() {
		if strings.HasPrefix(scanner.Text(), "event: ") {
			events = append(events, strings.TrimPrefix(scanner.Text(), "event: "))
		}
		if len(events) == 4 {
			break
		}
	}
	want := []string{"connected", "inputs_changed", "error", "inputs_changed"}
	if !reflect.DeepEqual(events, want) {
		t.Fatalf("events=%v err=%v", events, scanner.Err())
	}
}
