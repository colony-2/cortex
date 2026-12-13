package testjobdb

import (
	"context"
	"fmt"
	"os"

	"github.com/colony-2/jobdb/pkg/jobdb/runtime/sqlite"
)

func OpenRetainedSQLiteFixture(ctx context.Context, path string, tenants ...string) (*sqlite.Runtime, error) {
	report, err := sqlite.CheckGoalRetirement(ctx, path)
	if err != nil {
		return nil, fmt.Errorf("retained fixture preflight: %w (%+v)", err, report)
	}
	original, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	backup := path + ".backup"
	if err := os.WriteFile(backup, original, 0600); err != nil {
		return nil, err
	}
	converted, err := sqlite.RetireGoals(ctx, path, sqlite.RetirementOptions{Backup: backup, WritersStopped: true})
	if err != nil {
		return nil, fmt.Errorf("retained fixture conversion: %w (%+v)", err, converted)
	}
	return sqlite.NewFromConfig(ctx, sqlite.Config{DBPath: path, Projects: Projects(tenants...)})
}
