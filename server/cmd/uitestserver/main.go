package main

import (
	"context"
	"errors"
	"flag"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"github.com/colony-2/colony2/server/internal/cortex"
	"github.com/colony-2/colony2/server/internal/testjobdb"
	"github.com/colony-2/jobdb/pkg/jobdb"
	"github.com/colony-2/jobdb/pkg/jobdb/runtime/remote"
	sqliteruntime "github.com/colony-2/jobdb/pkg/jobdb/runtime/sqlite"
	"github.com/colony-2/jobdb/pkg/jobdb/runtime/toy"
)

func main() {
	var cfg cortex.Config
	var cors string
	var jobdbOnly bool
	var sqlite bool
	var restartSource bool
	cellConfigJobDB := flag.Bool("cell-config-jobdb", false, "serve the loopback-only SQLite JobDB for the Cell Config browser test")
	cellSecrets := flag.Bool("cell-secrets", false, "serve the loopback-only cell Secrets browser fixture")
	cellLifecycle := flag.Bool("cell-lifecycle", false, "serve the loopback-only cell lifecycle browser fixture")
	retainedFixture := flag.String("retained-fixture-dir", "", "open the stopped previous-worker database in a disposable fixture directory")
	flag.BoolVar(&restartSource, "restart-source", false, "seed restart-source scenarios in the disposable SQLite runtime")
	flag.BoolVar(&jobdbOnly, "jobdb-only", false, "serve a test JobDB HTTP API for production integration tests")
	flag.BoolVar(&sqlite, "sqlite", false, "use a temporary SQLite JobDB with --jobdb-only for worker integration tests")
	flag.StringVar(&cfg.Addr, "addr", cortexEnv("CORTEX_ADDR", ":8081"), "listen address")
	flag.StringVar(&cfg.WorkingDir, "working-dir", cortexEnv("CORTEX_WORKING_DIR", "."), "cell working directory")
	flag.StringVar(&cfg.DefaultTenantID, "tenant-id", cortexEnv("CORTEX_TENANT_ID", "1"), "default JobDB tenant ID")
	flag.StringVar(&cors, "cors-origins", cortexEnv("CORTEX_CORS_ORIGINS", "http://localhost:3000,http://127.0.0.1:3000"), "comma-separated CORS origins")
	flag.Parse()
	if (*cellConfigJobDB && *cellSecrets) || (*cellLifecycle && (*cellConfigJobDB || *cellSecrets)) || ((*cellConfigJobDB || *cellSecrets || *cellLifecycle) && (jobdbOnly || sqlite || restartSource || *retainedFixture != "")) {
		log.Fatal("select one standalone cell settings fixture")
	}
	if restartSource && !sqlite {
		log.Fatal("--restart-source requires --jobdb-only --sqlite")
	}
	if *retainedFixture != "" && (!jobdbOnly || sqlite) {
		log.Fatal("--retained-fixture-dir requires --jobdb-only without --sqlite")
	}
	if sqlite && !jobdbOnly {
		log.Fatal("--sqlite requires --jobdb-only")
	}
	cfg.CORSOrigins = cortex.SplitCSV(cors)
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if *cellLifecycle {
		if err := serveCellLifecycleFixture(ctx, cfg); err != nil {
			log.Fatal(err)
		}
		return
	}
	if *cellConfigJobDB || *cellSecrets {
		if err := serveCellSettingsFixture(ctx, cfg, *cellSecrets); err != nil {
			log.Fatal(err)
		}
		return
	}

	projects := testjobdb.Projects(cfg.DefaultTenantID, "c2")
	toyRuntime := toy.New(toy.WithProjects(projects))
	var runtime jobdb.WorkflowRuntime = toyRuntime
	if sqlite {
		embedded, err := sqliteruntime.StartEmbeddedRuntime(ctx, sqliteruntime.WithProjects(projects))
		if err != nil {
			log.Fatal(err)
		}
		defer embedded.Shutdown()
		runtime = embedded.Runtime
	}
	if *retainedFixture != "" {
		retained, err := testjobdb.OpenRetainedSQLiteFixture(ctx, filepath.Join(*retainedFixture, "previous.db"), cfg.DefaultTenantID, "c2")
		if err != nil {
			log.Fatal(err)
		}
		defer retained.Close(context.Background())
		runtime = retained
	}
	var jobdbHTTP http.Handler = remote.NewServer(runtime)
	if restartSource {
		fixture, err := testjobdb.RestartSourceFixture(ctx, runtime)
		if err != nil {
			log.Fatal(err)
		}
		jobdbHTTP = fixture
	}
	var srv http.Handler = testjobdb.Handler(jobdbHTTP)
	if !jobdbOnly {
		var err error
		srv, err = cortex.NewUITestServerWithRuntime(cfg, toyRuntime)
		if err != nil {
			log.Fatal(err)
		}
	}
	if !restartSource {
		srv = browserFixtureHandler(jobdbHTTP, srv)
	}
	log.Printf("cortex test server listening on %s (jobdb-only=%t)", cfg.Addr, jobdbOnly)
	server := &http.Server{Addr: cfg.Addr, Handler: srv}
	go func() {
		<-ctx.Done()
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = server.Shutdown(shutdownCtx)
	}()
	if err := server.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
		log.Fatal(err)
	}
}

func browserFixtureHandler(jobdbHTTP, app http.Handler) http.Handler {
	router := http.NewServeMux()
	withCatalogAccess := func(handler http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			ctx := jobdb.WithProjectAdministration(r.Context(), func(context.Context) error { return nil })
			handler.ServeHTTP(w, r.WithContext(ctx))
		})
	}
	router.Handle("POST /v1/projects", withCatalogAccess(jobdbHTTP))
	router.Handle("GET /v1/projects", withCatalogAccess(jobdbHTTP))
	router.Handle("GET /v1/projects/{id}", withCatalogAccess(jobdbHTTP))
	router.Handle("GET /api/projects", withCatalogAccess(app))
	router.Handle("GET /api/projects/{id}", withCatalogAccess(app))
	router.Handle("/", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		host, _, err := net.SplitHostPort(r.RemoteAddr)
		parts := strings.Split(r.URL.Path, "/")
		if err == nil && net.ParseIP(host).IsLoopback() && r.Header.Get("Authorization") == "Bearer cortex-hook-fixture" && len(parts) >= 5 {
			if (parts[1] == "v1" && parts[2] == "tenants") || (parts[1] == "api" && parts[2] == "projects" && parts[4] == "admin") {
				r = r.WithContext(testjobdb.HookAdminContext(r.Context(), parts[3]))
			}
		}
		app.ServeHTTP(w, r)
	}))
	return router
}

func cortexEnv(name string, fallback string) string {
	if value := os.Getenv(name); value != "" {
		return value
	}
	return fallback
}
