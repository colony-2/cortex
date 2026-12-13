package cortex

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"github.com/colony-2/c2j/pkg/workflowctl"
	"github.com/colony-2/colony2/server/internal/testjobdb"
	"github.com/colony-2/jobdb/pkg/jobdb"
	"github.com/colony-2/jobdb/pkg/jobdb/runtime/remote"
	"github.com/colony-2/jobdb/pkg/jobdb/runtime/toy"
	"github.com/stretchr/testify/require"
)

func TestGoalJobConfigCallerSubmission(t *testing.T) {
	const tenant = "job-overrides"
	ctx := testjobdb.Context(t.Context())
	store := toy.New(toy.WithProjects(testjobdb.Projects(tenant)))
	var platformID string
	for _, cell := range []string{"platform", "restricted"} {
		created, err := store.CreateCell(ctx, jobdb.CreateCellRequest{TenantID: tenant, Name: cell, Repo: "github.com/acme/" + cell})
		require.NoError(t, err)
		if cell == "platform" {
			platformID = created.ID
		}
	}
	native := remote.NewServer(store)
	var attemptsMu sync.Mutex
	var attempts []string
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		credential := r.Header.Get("Authorization")
		if r.Header.Get("X-User-Email") != "" || r.Header.Get("Cookie") != "" {
			t.Error("Cortex forwarded reported identity headers to JobDB")
		}
		if credential == "" {
			testjobdb.Handler(native).ServeHTTP(w, r)
			return
		}
		if r.Method == http.MethodPut && strings.Contains(r.URL.Path, "/jobs/") {
			attemptsMu.Lock()
			attempts = append(attempts, credential+" "+r.URL.Path)
			attemptsMu.Unlock()
		}
		authority := jobdb.CellAuthority{Principal: credential, TenantID: tenant, Permissions: map[string]bool{
			"cells.get": true, "cells.list": true, "jobs.list": true,
			"jobs.submit": credential == "Bearer allowed" || credential == "Bearer one-cell",
		}}
		if credential == "Bearer one-cell" {
			authority.Cells = map[string]bool{platformID: true}
		}
		native.ServeHTTP(w, r.WithContext(jobdb.WithCellAuthority(r.Context(), authority)))
	}))
	t.Cleanup(backend.Close)
	server, err := NewRemoteServer(Config{WorkingDir: writeC2JConfig(t), JobDBURL: backend.URL})
	require.NoError(t, err)
	post := func(t *testing.T, encoded bool, id, cell, fields, credential string, expected int) string {
		t.Helper()
		if id != "" {
			fields += fmt.Sprintf(`,"job_id":%q`, id)
		}
		raw := fmt.Sprintf(`{"cell":%q,"inputs":{"prompt":"release"}%s}`, cell, fields)
		var body bytes.Buffer
		contentType := "application/json"
		if encoded {
			writer := multipart.NewWriter(&body)
			require.NoError(t, writer.WriteField("submission", raw))
			part, err := writer.CreateFormFile("files", "notes.txt")
			require.NoError(t, err)
			_, err = io.WriteString(part, "original bytes\x00")
			require.NoError(t, err)
			require.NoError(t, writer.Close())
			contentType = writer.FormDataContentType()
		} else {
			body.WriteString(raw)
		}
		request := httptest.NewRequest(http.MethodPost, "/api/projects/"+tenant+"/jobs", &body)
		request.Header.Set("Content-Type", contentType)
		if credential != "" {
			request.Header.Set("Authorization", credential)
		}
		request.Header.Set("X-User-Email", "allowed@example.test")
		request.Header.Set("Cookie", "colony2:user:email=allowed@example.test")
		response := httptest.NewRecorder()
		server.ServeHTTP(response, request)
		require.Equal(t, expected, response.Code, response.Body.String())
		if expected != http.StatusCreated {
			return ""
		}
		var submitted struct {
			JobID string `json:"job_id"`
		}
		require.NoError(t, json.Unmarshal(response.Body.Bytes(), &submitted))
		require.NotEmpty(t, submitted.JobID)
		return submitted.JobID
	}
	const override = `,"config":{"release.channel":"test","nullable":null,"unfamiliar":{"count":9007199254740993,"array":[false,0,""]}}`
	for _, transport := range []string{"json", "multipart"} {
		t.Run(transport, func(t *testing.T) {
			encoded := transport == "multipart"
			post(t, encoded, "missing-"+transport, "platform", override, "", 403)
			post(t, encoded, "hidden-"+transport, "restricted", override, "Bearer one-cell", 404)
			post(t, encoded, "denied-"+transport, "restricted", override, "Bearer denied", 403)
			post(t, encoded, "bad-"+transport, "platform", `,"config":{"_c2j_hook_policy":{}}`, "Bearer allowed", 400)
			jobID := post(t, encoded, "", "platform", override, "Bearer allowed", 201)
			for _, prefix := range []string{"missing-", "hidden-", "denied-", "bad-"} {
				page, err := store.ListJobs(ctx, jobdb.ListJobsRequest{TenantIds: []string{tenant}, JobKeys: []jobdb.JobKey{{TenantId: tenant, JobId: prefix + transport}}, IncludeHidden: true})
				require.NoError(t, err)
				require.Empty(t, page.Jobs)
			}
			run, err := store.GetJobRun(ctx, jobdb.GetJobRunRequest{JobKey: jobdb.JobKey{TenantId: tenant, JobId: jobID}, IncludeInputs: true, IncludeArtifacts: true})
			require.NoError(t, err)
			require.NotNil(t, run.Start.Input)
			var start workflowctl.StartJob
			require.NoError(t, json.Unmarshal(run.Start.Input.Data, &start))
			require.Equal(t, `"test"`, string(start.Config["release.channel"]))
			require.Equal(t, `null`, string(start.Config["nullable"]))
			require.Equal(t, `{"count":9007199254740993,"array":[false,0,""]}`, string(start.Config["unfamiliar"]))
			if encoded {
				request := httptest.NewRequest(http.MethodGet, "/api/projects/"+tenant+"/jobs/"+jobID+"/tasks/0/artifacts/notes.txt", nil)
				response := httptest.NewRecorder()
				server.ServeHTTP(response, request)
				require.Equal(t, 200, response.Code, response.Body.String())
				require.Equal(t, "original bytes\x00", response.Body.String())
			}
			post(t, encoded, "ordinary-"+transport, "platform", "", "", 201)
			post(t, encoded, "empty-"+transport, "platform", `,"config":{}`, "", 201)
		})
	}
	attemptsMu.Lock()
	defer attemptsMu.Unlock()
	var denied []string
	for _, attempt := range attempts {
		if strings.HasPrefix(attempt, "Bearer denied ") {
			denied = append(denied, attempt)
		}
	}
	require.Len(t, denied, 2)
	require.Contains(t, denied[0], "/jobs/denied-json")
	require.Contains(t, denied[1], "/jobs/denied-multipart")
}
