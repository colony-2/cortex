package cortex

import (
	"context"
	"errors"
	"log/slog"
	"slices"
	"time"

	"github.com/colony-2/c2j/pkg/recipejob"
	"github.com/colony-2/jobdb/pkg/jobdb"
)

const (
	inboxLeaseActivityBudget = 300 * time.Millisecond
	inboxLeaseBatchSize      = 100
	inboxLeaseMaxBatches     = 2
	inboxLeaseMaxPages       = 2
	inboxLeaseEventPageSize  = 200
)

type inboxLeasePage struct {
	updates map[string]time.Time
	err     error
	last    bool
}

func readInboxLeaseActivity(ctx context.Context, reader jobdb.LeaseEventReader, tenant string, jobs []recipejob.RecipeJob, logger *slog.Logger) map[string]time.Time {
	if reader == nil || len(jobs) == 0 || ctx.Err() != nil {
		return nil
	}
	ctx, cancel := context.WithTimeout(ctx, inboxLeaseActivityBudget)
	defer cancel()
	ids := make([]string, 0, min(len(jobs), inboxLeaseBatchSize*inboxLeaseMaxBatches))
	seen := make(map[string]bool, cap(ids))
	for _, job := range jobs {
		if job.TenantID == tenant && job.JobID != "" && !seen[job.JobID] {
			ids = append(ids, job.JobID)
			seen[job.JobID] = true
			if len(ids) == cap(ids) {
				break
			}
		}
	}

	results := make(chan inboxLeasePage, inboxLeaseMaxBatches*inboxLeaseMaxPages)
	active := 0
	for batch := range slices.Chunk(ids, inboxLeaseBatchSize) {
		active++
		go scanInboxLeaseBatch(ctx, reader, tenant, batch, results)
	}
	updates := make(map[string]time.Time)
	for active > 0 {
		select {
		case <-ctx.Done():
			if logger != nil && errors.Is(ctx.Err(), context.DeadlineExceeded) {
				logger.Debug("Inbox lease history cutoff reached")
			}
			return updates
		case result := <-results:
			if ctx.Err() != nil {
				return updates
			}
			if errors.Is(result.err, jobdb.ErrCellForbidden) || errors.Is(result.err, jobdb.ErrLeasePermissionDenied) {
				if logger != nil {
					logger.Debug("Inbox lease history denied")
				}
				return nil
			}
			if result.err != nil && logger != nil {
				logger.Debug("Inbox lease history unavailable")
			}
			for id, at := range result.updates {
				updates[id] = at
			}
			if result.last {
				active--
			}
		}
	}
	return updates
}

func scanInboxLeaseBatch(ctx context.Context, reader jobdb.LeaseEventReader, tenant string, ids []string, results chan<- inboxLeasePage) {
	request := jobdb.ListLeaseEventsRequest{
		TenantID: tenant, JobIDs: ids, PageSize: inboxLeaseEventPageSize,
		EventTypes: []jobdb.LeaseEventType{jobdb.LeaseEventAcquired, jobdb.LeaseEventRenewed},
	}
	unmatched := make(map[string]bool, len(ids))
	for _, id := range ids {
		unmatched[id] = true
	}
	for pageIndex := range inboxLeaseMaxPages {
		if ctx.Err() != nil {
			return
		}
		page, err := reader.ListLeaseEvents(ctx, request)
		if ctx.Err() != nil {
			return
		}
		if err != nil {
			results <- inboxLeasePage{err: err, last: true}
			return
		}
		updates := make(map[string]time.Time)
		for _, event := range page.Events {
			id := event.JobKey.JobId
			if event.JobKey.TenantId == tenant && unmatched[id] && !event.OccurredAt.IsZero() &&
				(event.EventType == jobdb.LeaseEventAcquired || event.EventType == jobdb.LeaseEventRenewed) {
				updates[id] = event.OccurredAt
				delete(unmatched, id)
			}
		}
		next := page.NextPageToken
		last := len(unmatched) == 0 || next == "" || next == request.PageToken || pageIndex+1 == inboxLeaseMaxPages
		results <- inboxLeasePage{updates: updates, last: last}
		if last {
			return
		}
		request.PageToken = next
	}
}
