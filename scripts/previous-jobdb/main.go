package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/colony-2/c2j/pkg/jobdbschema"
	"github.com/colony-2/c2j/pkg/recipejob"
	"github.com/colony-2/c2j/pkg/workflowctl"
	"github.com/colony-2/jobdb/pkg/jobdb"
	"github.com/colony-2/jobdb/pkg/jobdb/celltest"
	"github.com/colony-2/jobdb/pkg/jobdb/runtime/remote"
	"github.com/colony-2/jobdb/pkg/jobdb/runtime/sqlite"
	"github.com/colony-2/jobdb/pkg/workflow"
)

func main() {
	path := flag.String("db", "", "disposable SQLite file")
	tenant := flag.String("tenant", "previous", "fixture tenant")
	flag.Parse()
	if *path == "" {
		log.Fatal("--db is required")
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	ctx = celltest.Context(ctx)
	runtime, err := sqlite.NewFromConfig(ctx, sqlite.Config{DBPath: *path})
	if err != nil {
		log.Fatal(err)
	}
	defer runtime.Close(context.Background())
	sdk, err := workflow.NewEngineBuilder().WithRuntime(runtime).BuildEngine()
	if err != nil {
		log.Fatal(err)
	}
	engine := jobdbschema.WorkflowEngine{Engine: sdk, Registry: runtime}
	mux := http.NewServeMux()
	mux.Handle("/", remote.NewServer(runtime))
	mux.HandleFunc("POST /fixture/jobs", func(w http.ResponseWriter, r *http.Request) {
		var start workflowctl.StartJob
		if err := json.NewDecoder(r.Body).Decode(&start); err != nil {
			http.Error(w, err.Error(), 400)
			return
		}
		if _, err := runtime.CreateCell(r.Context(), jobdb.CreateCellRequest{TenantID: *tenant, Name: start.Cell, Repo: start.CellRepo, RequestID: "retained-cell"}); err != nil {
			http.Error(w, err.Error(), 500)
			return
		}
		if _, err := recipejob.SubmitRecipeJob(r.Context(), recipejob.BuildStartJobRequest{
			TenantID: *tenant, JobID: start.JobID, Recipe: start.RecipeName, Inputs: start.Inputs,
			Target: recipejob.ResolvedTarget{CellName: start.Cell, CellRepo: start.CellRepo, RepositorySource: start.CellRepo, DefaultRef: "main"},
		}, engine); err != nil {
			http.Error(w, err.Error(), 500)
			return
		}
		w.WriteHeader(http.StatusCreated)
	})
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		log.Fatal(err)
	}
	server := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mux.ServeHTTP(w, r.WithContext(celltest.Context(r.Context())))
	})}
	go func() {
		<-ctx.Done()
		shutdown, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = server.Shutdown(shutdown)
	}()
	fmt.Printf("http://%s\n", listener.Addr())
	if err := server.Serve(listener); err != nil && !errors.Is(err, http.ErrServerClosed) {
		log.Fatal(err)
	}
}
