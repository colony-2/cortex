package cortex

import (
	"encoding/json"
	"errors"
	"io"
	"mime"
	"net/http"

	"github.com/colony-2/c2j/pkg/joblabel"
	"github.com/colony-2/c2j/pkg/recipejob"
	"github.com/colony-2/jobdb/pkg/jobdb"
	"github.com/gorilla/mux"
)

func withVerifiedLabelDisplay(job recipejob.RecipeJob) recipejob.RecipeJob {
	if len(job.Labels) == 0 && !job.LabelsComplete {
		job.LabelsProjection = joblabel.ProjectionUnknown
	}
	return job
}

func (s *Server) canEditJobLabels(request *http.Request, key jobdb.JobKey) bool {
	_, hasEditor := s.jobLabels.(jobdb.JobMetadataRuntime)
	return hasEditor && !s.cfg.ReadOnlyJobLabels && key.TenantId != "" && key.JobId != "" &&
		(s.cfg.AuthorizeJobLabelEdit == nil || s.cfg.AuthorizeJobLabelEdit(request, key))
}

func (s *Server) visibleRecipeJobForLabels(request *http.Request, key jobdb.JobKey) error {
	page, err := recipejob.ListRecipeJobs(request.Context(), s.engine, recipejob.ListRecipeJobsRequest{
		TenantID: key.TenantId,
		JobIDs:   []string{key.JobId},
		Stores:   []jobdb.JobStore{jobdb.JobStoreActive, jobdb.JobStoreArchived},
		PageSize: 1,
	})
	if err != nil {
		return err
	}
	for _, job := range page.Jobs {
		if job.TenantID == key.TenantId && job.JobID == key.JobId {
			return nil
		}
	}
	return recipejob.ErrJobNotFound
}

func (s *Server) labelEditAllowed(request *http.Request, key jobdb.JobKey) bool {
	return s.canEditJobLabels(request, key) && s.visibleRecipeJobForLabels(request, key) == nil
}

func (s *Server) handleJobLabel(response http.ResponseWriter, request *http.Request) {
	response.Header().Set("Cache-Control", "no-store")
	key := jobdb.JobKey{TenantId: s.tenantID(request), JobId: mux.Vars(request)["jobId"]}
	if !s.canEditJobLabels(request, key) {
		writeJSON(response, http.StatusForbidden, errorResponse{Code: "job_label_edit_denied", Error: "Not authorized to edit labels on this job."})
		return
	}
	if err := s.visibleRecipeJobForLabels(request, key); err != nil {
		writeError(response, err)
		return
	}
	s.handleVisibleJobLabel(response, request)
}

func (s *Server) handleVisibleJobLabel(response http.ResponseWriter, request *http.Request) {
	key := jobdb.JobKey{TenantId: s.tenantID(request), JobId: mux.Vars(request)["jobId"]}
	ctx := request.Context()
	if request.Method == http.MethodGet {
		labelKey := request.URL.Query().Get("key")
		if err := joblabel.ValidateKey(labelKey); err != nil {
			writeHTTPError(response, http.StatusBadRequest, err)
			return
		}
		state, err := joblabel.GetJobLabel(ctx, s.jobLabels, key, labelKey)
		if err != nil {
			writeError(response, err)
			return
		}
		writeJSON(response, http.StatusOK, state)
		return
	}
	contentType, _, _ := mime.ParseMediaType(request.Header.Get("Content-Type"))
	if contentType != "application/json" {
		writeHTTPError(response, http.StatusUnsupportedMediaType, joblabel.ErrInvalidEdit)
		return
	}
	decoder := json.NewDecoder(http.MaxBytesReader(response, request.Body, 8<<10))
	var edit joblabel.Edit
	if err := decoder.Decode(&edit); err != nil {
		writeHTTPError(response, http.StatusBadRequest, joblabel.ErrInvalidEdit)
		return
	}
	if decoder.Decode(new(any)) != io.EOF {
		writeHTTPError(response, http.StatusBadRequest, joblabel.ErrInvalidEdit)
		return
	}
	var state joblabel.State
	var err error
	if edit.Action == "set" {
		state, err = joblabel.SetJobLabel(ctx, s.jobLabels, key, edit.Key, *edit.Value, *edit.Color, *edit.ExpectedVersion)
	} else {
		state, err = joblabel.RemoveJobLabel(ctx, s.jobLabels, key, edit.Key, *edit.ExpectedVersion)
	}
	switch {
	case err == nil:
		writeJSON(response, http.StatusOK, state)
	case errors.Is(err, jobdb.ErrConflict):
		writeJSON(response, http.StatusConflict, errorResponse{Code: "job_label_conflict", Error: "The label changed before the edit was saved."})
	case errors.Is(err, jobdb.ErrJobMetadataUnsupported):
		writeJSON(response, http.StatusNotImplemented, errorResponse{Code: "job_label_unsupported", Error: "This JobDB does not support label edits."})
	case errors.Is(err, jobdb.ErrJobNotFound), errors.Is(err, jobdb.ErrLeasePermissionDenied):
		writeError(response, err)
	default:
		if _, _, known := jobdb.CellErrorStatus(err); known {
			writeError(response, err)
			return
		}
		s.logger.Warn("Job label write outcome uncertain", "tenant", key.TenantId, "job", key.JobId)
		writeJSON(response, http.StatusBadGateway, errorResponse{Code: "job_label_write_uncertain", Error: "Could not confirm whether the label edit was saved."})
	}
}
