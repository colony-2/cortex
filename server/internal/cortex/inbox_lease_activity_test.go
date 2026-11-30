package cortex

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
	"testing/synctest"
	"time"

	"github.com/colony-2/c2j/pkg/recipejob"
	"github.com/colony-2/jobdb/pkg/jobdb"
	"github.com/gorilla/mux"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

type inboxLeaseReaderFunc func(context.Context, jobdb.ListLeaseEventsRequest) (jobdb.ListLeaseEventsResponse, error)

func (read inboxLeaseReaderFunc) ListLeaseEvents(ctx context.Context, request jobdb.ListLeaseEventsRequest) (jobdb.ListLeaseEventsResponse, error) {
	return read(ctx, request)
}

func inboxTestEvent(tenant, id string, at time.Time) jobdb.LeaseEvent {
	return jobdb.LeaseEvent{
		JobKey: jobdb.JobKey{TenantId: tenant, JobId: id}, EventType: jobdb.LeaseEventRenewed,
		OccurredAt: at, LeaseExpiresAt: at.Add(time.Hour), WorkerID: "test-worker", LeaseID: "test-lease",
	}
}

func inboxTestRequest(ctx context.Context, query string) *http.Request {
	return mux.SetURLVars(httptest.NewRequestWithContext(ctx, http.MethodGet, "/jobs?"+query, nil), map[string]string{"projectId": "tenant"})
}

func TestInboxLeaseActivityFinalPageAndScope(t *testing.T) {
	jobs := compactJobs(4)
	created := time.Date(2026, 11, 2, 12, 0, 0, 0, time.UTC)
	refreshed := created.Add(15*time.Hour + 123456789*time.Nanosecond)
	archived, expiry := refreshed.Add(time.Hour), refreshed.Add(72*time.Hour)
	for index := range jobs {
		jobs[index].CreatedAt, jobs[index].ArchivedAt, jobs[index].LeaseExpiresAt = created, &archived, &expiry
		jobs[index].Status, jobs[index].CompletionStatus = jobdb.JobStatusCompleted, "failed_app"
	}
	jobs[0].CompletionStatus = "success"
	engine := &compactListEngine{pages: map[string]jobdb.ListJobsResponse{
		"": {Jobs: jobs[:2], NextPageToken: "list-a"}, "list-a": {Jobs: jobs[2:3], NextPageToken: "list-b"}, "list-b": {Jobs: jobs[3:]},
	}}
	var calls []jobdb.ListLeaseEventsRequest
	reader := inboxLeaseReaderFunc(func(_ context.Context, request jobdb.ListLeaseEventsRequest) (jobdb.ListLeaseEventsResponse, error) {
		calls = append(calls, request)
		if request.JobIDs[0] != "1" {
			return jobdb.ListLeaseEventsResponse{}, nil
		}
		acquisition := inboxTestEvent("tenant", "1", created.Add(time.Minute))
		acquisition.EventType = jobdb.LeaseEventAcquired
		return jobdb.ListLeaseEventsResponse{Events: []jobdb.LeaseEvent{
			inboxTestEvent("other", "2", expiry), inboxTestEvent("tenant", "4", expiry),
			inboxTestEvent("tenant", "1", refreshed), acquisition,
		}}, nil
	})
	server := &Server{engine: engine, leaseEvents: reader}
	read := func(query string) jobListResponse {
		t.Helper()
		response := httptest.NewRecorder()
		server.handleListJobs(response, inboxTestRequest(t.Context(), query))
		require.Equal(t, 200, response.Code, response.Body.String())
		require.NotContains(t, response.Body.String(), "test-worker")
		require.NotContains(t, response.Body.String(), "test-lease")
		var page jobListResponse
		require.NoError(t, json.Unmarshal(response.Body.Bytes(), &page))
		return page
	}
	query := "displayStatus=failed_app&cellNames=platform&pageSize=2"
	for _, cursor := range []string{"", "&pageToken=list-b"} {
		plain := read(query + cursor)
		enriched := read(query + cursor + "&includeLeaseActivity=true")
		require.Equal(t, plain.NextPageToken, enriched.NextPageToken)
		if cursor == "" {
			require.Equal(t, "list-b", enriched.NextPageToken)
			require.Len(t, enriched.Jobs, 2)
			require.Equal(t, &refreshed, enriched.Jobs[0].LastLeaseUpdatedAt)
			require.Nil(t, enriched.Jobs[1].LastLeaseUpdatedAt)
			for _, row := range enriched.Jobs {
				require.Equal(t, created, row.CreatedAt)
				require.Equal(t, &archived, row.ArchivedAt)
				require.Equal(t, &expiry, row.LeaseExpiresAt)
			}
			enriched.Jobs[0].LastLeaseUpdatedAt = nil
		}
		require.Equal(t, plain, enriched)
	}
	read(query + "&includeHidden=true&includeLeaseActivity=true")
	read(query + "&includeLeaseActivity=false")
	read("status=all&includeLeaseActivity=true&pageToken=empty")
	require.Equal(t, []jobdb.ListLeaseEventsRequest{
		{TenantID: "tenant", JobIDs: []string{"1", "2"}, EventTypes: []jobdb.LeaseEventType{jobdb.LeaseEventAcquired, jobdb.LeaseEventRenewed}, PageSize: 200},
		{TenantID: "tenant", JobIDs: []string{"3"}, EventTypes: []jobdb.LeaseEventType{jobdb.LeaseEventAcquired, jobdb.LeaseEventRenewed}, PageSize: 200},
	}, calls)
	for _, request := range engine.requests[:4] {
		require.Equal(t, []string{"tenant"}, request.TenantIds)
		require.Equal(t, []string{"platform"}, request.CellNames)
	}
	for _, invalid := range []string{"", "1", "True", "true&includeLeaseActivity=true"} {
		before := len(engine.requests)
		response := httptest.NewRecorder()
		server.handleListJobs(response, inboxTestRequest(t.Context(), "includeLeaseActivity="+invalid))
		require.Equal(t, 400, response.Code)
		require.Len(t, engine.requests, before)
	}
}

func TestInboxLeaseActivitySkewAndReadBudget(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		start := time.Now()
		jobs := make([]recipejob.RecipeJob, 200)
		for index := range jobs {
			jobs[index] = recipejob.RecipeJob{TenantID: "tenant", JobID: fmt.Sprint(index)}
		}
		var lock sync.Mutex
		calls := map[string][]string{}
		inFlight, peak := 0, 0
		ready := make(chan struct{}, 2)
		release := make(chan struct{})
		reader := inboxLeaseReaderFunc(func(ctx context.Context, request jobdb.ListLeaseEventsRequest) (jobdb.ListLeaseEventsResponse, error) {
			batch := request.JobIDs[0]
			lock.Lock()
			inFlight++
			peak = max(peak, inFlight)
			calls[batch] = append(calls[batch], request.PageToken)
			lock.Unlock()
			defer func() { lock.Lock(); inFlight--; lock.Unlock() }()
			deadline, ok := ctx.Deadline()
			assert.True(t, ok)
			assert.Equal(t, start.Add(300*time.Millisecond), deadline)
			assert.Len(t, request.JobIDs, 100)
			assert.Equal(t, "tenant", request.TenantID)
			for index, id := range request.JobIDs {
				offset := 0
				if batch == "100" {
					offset = 100
				}
				assert.Equal(t, fmt.Sprint(offset+index), id)
			}
			assert.Equal(t, []jobdb.LeaseEventType{jobdb.LeaseEventAcquired, jobdb.LeaseEventRenewed}, request.EventTypes)
			assert.Equal(t, 200, request.PageSize)
			assert.False(t, request.IncludeHidden)
			at := start
			if request.PageToken == "" {
				ready <- struct{}{}
				<-release
			} else {
				at = at.Add(-time.Minute)
			}
			events := make([]jobdb.LeaseEvent, 200)
			for index := range events {
				events[index] = inboxTestEvent("tenant", batch, at.Add(-time.Duration(index)*time.Nanosecond))
			}
			if batch == "100" && request.PageToken != "" {
				events[0] = inboxTestEvent("tenant", "101", at)
			}
			return jobdb.ListLeaseEventsResponse{Events: events, NextPageToken: "more"}, nil
		})
		go func() { <-ready; <-ready; close(release) }()
		updates := readInboxLeaseActivity(context.Background(), reader, "tenant", jobs, nil)
		require.Equal(t, map[string]time.Time{"0": start, "100": start, "101": start.Add(-time.Minute)}, updates)
		require.Equal(t, map[string][]string{"0": {"", "more"}, "100": {"", "more"}}, calls)
		require.Equal(t, 2, peak)
	})
}

func TestInboxLeaseActivityReturnsAtCutoffWithBlockedReader(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		start := time.Now()
		jobs := compactJobs(101)
		blocked, release := make(chan struct{}), make(chan struct{})
		defer close(release)
		reader := inboxLeaseReaderFunc(func(ctx context.Context, request jobdb.ListLeaseEventsRequest) (jobdb.ListLeaseEventsResponse, error) {
			job := request.JobIDs[0]
			if job == "0" {
				<-ctx.Done()
				close(blocked)
				<-release
			}
			return jobdb.ListLeaseEventsResponse{Events: []jobdb.LeaseEvent{inboxTestEvent("tenant", job, start)}}, nil
		})
		server := &Server{engine: &compactListEngine{pages: map[string]jobdb.ListJobsResponse{"": {Jobs: jobs, NextPageToken: "list"}}}, leaseEvents: reader}
		response := httptest.NewRecorder()
		server.handleListJobs(response, inboxTestRequest(context.Background(), "status=all&pageSize=200&includeLeaseActivity=true"))
		<-blocked
		require.Equal(t, 300*time.Millisecond, time.Since(start))
		require.Equal(t, 200, response.Code)
		var page jobListResponse
		require.NoError(t, json.Unmarshal(response.Body.Bytes(), &page))
		require.Len(t, page.Jobs, 101)
		require.Equal(t, "list", page.NextPageToken)
		require.Nil(t, page.Jobs[0].LastLeaseUpdatedAt)
		require.True(t, start.Equal(*page.Jobs[100].LastLeaseUpdatedAt))
	})
}

func TestInboxLeaseActivityHistoryFailures(t *testing.T) {
	jobs := []recipejob.RecipeJob{{TenantID: "tenant", JobID: "one"}, {TenantID: "tenant", JobID: "two"}, {TenantID: "other", JobID: "three"}, {TenantID: "tenant", JobID: "one"}}
	require.Empty(t, readInboxLeaseActivity(t.Context(), nil, "tenant", jobs, nil))
	for _, failure := range []error{jobdb.ErrInvalidLeaseEventPageToken, errors.New("backend unavailable"), jobdb.ErrCellForbidden, jobdb.ErrLeasePermissionDenied} {
		t.Run(failure.Error(), func(t *testing.T) {
			at := time.Now()
			var tokens []string
			reader := inboxLeaseReaderFunc(func(_ context.Context, request jobdb.ListLeaseEventsRequest) (jobdb.ListLeaseEventsResponse, error) {
				assert.Equal(t, []string{"one", "two"}, request.JobIDs)
				tokens = append(tokens, request.PageToken)
				if request.PageToken != "" {
					return jobdb.ListLeaseEventsResponse{}, failure
				}
				return jobdb.ListLeaseEventsResponse{Events: []jobdb.LeaseEvent{inboxTestEvent("tenant", "one", at)}, NextPageToken: "event"}, nil
			})
			updates := readInboxLeaseActivity(t.Context(), reader, "tenant", jobs, nil)
			require.Equal(t, []string{"", "event"}, tokens)
			if errors.Is(failure, jobdb.ErrCellForbidden) || errors.Is(failure, jobdb.ErrLeasePermissionDenied) {
				require.Empty(t, updates)
			} else {
				require.Equal(t, map[string]time.Time{"one": at}, updates)
			}
		})
	}
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	response := httptest.NewRecorder()
	server := &Server{engine: &compactListEngine{pages: map[string]jobdb.ListJobsResponse{"": {Jobs: compactJobs(2)}}},
		leaseEvents: inboxLeaseReaderFunc(func(ctx context.Context, _ jobdb.ListLeaseEventsRequest) (jobdb.ListLeaseEventsResponse, error) {
			cancel()
			return jobdb.ListLeaseEventsResponse{}, ctx.Err()
		}),
	}
	server.handleListJobs(response, inboxTestRequest(ctx, "status=all&includeLeaseActivity=true"))
	require.Empty(t, response.Body.String())
}
