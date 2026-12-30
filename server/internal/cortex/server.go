package cortex

import (
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/colony-2/c2j/pkg/input"
	"github.com/colony-2/c2j/pkg/jobdbschema"
	"github.com/colony-2/c2j/pkg/ops"
	"github.com/colony-2/c2j/pkg/story"
	"github.com/colony-2/c2j/pkg/template/colonycel"
	workerworkflow "github.com/colony-2/c2j/pkg/worker/workflow"
	"github.com/colony-2/c2j/pkg/workflowctl"
	"github.com/colony-2/jobdb/pkg/jobdb"
	jobworkflow "github.com/colony-2/jobdb/pkg/workflow"
	"github.com/gorilla/mux"
)

type storyService = story.Service

func NewServer(cfg Config, engine jobworkflow.Engine) (*Server, error) {
	cfg = normalizeConfig(cfg)
	base, err := url.Parse(cfg.PulseURL)
	if err != nil || (base.Scheme != "http" && base.Scheme != "https") || base.Hostname() == "" || base.User != nil || base.RawQuery != "" || base.Fragment != "" || base.ForceQuery {
		return nil, fmt.Errorf("Pulse URL must be an HTTP(S) base address without credentials, query or fragment")
	}
	if engine == nil {
		return nil, fmt.Errorf("workflow engine is required")
	}
	if err := configureReplay(engine); err != nil {
		return nil, fmt.Errorf("configure recipe story replay: %w", err)
	}

	cells, ok := engine.(jobdb.CellRuntime)
	if !ok {
		return nil, fmt.Errorf("cell registry runtime is required")
	}
	projects := &tenantProjectService{defaultTenantID: cfg.DefaultTenantID}
	storyEngine := engine
	if e, ok := engine.(jobdbschema.WorkflowEngine); ok {
		storyEngine = snapshotStoryEngine{e}
	}
	storySvc, err := story.New(story.ServiceConfig{
		Engine: storyEngine,

		Projects:           projects,
		CELOptionsProvider: colonycel.NewBuilder(colonycel.Options{}),
	})
	if err != nil {
		return nil, err
	}

	ctl := &workerworkflow.SWFWorkflowControl{
		Engine:                        engine,
		PreferRuntimeRecipeResolution: true,
	}
	sse := input.NewSimpleSSEManager()
	inputService := input.GetOp().GetManagementService()
	if err := inputService.Initialize(ops.NewServiceDepsBuilder().
		WithWorkflowControl(ctl).
		WithSSEManager(sse).
		Build()); err != nil {
		return nil, err
	}

	var pending workflowctl.WorkflowControl = ctl
	reader := conversationHistoryReader{HistoryReader: ctl}
	var chapters chapterReader
	if e, ok := engine.(jobdbschema.WorkflowEngine); ok {
		chapters, _ = e.Registry.(chapterReader)
		if lookup, ok := chapters.(chapterLookup); ok {
			pending = pendingTaskControl{ctl, lookup}
		}
		if runtime, ok := e.Registry.(jobdb.JobRunReader); ok {
			reader.runtime = runtime
		}
	}
	runtime, err := input.NewRuntime(pending, sse)
	if err != nil {
		return nil, err
	}
	history, err := input.NewHistoryService(input.HistoryConfig{Reader: reader})
	if err != nil {
		return nil, err
	}

	s := &Server{
		history:  history,
		chapters: chapters,
		inputs:   runtime,
		cfg:      cfg,
		engine:   engine,
		story:    storySvc,
		cells:    cells,
		logger:   cfg.Logger,
		started:  time.Now().UTC(),
	}
	s.router = s.buildRouter(inputService)
	return s, nil
}

func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	s.router.ServeHTTP(w, r)
}

func (s *Server) buildRouter(inputService ops.ManagementService) http.Handler {
	r := mux.NewRouter()
	r.Use(s.corsMiddleware)

	api := r.PathPrefix("/api").Subrouter()
	s.registerPulseRoutes(api)
	api.HandleFunc("/build-info", s.handleBuildInfo).Methods(http.MethodGet, http.MethodOptions)
	api.HandleFunc("/health", s.handleHealth).Methods(http.MethodGet, http.MethodOptions)
	api.HandleFunc("/projects", s.handleProjectCatalog)
	api.HandleFunc("/projects/{projectId}", s.handleProjectCatalog)
	api.HandleFunc("/projects/{projectId}/cells", s.handleListCells).Methods(http.MethodGet, http.MethodOptions)
	api.HandleFunc("/projects/{projectId}/cells", s.handleCreateCell).Methods(http.MethodPost, http.MethodOptions)
	api.HandleFunc("/projects/{projectId}/cells/{cellId}", s.handleGetCell).Methods(http.MethodGet, http.MethodOptions)
	api.HandleFunc("/projects/{projectId}/cells/{cellId}/archive", s.cellLifecycle(false)).Methods(http.MethodPost, http.MethodOptions)
	api.HandleFunc("/projects/{projectId}/cells/{cellId}/unarchive", s.cellLifecycle(true)).Methods(http.MethodPost, http.MethodOptions)
	api.HandleFunc("/projects/{projectId}/cells/{cellId}/secret-overrides", s.handleCellSecretOverrides).Methods(http.MethodGet, http.MethodPost, http.MethodOptions)
	api.HandleFunc("/projects/{projectId}/admin", s.handleAdminRead).Methods(http.MethodGet, http.MethodOptions)
	api.HandleFunc("/projects/{projectId}/admin/{kind}", s.handleAdminWrite).Methods(http.MethodPost, http.MethodOptions)
	api.HandleFunc("/projects/{projectId}/jobs/{jobId}/tree-waits", s.handleTreeWaits).Methods(http.MethodGet, http.MethodOptions)
	api.HandleFunc("/projects/{projectId}/jobs/{jobId}/tree-node", s.handleTreeNode).Methods(http.MethodGet, http.MethodOptions)
	api.HandleFunc("/projects/{projectId}/jobs/{jobId}/tree-children", s.handleTreeChildren).Methods(http.MethodGet, http.MethodOptions)
	api.HandleFunc("/projects/{projectId}/jobs/{jobId}/labels", s.handleJobLabel).Methods(http.MethodGet, http.MethodPost, http.MethodOptions)
	api.HandleFunc("/projects/{projectId}/jobs/{jobId}/children", s.handleJobChildren).Methods(http.MethodGet, http.MethodOptions)
	api.HandleFunc("/projects/{projectId}/jobs", s.handleListJobs).Methods(http.MethodGet, http.MethodOptions)
	api.HandleFunc("/projects/{projectId}/jobs", s.handleSubmitJob).Methods(http.MethodPost, http.MethodOptions)
	api.HandleFunc("/projects/{projectId}/jobs/{jobId}", s.handleGetJob).Methods(http.MethodGet, http.MethodOptions)
	api.HandleFunc("/projects/{projectId}/jobs/{jobId}", s.requireJob(s.handleDeleteJob)).Methods(http.MethodDelete, http.MethodOptions)
	api.HandleFunc("/projects/{projectId}/jobs/{jobId}/clear-crash-concern", s.handleClearCrashConcern).Methods(http.MethodPost, http.MethodOptions)
	api.HandleFunc("/projects/{projectId}/jobs/{jobId}/cancel", s.requireCancellableJob(s.handleCancelJob)).Methods(http.MethodPost, http.MethodOptions)
	api.HandleFunc("/projects/{projectId}/jobs/{jobId}/restart", s.requireJob(s.handleRestartJob)).Methods(http.MethodPost, http.MethodOptions)
	api.HandleFunc("/projects/{projectId}/jobs/{jobId}/recipe-source", s.requireArchivedJob(s.handleRecipeSource)).Methods(http.MethodGet, http.MethodOptions)
	api.HandleFunc("/projects/{projectId}/jobs/{jobId}/recorded-trace", s.requireArchivedJob(s.handleRecordedTrace)).Methods(http.MethodGet, http.MethodOptions)
	api.HandleFunc("/projects/{projectId}/jobs/{jobId}/restart-points", s.requireArchivedJob(s.handleRestartPoints)).Methods(http.MethodGet, http.MethodOptions)
	api.HandleFunc("/projects/{projectId}/jobs/{jobId}/restart-context", s.requireJob(s.handleRestartContext)).Methods(http.MethodGet, http.MethodOptions)
	api.HandleFunc("/projects/{projectId}/jobs/{jobId}/chapters/download", s.requireJob(s.handleChapterDownload)).Methods(http.MethodGet, http.MethodOptions)
	api.HandleFunc("/projects/{projectId}/jobs/{jobId}/stored-document", s.handleStoredDocument).Methods(http.MethodGet, http.MethodOptions)
	api.HandleFunc("/projects/{projectId}/jobs/{jobId}/input-document", s.requireArchivedJob(s.handleInputDocument)).Methods(http.MethodGet, http.MethodOptions)
	api.HandleFunc("/projects/{projectId}/jobs/{jobId}/input-artifacts", s.requireArchivedJob(s.handleInputArtifacts)).Methods(http.MethodGet, http.MethodOptions)
	api.HandleFunc("/projects/{projectId}/jobs/{jobId}/conversation", s.handleThreadConversation).Queries("thread", "true").Methods(http.MethodGet)
	api.HandleFunc("/projects/{projectId}/jobs/{jobId}/conversation", s.requireArchivedJob(s.handleConversation)).Methods(http.MethodGet, http.MethodOptions)
	api.HandleFunc("/projects/{projectId}/jobs/{jobId}/conversation/entry", s.requireArchivedJob(s.handleConversationEntry)).Methods(http.MethodGet, http.MethodOptions)
	api.HandleFunc("/projects/{projectId}/jobs/{jobId}/conversation/artifact", s.requireArchivedJob(s.handleConversationArtifact)).Methods(http.MethodGet, http.MethodOptions)
	api.HandleFunc("/projects/{projectId}/jobs/{jobId}/events", s.handleJobLeaseEvents).Methods(http.MethodGet, http.MethodOptions)
	// The saved comparison reader authorizes the selected job and original source.
	api.HandleFunc("/projects/{projectId}/jobs/{jobId}/workspace-diff", s.handleWorkspaceDiff).Methods(http.MethodGet, http.MethodOptions)
	api.HandleFunc("/projects/{projectId}/jobs/{jobId}/review-workspace-diff", s.handleReviewWorkspaceDiff).Methods(http.MethodGet, http.MethodOptions)
	api.HandleFunc("/projects/{projectId}/jobs/{jobId}/changes", s.handleRetiredChanges).Methods(http.MethodGet, http.MethodOptions)
	api.HandleFunc("/projects/{projectId}/jobs/{jobId}/changes/diff", s.handleRetiredChanges).Methods(http.MethodGet, http.MethodOptions)
	api.HandleFunc("/projects/{projectId}/job-inbox-counts", s.handleInboxCounts).Methods(http.MethodGet, http.MethodOptions)
	api.HandleFunc("/projects/{projectId}/jobs/{jobId}/inbox/value", s.requireArchivedJob(s.handleInboxValue)).Methods(http.MethodGet, http.MethodOptions)
	api.HandleFunc("/projects/{projectId}/jobs/{jobId}/story", s.requireArchivedJob(s.handleJobStory)).Methods(http.MethodGet, http.MethodOptions)
	api.HandleFunc("/projects/{projectId}/jobs/{jobId}/final-documents", s.requireArchivedJob(s.handleFinalDocuments)).Methods(http.MethodGet, http.MethodOptions)
	api.HandleFunc("/projects/{projectId}/jobs/{jobId}/final-documents/document", s.requireArchivedJob(s.handleFinalDocument)).Methods(http.MethodGet, http.MethodOptions)
	api.HandleFunc("/projects/{projectId}/jobs/{jobId}/outcome", s.requireArchivedJob(s.handleJobOutcome)).Methods(http.MethodGet, http.MethodOptions)
	api.HandleFunc("/projects/{projectId}/jobs/{jobId}/tasks/{taskOrdinal}/artifacts/{artifactName:.+}", s.requireArchivedJob(s.handleArtifactByOrdinal)).Methods(http.MethodGet, http.MethodOptions)

	api.HandleFunc("/projects/{projectId}/user-inputs/stream", s.handleInputStream).Methods(http.MethodGet, http.MethodOptions)

	api.HandleFunc("/projects/{projectId}/user-inputs/pending", s.handlePendingInputs).Methods(http.MethodGet, http.MethodOptions)
	api.HandleFunc("/projects/{projectId}/reviews/{jobId}/documents", s.handleReviewDocument).Methods(http.MethodGet, http.MethodOptions)
	api.HandleFunc("/projects/{projectId}/reviews/{jobId}/respond", s.handleReviewResponse).Methods(http.MethodPost, http.MethodOptions)

	api.HandleFunc("/projects/{projectId}/user-inputs/{jobId}", s.handleInputDetails).Methods(http.MethodGet, http.MethodOptions)

	for _, route := range inputService.GetRoutes() {
		r.HandleFunc(route.Path, route.Handler).Methods(route.Method, http.MethodOptions)
	}

	r.Handle("/", http.RedirectHandler("/project/c2/", http.StatusFound)).Methods(http.MethodGet, http.MethodHead)
	if s.cfg.StaticFS != nil {
		r.PathPrefix("/").Handler(spaHandler(s.cfg.StaticFS))
	}
	return r
}

func (s *Server) corsMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		origin := r.Header.Get("Origin")
		allowed := allowedOrigin(origin, s.cfg.CORSOrigins)
		if allowed != "" {
			w.Header().Set("Access-Control-Allow-Origin", allowed)
			w.Header().Set("Vary", "Origin")
			w.Header().Set("Access-Control-Allow-Credentials", "true")
			w.Header().Set("Access-Control-Allow-Headers", "Authorization, Content-Type, X-Requested-With, If-Match")
			w.Header().Set("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS")
		}
		if r.Method == http.MethodOptions {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		next.ServeHTTP(w, r)
	})
}

func allowedOrigin(origin string, configured []string) string {
	if len(configured) == 0 {
		configured = []string{"http://localhost:3000", "http://127.0.0.1:3000"}
	}
	for _, candidate := range configured {
		candidate = strings.TrimSpace(candidate)
		if candidate == "*" {
			return "*"
		}
		if origin != "" && strings.EqualFold(candidate, origin) {
			return origin
		}
	}
	return ""
}
