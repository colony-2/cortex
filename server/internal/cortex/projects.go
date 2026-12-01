package cortex

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"mime"
	"net/http"
	"net/url"
	"strings"

	storyapi "github.com/colony-2/c2j/pkg/story/api"
	"github.com/colony-2/jobdb/pkg/jobdb"
	"github.com/gorilla/mux"
)

type Project struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

type projectPage struct {
	Projects      []Project `json:"projects"`
	NextPageToken string    `json:"nextPageToken,omitempty"`
}

type projectCatalog interface {
	ListProjects(context.Context, jobdb.ListProjectsRequest) (jobdb.ListProjectsResponse, error)
	GetProject(context.Context, string) (jobdb.Project, error)
	CreateProject(context.Context, jobdb.CreateProjectRequest) (jobdb.ProjectCreation, error)
}

func projectJSON(record jobdb.Project) Project {
	return Project{ID: record.ID, Name: record.Name}
}

func writeCatalogError(w http.ResponseWriter, err error) {
	status, code, message := http.StatusServiceUnavailable, "project_unavailable", "Project catalog unavailable"
	switch {
	case errors.Is(err, jobdb.ErrProjectAccessDenied):
		status, code, message = http.StatusForbidden, "project_access_denied", "Project catalog access denied"
	case errors.Is(err, jobdb.ErrProjectNotFound):
		status, code, message = http.StatusNotFound, "project_not_found", "Project not found"
	case errors.Is(err, jobdb.ErrInvalidProject):
		status, code, message = http.StatusBadRequest, "invalid_project", "Invalid project request"
	case errors.Is(err, jobdb.ErrProjectConflict):
		status, code, message = http.StatusConflict, "project_conflict", "Project request conflicts with existing data"
	}
	writeJSON(w, status, map[string]string{"code": code, "message": message})
}

func (s *Server) handleProjectCatalog(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	id := mux.Vars(r)["projectId"]
	if r.Method != http.MethodGet && (r.Method != http.MethodPost || id != "") {
		allow := "GET"
		if id == "" {
			allow += ", POST"
		}
		w.Header().Set("Allow", allow)
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}
	if s.catalog == nil {
		writeCatalogError(w, jobdb.ErrProjectUnavailable)
		return
	}
	if r.Method == http.MethodPost {
		s.createProject(w, r)
		return
	}
	if id != "" {
		record, err := s.catalog.GetProject(r.Context(), id)
		if err != nil {
			writeCatalogError(w, err)
			return
		}
		if record.ID != id || record.Name == "" {
			writeCatalogError(w, jobdb.ErrProjectUnavailable)
			return
		}
		writeJSON(w, http.StatusOK, projectJSON(record))
		return
	}
	page, err := s.catalog.ListProjects(r.Context(), jobdb.ListProjectsRequest{
		PageSize: 50, PageToken: r.URL.Query().Get("pageToken"),
	})
	if err != nil {
		if errors.Is(err, jobdb.ErrProjectNotFound) {
			err = jobdb.ErrProjectUnavailable
		}
		writeCatalogError(w, err)
		return
	}
	result := projectPage{Projects: make([]Project, 0, len(page.Projects)), NextPageToken: page.NextPageToken}
	for _, record := range page.Projects {
		result.Projects = append(result.Projects, projectJSON(record))
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) createProject(w http.ResponseWriter, r *http.Request) {
	if !sameProjectOrigin(r) {
		writeCatalogError(w, jobdb.ErrProjectAccessDenied)
		return
	}
	mediaType, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if err != nil || mediaType != "application/json" {
		writeCatalogError(w, jobdb.ErrInvalidProject)
		return
	}
	var body struct {
		Name      string `json:"name"`
		RequestID string `json:"requestId"`
	}
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 8<<10))
	decoder.DisallowUnknownFields()
	if decoder.Decode(&body) != nil || decoder.Decode(new(any)) != io.EOF || strings.TrimSpace(body.Name) == "" || strings.TrimSpace(body.RequestID) == "" {
		writeCatalogError(w, jobdb.ErrInvalidProject)
		return
	}
	receipt, err := s.catalog.CreateProject(r.Context(), jobdb.CreateProjectRequest{Name: body.Name, RequestID: body.RequestID})
	if err != nil {
		if errors.Is(err, jobdb.ErrProjectNotFound) {
			err = jobdb.ErrProjectUnavailable
		}
		writeCatalogError(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, projectJSON(receipt.Project))
}

func sameProjectOrigin(r *http.Request) bool {
	if site := r.Header.Get("Sec-Fetch-Site"); site != "" && site != "same-origin" && site != "none" {
		return false
	}
	raw := r.Header.Get("Origin")
	if raw == "" {
		return true
	}
	origin, err := url.Parse(raw)
	if err != nil || origin.User != nil || origin.Path != "" || origin.ForceQuery || origin.RawQuery != "" || origin.Fragment != "" {
		return false
	}
	scheme := "http"
	if r.TLS != nil {
		scheme = "https"
	}
	return origin.Scheme == scheme && strings.EqualFold(origin.Host, r.Host)
}

type tenantProjectService struct {
	defaultTenantID string
}

func (s *tenantProjectService) GetProject(ctx context.Context, projectID string) (*storyapi.Project, error) {
	projectID = strings.TrimSpace(projectID)
	if projectID == "" {
		projectID = s.defaultTenantID
	}
	project := &storyapi.Project{
		ID: projectID,
	}
	return project, nil
}
