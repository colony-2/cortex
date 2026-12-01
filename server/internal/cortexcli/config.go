package cortexcli

import (
	"context"
	"errors"
	"fmt"
	"net/url"
	"os"
	"strings"

	c2jconfig "github.com/colony-2/c2j/pkg/config"
	"github.com/colony-2/colony2/server/internal/cortex"
)

// Use c2j's loader for discovery, validation and command-valued settings.
// The CLI defaults and URI parser in c2j live under internal/, so only the
// connection adapter and precedence live here.
func resolveConnection(ctx context.Context, cfg cortex.Config, explicit, legacy string) (cortex.Config, bool, error) {
	raw := strings.TrimSpace(explicit)
	if raw == "" && strings.TrimSpace(legacy) != "" {
		raw = strings.TrimSpace(legacy)
	}
	if raw == "" {
		raw = strings.TrimSpace(os.Getenv("C2J_JOBDB"))
	}
	if raw == "" {
		raw = strings.TrimSpace(os.Getenv("JOBDB_URL"))
	}
	if raw == "" {
		project, err := c2jconfig.LoadProjectConfig(cfg.WorkingDir)
		if err != nil && !errors.Is(err, c2jconfig.ErrConfigNotFound) {
			return cfg, false, err
		}
		if project != nil {
			raw, err = project.JobDBURI(ctx)
			if err != nil {
				return cfg, false, err
			}
		}
	}
	if raw == "" {
		return cfg, false, fmt.Errorf("JobDB URL is required: use --jobdb, C2J_JOBDB, or jobdb in .c2/config.yaml")
	}
	target, err := url.Parse(raw)
	if err != nil || (target.Scheme != "http" && target.Scheme != "https") || target.Hostname() == "" {
		return cfg, false, fmt.Errorf("Cortex requires a remote JobDB URL: http(s)://host")
	}
	if target.User != nil || target.RawQuery != "" || target.ForceQuery || strings.Contains(raw, "#") {
		return cfg, false, fmt.Errorf("JobDB URL must not contain credentials, query parameters, or a fragment")
	}
	legacySegment := strings.TrimPrefix(target.Path, "/")
	if strings.Contains(legacySegment, "/") || (target.Path == "/" && target.EscapedPath() != "/") {
		return cfg, false, fmt.Errorf("JobDB URL must be an origin or have one legacy tenant path segment: http(s)://host")
	}
	cfg.JobDBURL = (&url.URL{Scheme: target.Scheme, Host: target.Host}).String()
	return cfg, legacySegment != "", nil
}
