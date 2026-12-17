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

func serveCellConfigFixture(ctx context.Context, cfg cortex.Config) error {
	host, _, err := net.SplitHostPort(cfg.Addr)
	if err != nil || !net.ParseIP(host).IsLoopback() {
		return errors.New("the non-lease cell Config fixture must listen on a loopback IP")
	}
	const tenant = "c2"
	store, err := sqlite.StartEmbeddedRuntime(ctx, sqlite.WithProjects(testjobdb.Projects(tenant)))
	if err != nil {
		return err
	}
	defer store.Shutdown()
	_, err = store.Runtime.SetTenantConfigurationValue(ctx, jobdb.SetTenantConfigurationValueRequest{
		TenantID: tenant, Name: "release.channel", Value: json.RawMessage(`"stable"`),
	})
	if err != nil {
		return err
	}
	jobdbHandler := remote.NewServer(store.Runtime)
	backend := httptest.NewServer(testjobdb.Handler(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		jobdbHandler.ServeHTTP(w, r.WithContext(jobdb.WithTenantConfigurationPolicy(r.Context(), func(project string, _ jobdb.TenantConfigurationAction) bool {
			return project == tenant
		})))
	})))
	defer backend.Close()
	cfg.JobDBURL, cfg.StaticFS, cfg.DefaultTenantID = backend.URL, webdist.FS(), tenant
	app, err := cortex.NewRemoteServer(cfg)
	if err != nil {
		return err
	}
	server := &http.Server{Addr: cfg.Addr, Handler: app.NonLeaseCellConfigHandler()}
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
