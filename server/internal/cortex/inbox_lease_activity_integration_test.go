package cortex

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/colony-2/jobdb/pkg/jobdb"
	"github.com/colony-2/jobdb/pkg/jobdb/celltest"
	"github.com/colony-2/jobdb/pkg/jobdb/runtime/remote"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

type inboxHTTPTransport func(*http.Request) (*http.Response, error)

func (transport inboxHTTPTransport) RoundTrip(request *http.Request) (*http.Response, error) {
	return transport(request)
}

func TestInboxLeaseActivityRemoteSQLite(t *testing.T) {
	ctx := celltest.Context(t.Context())
	runtime := retirementRuntime(t, "sqlite")
	registry := runtime.(jobdb.CellRuntime)
	platform, err := registry.CreateCell(ctx, jobdb.CreateCellRequest{TenantID: "tenant", Name: "platform", Repo: "example.test/platform"})
	require.NoError(t, err)
	for _, spec := range []struct{ tenant, cell, id string }{
		{"tenant", "platform", "never-a"}, {"tenant", "platform", "never-b"}, {"tenant", "other-cell", "outside"},
		{"other", "platform", "renewed"}, {"tenant", "platform", "renewed"},
	} {
		handle, err := celltest.Submit(runtime, ctx, jobdb.SubmitJobRequest{Job: jobdb.SubmitJob{
			TenantId: spec.tenant, JobID: spec.id, Cell: spec.cell, CellRepo: "example.test/" + spec.cell,
			JobType: "recipe", Data: jobdb.NewTaskDataOrPanic(1),
		}})
		require.NoError(t, err)
		if strings.HasPrefix(spec.id, "never-") {
			continue
		}
		lease, err := runtime.GetJobLease(ctx, jobdb.GetJobLeaseRequest{
			JobKey: handle.JobKey, WorkerID: "worker", Routes: []jobdb.Route{{JobType: "recipe"}}, LeaseDuration: time.Minute,
		})
		require.NoError(t, err)
		t.Cleanup(lease.StopKeepAlive)
		require.NoError(t, lease.KeepAlive(ctx))
	}
	history, err := runtime.ListLeaseEvents(ctx, jobdb.ListLeaseEventsRequest{TenantID: "tenant", JobIDs: []string{"renewed"}})
	require.NoError(t, err)
	require.Len(t, history.Events, 2)
	require.Equal(t, jobdb.LeaseEventRenewed, history.Events[0].EventType)
	refreshed := history.Events[0].OccurredAt
	authority := jobdb.CellAuthority{Principal: "cortex-fixture", TenantID: "tenant", Permissions: map[string]bool{"jobs.list": true}, Cells: map[string]bool{platform.ID: true}}
	native := remote.NewServer(runtime)
	var eventReads atomic.Int32
	var deny atomic.Bool
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, request *http.Request) {
		assert.Equal(t, "configured-cortex-identity", request.Header.Get("Authorization"))
		assert.Empty(t, request.Header.Get("X-JobDB-Lease-Token"))
		if strings.HasSuffix(request.URL.Path, "/lease-events/query") {
			eventReads.Add(1)
			encoded, err := io.ReadAll(request.Body)
			if !assert.NoError(t, err) {
				w.WriteHeader(400)
				return
			}
			var filter jobdb.ListLeaseEventsRequest
			if !assert.NoError(t, json.Unmarshal(encoded, &filter)) {
				w.WriteHeader(400)
				return
			}
			assert.Equal(t, "/v1/tenants/tenant/lease-events/query", request.URL.Path)
			assert.NotContains(t, filter.JobIDs, "outside")
			assert.False(t, filter.IncludeHidden)
			if deny.Load() {
				assert.Len(t, filter.JobIDs, 2)
				if filter.PageToken == "" {
					writeJSON(w, 200, jobdb.ListLeaseEventsResponse{Events: history.Events, NextPageToken: "fixture-event-page"})
				} else {
					assert.Equal(t, "fixture-event-page", filter.PageToken)
					writeJSON(w, 403, map[string]string{"code": "forbidden"})
				}
				return
			}
			request.Body = io.NopCloser(bytes.NewReader(encoded))
		}
		native.ServeHTTP(w, request.WithContext(jobdb.WithCellAuthority(request.Context(), authority)))
	}))
	t.Cleanup(backend.Close)
	baseClient := backend.Client()
	client := &http.Client{Transport: inboxHTTPTransport(func(request *http.Request) (*http.Response, error) {
		assert.Empty(t, request.Header.Get("Authorization"))
		assert.Empty(t, request.Header.Get("X-JobDB-Lease-Token"))
		upstream := request.Clone(request.Context())
		upstream.Header.Set("Authorization", "configured-cortex-identity")
		return baseClient.Transport.RoundTrip(upstream)
	})}
	server, err := NewRemoteServer(Config{WorkingDir: writeC2JConfig(t), JobDBURL: backend.URL, HTTPClient: client})
	require.NoError(t, err)
	read := func(tenant, query string) *httptest.ResponseRecorder {
		t.Helper()
		request := httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/api/projects/"+tenant+"/jobs?status=all&"+query, nil)
		request.Header.Set("Authorization", "browser-test-identity")
		request.Header.Set("X-JobDB-Lease-Token", "browser-only-test-value")
		response := httptest.NewRecorder()
		server.ServeHTTP(response, request)
		return response
	}
	plain := read("tenant", "cellNames=platform&pageSize=2")
	require.Equal(t, 200, plain.Code, plain.Body.String())
	require.Zero(t, eventReads.Load())
	enriched := read("tenant", "cellNames=platform&pageSize=2&includeLeaseActivity=true")
	require.Equal(t, 200, enriched.Code, enriched.Body.String())
	require.EqualValues(t, 1, eventReads.Load())
	var page jobListResponse
	require.NoError(t, json.Unmarshal(enriched.Body.Bytes(), &page))
	require.Len(t, page.Jobs, 2)
	require.NotEmpty(t, page.NextPageToken)
	for _, row := range page.Jobs {
		require.Equal(t, "platform", row.CellName)
		if row.JobID == "renewed" {
			require.NotNil(t, row.LastLeaseUpdatedAt)
			require.True(t, refreshed.Equal(*row.LastLeaseUpdatedAt))
			require.True(t, row.LeaseExpiresAt.After(refreshed))
		} else {
			require.Nil(t, row.LastLeaseUpdatedAt)
		}
	}
	require.Contains(t, enriched.Body.String(), refreshed.UTC().Format(time.RFC3339Nano))
	deniedTenant := read("other", "includeLeaseActivity=true")
	require.Equal(t, 403, deniedTenant.Code, deniedTenant.Body.String())
	require.EqualValues(t, 1, eventReads.Load())
	deny.Store(true)
	deniedHistory := read("tenant", "cellNames=platform&pageSize=2&includeLeaseActivity=true")
	require.Equal(t, 200, deniedHistory.Code, deniedHistory.Body.String())
	require.EqualValues(t, 3, eventReads.Load())
	require.JSONEq(t, plain.Body.String(), deniedHistory.Body.String())
}

func TestInboxLeaseActivityLeaseOnlyDeniedBySQLiteHTTP(t *testing.T) {
	ctx := celltest.Context(t.Context())
	runtime := retirementRuntime(t, "sqlite")
	handle, err := celltest.Submit(runtime, ctx, jobdb.SubmitJobRequest{Job: jobdb.SubmitJob{
		TenantId: "tenant", JobID: "parent", Cell: "platform", CellRepo: "example.test/platform", JobType: "recipe", Data: jobdb.NewTaskDataOrPanic(1),
	}})
	require.NoError(t, err)
	native := remote.NewServer(runtime)
	issuer := httptest.NewServer(celltest.Handler(native))
	t.Cleanup(issuer.Close)
	client, err := remote.New(issuer.URL, issuer.Client())
	require.NoError(t, err)
	owner, err := client.GetJobLease(ctx, jobdb.GetJobLeaseRequest{
		JobKey: handle.JobKey, WorkerID: "worker", Routes: []jobdb.Route{{JobType: "recipe"}}, LeaseDuration: time.Minute,
	})
	require.NoError(t, err)
	require.NotNil(t, owner)
	t.Cleanup(owner.StopKeepAlive)
	delegated, err := client.CreateDelegation(ctx, owner, jobdb.CreateDelegationRequest{Permissions: jobdb.DelegationPermissions{
		Read: &jobdb.DelegationChapters{Ordinals: []int64{0}},
	}})
	require.NoError(t, err)
	capability, err := remote.ExportLease(delegated)
	require.NoError(t, err)
	leaseOnly := httptest.NewServer(native)
	t.Cleanup(leaseOnly.Close)
	leaseClient, err := remote.New(leaseOnly.URL, leaseOnly.Client())
	require.NoError(t, err)
	imported, err := leaseClient.ImportLease(t.Context(), capability)
	require.NoError(t, err)
	require.Equal(t, handle.JobKey, imported.Job().JobKey)
	token := imported.(interface{ LeaseToken() string }).LeaseToken()
	for _, path := range []string{"jobs/query", "lease-events/query"} {
		request := httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/v1/tenants/tenant/"+path, strings.NewReader("{}"))
		request.Header.Set("X-JobDB-Lease-Token", token)
		request.Header.Set("Content-Type", "application/json")
		response := httptest.NewRecorder()
		native.ServeHTTP(response, request)
		require.Equal(t, 403, response.Code, response.Body.String())
		require.Contains(t, response.Body.String(), "lease_permission_denied")
		require.NotContains(t, response.Body.String(), "\"jobs\"")
		require.NotContains(t, response.Body.String(), "\"events\"")
	}
}
