package testjobdb

import (
	"context"
	"crypto/sha256"
	"strings"

	"github.com/colony-2/jobdb/pkg/jobdb"
	"github.com/colony-2/jobdb/pkg/jobdb/projectcatalog"
	"github.com/segmentio/ksuid"
)

type fixtureProjects struct {
	*projectcatalog.Service
	ids map[string]string
}

// Projects installs a fixture catalog. Map legacy fixture tenant IDs only at
// the catalog boundary, leaving resource keys and retained history unchanged.
func Projects(tenants ...string) jobdb.ProjectControl {
	projects := &fixtureProjects{
		Service: &projectcatalog.Service{Store: &projectcatalog.MemoryStore{}},
		ids:     make(map[string]string, len(tenants)),
	}
	seeds := make([]projectcatalog.Seed, 0, len(tenants))
	for _, tenant := range tenants {
		if _, exists := projects.ids[tenant]; exists {
			continue
		}
		id := tenant
		if _, err := ksuid.Parse(id); err != nil && id != "0" && id != "c2" {
			digest := sha256.Sum256([]byte(id))
			id = ksuid.KSUID(digest[:20]).String()
		}
		projects.ids[tenant] = id
		seeds = append(seeds, projectcatalog.Seed{ID: id, Name: "fixture-" + strings.ToLower(id)})
	}
	admin := jobdb.WithProjectAdministration(context.Background(), func(context.Context) error { return nil })
	if err := projects.Install(admin, projectcatalog.Installation{
		Manifest: projectcatalog.InstallationDigest([]byte("Cortex test fixture")), Seeds: seeds,
	}); err != nil {
		panic(err)
	}
	return projects
}

func (projects *fixtureProjects) catalogID(id string) string {
	if key, exists := projects.ids[id]; exists {
		return key
	}
	return id
}

func (projects *fixtureProjects) CheckProject(ctx context.Context, id string) error {
	return projects.Service.CheckProject(ctx, projects.catalogID(id))
}

func (projects *fixtureProjects) AdmitWrite(ctx context.Context, id string) error {
	return projects.Service.AdmitWrite(ctx, projects.catalogID(id))
}
