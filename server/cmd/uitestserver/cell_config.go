package main

import (
	"context"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"net/http/httptest"
	"time"

	"github.com/colony-2/colony2/server/internal/cortex"
	"github.com/colony-2/colony2/server/internal/testjobdb"
	"github.com/colony-2/colony2/server/internal/webdist"
	"github.com/colony-2/jobdb/pkg/jobdb"
	"github.com/colony-2/jobdb/pkg/jobdb/runtime/remote"
	"github.com/colony-2/jobdb/pkg/jobdb/runtime/sqlite"
)

func serveCellSettingsFixture(ctx context.Context, cfg cortex.Config, cellSecrets bool) error {
	host, _, err := net.SplitHostPort(cfg.Addr)
	if err != nil || !net.ParseIP(host).IsLoopback() {
		return errors.New("the cell settings fixture must listen on a loopback IP")
	}
	const tenant = "c2"
	store, err := sqlite.StartEmbeddedRuntime(ctx, sqlite.WithProjects(testjobdb.Projects(tenant)))
	if err != nil {
		return err
	}
	defer store.Shutdown()
	if !cellSecrets {
		_, err = store.Runtime.SetTenantConfigurationValue(ctx, jobdb.SetTenantConfigurationValueRequest{
			TenantID: tenant, Name: "release.channel", Value: json.RawMessage(`"stable"`),
		})
		if err != nil {
			return err
		}
	}
	jobdbHandler := remote.NewServer(store.Runtime)
	backend := httptest.NewServer(testjobdb.Handler(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requestCtx := r.Context()
		if cellSecrets {
			if auth := r.Header.Get("Authorization"); auth == "Bearer fixture-cell-editor" || (auth == "Bearer fixture-cell-inventory" && r.Method == http.MethodGet) {
				operation := jobdb.CellSecretEdit
				if r.Method == http.MethodGet {
					operation = jobdb.CellSecretInventory
				}
				requestCtx = jobdb.WithCellSecretAdminCaller(requestCtx, "browser-fixture")
				requestCtx = jobdb.WithCellSecretAdministration(requestCtx, "browser-fixture", tenant, operation)
			}
		} else {
			requestCtx = jobdb.WithTenantConfigurationPolicy(requestCtx, func(project string, _ jobdb.TenantConfigurationAction) bool { return project == tenant })
		}
		jobdbHandler.ServeHTTP(w, r.WithContext(requestCtx))
	})))
	defer backend.Close()
	cfg.JobDBURL, cfg.StaticFS, cfg.DefaultTenantID = backend.URL, webdist.FS(), tenant
	app, err := cortex.NewRemoteServer(cfg)
	if err != nil {
		return err
	}
	var handler http.Handler = app
	if !cellSecrets {
		handler = app.NonLeaseCellConfigHandler()
	}
	server := &http.Server{Addr: cfg.Addr, Handler: handler}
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
