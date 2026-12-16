package cortexcli

import (
	"bytes"
	"context"
	"github.com/colony-2/colony2/server/internal/testjobdb"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/colony-2/colony2/server/internal/cortex"
	"github.com/colony-2/jobdb/pkg/jobdb/runtime/remote"
	"github.com/colony-2/jobdb/pkg/jobdb/runtime/toy"
	"github.com/spf13/cobra"
)

func cleanEnv(t *testing.T) {
	t.Helper()
	for _, name := range []string{"C2J_JOBDB", "JOBDB_URL", "CORTEX_TENANT_ID", "CORTEX_PULSE_URL", "CORTEX_ADDR", "CORTEX_WORKING_DIR", "CORTEX_CORS_ORIGINS"} {
		t.Setenv(name, "")
	}
}

func configDir(t *testing.T, config string) string {
	t.Helper()
	root := t.TempDir()
	if err := os.MkdirAll(filepath.Join(root, ".c2"), 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, ".c2", "config.yaml"), []byte(config), 0644); err != nil {
		t.Fatal(err)
	}
	return root
}

func TestConnectionPrecedenceAndCobraCommands(t *testing.T) {
	for _, tc := range []struct {
		name      string
		args      []string
		env, want string
	}{
		{"root flag", []string{"--jobdb", "http://flag:9047"}, "http://env:9047", "http://flag:9047"},
		{"serve flag", []string{"serve", "--jobdb=http://flag:9047/"}, "", "http://flag:9047"},
		{"inherited flag", []string{"--jobdb", "http://flag:9047", "serve"}, "", "http://flag:9047"},
		{"environment", []string{"serve"}, "http://env:9047", "http://env:9047"},
		{"project config", nil, "", "http://config:9047"},
		{"legacy URI", []string{"--jobdb-url", "http://legacy:9047/c2"}, "", "http://legacy:9047"},
		{"legacy root", []string{"--jobdb-url", "http://legacy:9047", "--tenant-id", "old"}, "", "http://legacy:9047"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			cleanEnv(t)
			root := configDir(t, "jobdb: http://config:9047\n")
			t.Setenv("C2J_JOBDB", tc.env)
			called := false
			cmd := newCommand(Options{}, func(_ *cobra.Command, cfg cortex.Config) error {
				called = true
				if cfg.JobDBURL != tc.want || cfg.DefaultTenantID != "" {
					t.Fatalf("resolved config: %+v", cfg)
				}
				return nil
			})
			cmd.SetOut(io.Discard)
			var warnings bytes.Buffer
			cmd.SetErr(&warnings)
			cmd.SetArgs(append(tc.args, "--working-dir", root))
			if err := cmd.Execute(); err != nil {
				t.Fatal(err)
			}
			if !called {
				t.Fatal("server was not started")
			}
			if tc.name == "legacy URI" && !strings.Contains(warnings.String(), "ignoring the legacy tenant path") {
				t.Fatalf("legacy warning missing: %s", warnings.String())
			}
		})
	}
}

func TestReadOnlyJobLabelsFlag(t *testing.T) {
	for _, flag := range []string{"", "--read-only-job-labels"} {
		cleanEnv(t)
		called := false
		cmd := newCommand(Options{}, func(_ *cobra.Command, cfg cortex.Config) error {
			called = true
			if cfg.ReadOnlyJobLabels != (flag != "") {
				t.Fatalf("ReadOnlyJobLabels = %v for flag %q", cfg.ReadOnlyJobLabels, flag)
			}
			return nil
		})
		args := []string{"serve", "--jobdb", "http://db:9047"}
		if flag != "" {
			args = append(args, flag)
		}
		cmd.SetArgs(args)
		if err := cmd.Execute(); err != nil {
			t.Fatal(err)
		}
		if !called {
			t.Fatal("server was not started")
		}
	}
}

func TestPulseControllerAddress(t *testing.T) {
	for _, tc := range []struct{ name, env, flag, want string }{
		{"default", "", "", "http://localhost:8080"},
		{"environment", "http://remote:9000", "", "http://remote:9000"},
		{"flag", "http://remote:9000", "http://other:9001", "http://other:9001"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			cleanEnv(t)
			t.Setenv("CORTEX_PULSE_URL", tc.env)
			cmd := newCommand(Options{}, func(_ *cobra.Command, cfg cortex.Config) error {
				if cfg.PulseURL != tc.want {
					t.Fatalf("Pulse URL = %q, want %q", cfg.PulseURL, tc.want)
				}
				return nil
			})
			args := []string{"serve", "--jobdb", "http://db:9047/c2"}
			if tc.flag != "" {
				args = append(args, "--pulse-url", tc.flag)
			}
			cmd.SetArgs(args)
			if err := cmd.Execute(); err != nil {
				t.Fatal(err)
			}
		})
	}
}

func TestUsesC2JConfigDiscoveryAndCommandResolution(t *testing.T) {
	cleanEnv(t)
	root := configDir(t, "jobdb:\n  command: cat connection.txt\n")
	if err := os.WriteFile(filepath.Join(root, "connection.txt"), []byte("http://from-command:9047\n"), 0644); err != nil {
		t.Fatal(err)
	}
	nested := filepath.Join(root, "nested", "directory")
	if err := os.MkdirAll(nested, 0755); err != nil {
		t.Fatal(err)
	}
	cfg, _, err := resolveConnection(testjobdb.Context(context.Background()), cortex.Config{WorkingDir: nested}, "", "")
	if err != nil {
		t.Fatal(err)
	}
	if cfg.JobDBURL != "http://from-command:9047" {
		t.Fatalf("JobDB URL = %q", cfg.JobDBURL)
	}
}

func TestOverridesDoNotEvaluateConfigCommands(t *testing.T) {
	cleanEnv(t)
	root := configDir(t, "jobdb:\n  command: exit 99\n")
	for _, explicit := range []string{"http://localhost:9047/flag", ""} {
		t.Setenv("C2J_JOBDB", "http://localhost:9047/env")
		if _, _, err := resolveConnection(testjobdb.Context(context.Background()), cortex.Config{WorkingDir: root}, explicit, ""); err != nil {
			t.Fatal(err)
		}
	}
	t.Setenv("C2J_JOBDB", "")
	if _, _, err := resolveConnection(testjobdb.Context(context.Background()), cortex.Config{WorkingDir: root}, "", ""); err == nil {
		t.Fatal("config command failure was ignored")
	}
}

func TestInvalidTargetsAndFlagsFailBeforeServing(t *testing.T) {
	for _, args := range [][]string{
		{"--jobdb", "http://localhost:9047/a/b"},
		{"--jobdb", "http://localhost:9047/a%2Fb"}, {"--jobdb", "http://user:secret@localhost/c2"},
		{"--jobdb", "http://localhost/c2?token=secret"}, {"--jobdb", "http://localhost/c2#fragment"},
		{"--jobdb", "embed:///"}, {"--jobdb", "ftp://localhost/c2"},
		{"-jobdb", "http://localhost/c2"}, {"serve", "unexpected"}, {"unknown"},
		{"--jobdb", "http://localhost/c2", "--jobdb-url", "http://localhost"},
	} {
		t.Run(strings.Join(args, " "), func(t *testing.T) {
			cleanEnv(t)
			cmd := newCommand(Options{}, func(_ *cobra.Command, _ cortex.Config) error { t.Fatal("started with invalid flags"); return nil })
			cmd.SetOut(io.Discard)
			cmd.SetErr(io.Discard)
			cmd.SetArgs(args)
			if err := cmd.Execute(); err == nil {
				t.Fatal("expected error")
			}
		})
	}
}

func TestHelpAndVersionDoNotRequireConfig(t *testing.T) {
	for _, args := range [][]string{{"--help"}, {"-h"}, {"serve", "--help"}, {"version"}, {"--version"}} {
		cleanEnv(t)
		var out bytes.Buffer
		cmd := newCommand(Options{Version: "v0.0.5"}, func(_ *cobra.Command, _ cortex.Config) error { t.Fatal("unexpected server start"); return nil })
		cmd.SetOut(&out)
		cmd.SetErr(&out)
		cmd.SetArgs(args)
		if err := cmd.Execute(); err != nil {
			t.Fatal(err)
		}
		if !strings.Contains(out.String(), "cortex") {
			t.Fatalf("output: %s", out.String())
		}
	}
}

func TestBareOriginReachesScopedJobDBEndpoints(t *testing.T) {
	cleanEnv(t)
	jobdb := httptest.NewServer(testjobdb.Handler(remote.NewServer(toy.New(toy.WithProjects(testjobdb.Projects("c2"))))))
	defer jobdb.Close()
	cmd := newCommand(Options{}, func(_ *cobra.Command, cfg cortex.Config) error {
		server, err := cortex.NewRemoteServer(cfg)
		if err != nil {
			return err
		}
		for _, path := range []string{"/api/projects/c2/jobs", "/api/projects/c2/user-inputs/pending"} {
			response := httptest.NewRecorder()
			server.ServeHTTP(response, httptest.NewRequest(http.MethodGet, path, nil))
			if response.Code != 200 {
				t.Fatalf("%s: %d %s", path, response.Code, response.Body.String())
			}
		}
		return nil
	})
	cmd.SetArgs([]string{"--jobdb", jobdb.URL})
	if err := cmd.Execute(); err != nil {
		t.Fatal(err)
	}
}
