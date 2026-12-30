package cortex

import (
	"context"
	"io/fs"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/colony-2/c2j/pkg/input"
	"github.com/colony-2/c2j/pkg/jobinspect"
	"github.com/colony-2/jobdb/pkg/jobdb"
	jobworkflow "github.com/colony-2/jobdb/pkg/workflow"
)

const defaultTenantID = "c2"
const DefaultPulseURL = "http://localhost:8080"

type Config struct {
	Addr              string
	JobDBURL          string
	PulseURL          string
	WorkingDir        string
	DefaultTenantID   string
	CORSOrigins       []string
	StaticFS          fs.FS
	HTTPClient        *http.Client
	Logger            *slog.Logger
	ReadOnlyJobLabels bool
	// AuthorizeJobLabelEdit optionally authorizes this request for the exact
	// tenant and job. Without it, eligible visible jobs can be edited by any viewer.
	AuthorizeJobLabelEdit func(*http.Request, jobdb.JobKey) bool
	// Deprecated: retained for Go configuration compatibility; saved diff reads do not reconstruct Git history.
	Changes jobinspect.ChangesConfig

	JobDBCapabilitiesFile string
}

type crashConcernRuntime interface {
	ClearCrashConcern(context.Context, jobdb.ClearCrashConcernRequest) error
}

type Server struct {
	threadCursors     threadCursorCache
	crashConcern      crashConcernRuntime
	timing            pendingTiming
	cfg               Config
	engine            jobworkflow.Engine
	jobDeletion       jobdb.JobDeletionRuntime
	jobLabels         jobdb.ConsumerRuntime
	chapters          chapterReader
	documentClient    *http.Client
	leaseEvents       jobdb.LeaseEventReader
	workspaceDiff     func(string) (jobinspect.WorkspaceDiffAPI, error)
	router            http.Handler
	story             storyService
	inputs            inputRuntime
	history           input.HistoryService
	cells             jobdb.CellRuntime
	catalog           projectCatalog
	configuration     jobdb.ConfigurationAdmin
	cellConfiguration jobdb.CellConfigurationAdmin
	cellDefaults      jobdb.ConfigurationAdmin
	callerCells       jobdb.CellRuntime
	callerSubmission  jobworkflow.Engine
	secretAdmin       secretAdmin
	callerCellSecrets jobdb.CellSecretAdmin
	tenantSecretNames func(context.Context, string) ([]string, error)
	logger            *slog.Logger
	started           time.Time

	callerCellRestore      jobdb.CellRestoreRuntime
	cellLifecycleConfirmed bool
}

func normalizeConfig(cfg Config) Config {
	if strings.TrimSpace(cfg.PulseURL) == "" {
		cfg.PulseURL = DefaultPulseURL
	}
	if strings.TrimSpace(cfg.Addr) == "" {
		cfg.Addr = ":8080"
	}
	if strings.TrimSpace(cfg.WorkingDir) == "" {
		cfg.WorkingDir = "."
	}
	abs, err := filepath.Abs(cfg.WorkingDir)
	if err == nil {
		cfg.WorkingDir = abs
	}
	if strings.TrimSpace(cfg.DefaultTenantID) == "" {
		cfg.DefaultTenantID = defaultTenantID
	}
	if cfg.Logger == nil {
		cfg.Logger = slog.New(slog.NewTextHandler(os.Stderr, nil))
	}
	return cfg
}

func envOrDefault(name string, fallback string) string {
	if value := strings.TrimSpace(os.Getenv(name)); value != "" {
		return value
	}
	return fallback
}

func SplitCSV(value string) []string {
	parts := strings.Split(value, ",")
	out := make([]string, 0, len(parts))
	for _, part := range parts {
		part = strings.TrimSpace(part)
		if part != "" {
			out = append(out, part)
		}
	}
	return out
}
