package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/colony-2/c2j/pkg/jobdbschema"
	"github.com/colony-2/c2j/pkg/starter"
	workerops "github.com/colony-2/c2j/pkg/worker/ops"
	"github.com/colony-2/c2j/pkg/workflowctl"
	"github.com/colony-2/colony2/server/internal/cortex"
	"github.com/colony-2/colony2/server/internal/testjobdb"
	"github.com/colony-2/colony2/server/internal/webdist"
	"github.com/colony-2/jobdb/pkg/jobdb"
	"github.com/colony-2/jobdb/pkg/jobdb/runtime/remote"
	"github.com/colony-2/jobdb/pkg/jobdb/runtime/sqlite"
	"github.com/colony-2/jobdb/pkg/workflow"
	_ "modernc.org/sqlite"
)

func serveCellLifecycleFixture(ctx context.Context, cfg cortex.Config) error {
	host, _, err := net.SplitHostPort(cfg.Addr)
	if err != nil || !net.ParseIP(host).IsLoopback() {
		return errors.New("the cell lifecycle fixture must listen on a loopback IP")
	}
	const tenant = "c2"
	const editor = "Bearer lifecycle-fixture-editor"
	const viewer = "Bearer lifecycle-fixture-viewer"
	dir, err := os.MkdirTemp("", "cortex-lifecycle-fixture-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(dir)
	db, err := sql.Open("sqlite", filepath.Join(dir, "jobdb.sqlite"))
	if err != nil {
		return err
	}
	defer db.Close()
	db.SetMaxOpenConns(1)
	runtime, err := sqlite.New(db, sqlite.WithProjects(testjobdb.Projects(tenant)), sqlite.WithBlobStoreURI("blobfs://"+filepath.Join(dir, "blobs")))
	if err != nil {
		return err
	}
	defer runtime.Close(context.Background())
	if err := seedRetainedCellActivity(ctx, db, runtime, tenant); err != nil {
		return fmt.Errorf("seed retained cell activity: %w", err)
	}
	native := remote.NewServer(runtime)
	backend := httptest.NewServer(testjobdb.Handler(http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if strings.HasSuffix(request.URL.Path, "/retire") || strings.HasSuffix(request.URL.Path, "/restore") {
			credential := request.Header.Get("Authorization")
			permissions := map[string]bool{"cells.get": credential == editor || credential == viewer, "cells.retire": credential == editor, "cells.restore": credential == editor}
			authority := jobdb.CellAuthority{Principal: credential, TenantID: tenant, Permissions: permissions}
			request = request.WithContext(jobdb.WithCellAuthority(request.Context(), authority))
		}
		native.ServeHTTP(response, request)
	})))
	defer backend.Close()
	cfg.JobDBURL, cfg.StaticFS, cfg.DefaultTenantID = backend.URL, webdist.FS(), tenant
	cfg.JobDBCapabilitiesFile = filepath.Join(dir, "jobdb.json")
	if err := os.WriteFile(cfg.JobDBCapabilitiesFile, fmt.Appendf(nil, `{"origin":%q,"cellLifecycle":"verified"}`, backend.URL), 0400); err != nil {
		return err
	}
	app, err := cortex.NewRemoteServer(cfg)
	if err != nil {
		return err
	}
	ingress := http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if request.Method == http.MethodPost && strings.HasPrefix(request.URL.Path, "/api/projects/") &&
			(strings.HasSuffix(request.URL.Path, "/archive") || strings.HasSuffix(request.URL.Path, "/unarchive")) {
			request.Header.Del("Authorization")
			request.Header.Del("X-JobDB-Lease-Token")
			if session, err := request.Cookie("fixture-session"); err == nil && request.Header.Get("Origin") == "http://"+cfg.Addr {
				switch session.Value {
				case "fixture-editor-session":
					request.Header.Set("Authorization", editor)
				case "fixture-viewer-session":
					request.Header.Set("Authorization", viewer)
				}
			}
		}
		app.ServeHTTP(response, request)
	})
	server := &http.Server{Addr: cfg.Addr, Handler: ingress}
	go func() {
		<-ctx.Done()
		shutdown, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = server.Shutdown(shutdown)
	}()
	if err := server.ListenAndServe(); !errors.Is(err, http.ErrServerClosed) {
		return err
	}
	return nil
}

func seedRetainedCellActivity(ctx context.Context, db *sql.DB, runtime *sqlite.Runtime, tenant string) error {
	ctx = testjobdb.Context(ctx)
	cell, err := runtime.CreateCell(ctx, jobdb.CreateCellRequest{TenantID: tenant, Name: "retained-tools", Repo: "github.com/cortex-test/retained-tools"})
	if err != nil {
		return err
	}
	engine, err := workflow.NewEngineBuilder().WithRuntime(runtime).BuildEngine()
	if err != nil {
		return err
	}
	form, err := workerops.NewInvocationTaskData(workerops.ActivityInvocationRequest{Input: map[string]any{
		"kind": "review", "request_id": "retained-approval", "title": "Retained approval", "fields": []any{map[string]any{
			"id": "decision", "type": "multiple_choice", "question": "Approve the retained release?",
			"options": []any{map[string]string{"value": "approve", "label": "Approve"}},
		}},
	}})
	if err != nil {
		return err
	}
	run := func(id, title string, expected workflow.JobRunStatus, execute func(workflow.ExecutionContext, jobdb.JobData) (jobdb.JobData, error)) error {
		handle, err := starter.StartRecipeJob(ctx, workflowctl.StartJob{TenantId: tenant, JobID: id, Cell: cell.Name, CellRepo: cell.Repo, RecipeName: "retained-release", Title: title, Inputs: map[string]any{"prompt": title}}, jobdbschema.WorkflowEngine{Engine: engine, Registry: runtime})
		if err != nil {
			return err
		}
		runnable, err := workflow.GetJobForRun(ctx, runtime, workflow.GetJobForRunRequest{JobKey: handle.Key(), JobWorker: workflow.ExecutionWorker{JobType: "recipe", Execute: execute}, WorkerID: "lifecycle-fixture", LeaseDuration: time.Minute})
		if err != nil {
			return err
		}
		if runnable == nil {
			return fmt.Errorf("missing lease for fixture job %s", id)
		}
		outcome, err := runnable.Run(nil)
		if err != nil {
			return err
		}
		if outcome.Status != expected {
			return fmt.Errorf("fixture job %s: got %v, want %v", id, outcome.Status, expected)
		}
		return nil
	}
	if err := run("retained-history", "Historical release", workflow.JobRunCompleted, func(workflow.ExecutionContext, jobdb.JobData) (jobdb.JobData, error) {
		return jobdb.NewTaskDataOrPanic(map[string]bool{"released": true}), nil
	}); err != nil {
		return err
	}
	if err := run("retained-review", "Pending release review", workflow.JobRunSuspended, func(execution workflow.ExecutionContext, _ jobdb.JobData) (jobdb.JobData, error) {
		return execution.DoTask(workflow.TaskCall{Site: "retained-review", TaskType: "input:collect_user_input", ContractVersion: 1, Command: json.RawMessage(`{}`)}, func(context.Context) (jobdb.TaskData, error) { return form, nil })
	}); err != nil {
		return err
	}
	_, err = db.ExecContext(ctx, `UPDATE jobdb_cells SET state='RETIRED', revision='retained-fixture', retired_at_ns=updated_at_ns WHERE tenant_id=? AND cell_id=?`, tenant, cell.ID)
	return err
}
