import type { Page } from '@playwright/test';
import type { HistoryPage, InputFormConfig } from '@colony2/shared';
import { jobIdentity } from './cells';

export async function mockPendingReviewThread(page: Page, tenant: string, prompt: string, form: InputFormConfig & { request_id: string }) {
  const requestedAt = '2026-11-14T10:00:00Z';
  const entryId = 'review-occurrence';
  const snapshot: HistoryPage = {
    tenant_id: tenant, job_id: 'one', snapshot_revision: 1, snapshot_token: 'snapshot',
    observed_at: requestedAt, completeness: 'complete', input_artifacts: [],
    activity: { availability: 'available', value: {
      ...jobIdentity, tenant_id: tenant, job_id: 'one', status: 'READY', store: 'ACTIVE', prompt,
      job_type: 'build', recipe: 'fixture', created_at: requestedAt, available_at: requestedAt,
    } },
    current_input_entry_id: entryId,
    current_input: { jobId: 'one', status: 'pending', startTime: requestedAt, form },
    entries: [{
      entry_id: entryId, request_id: form.request_id, kind: 'review', state: 'pending',
      title: { present: true, raw: form.title }, summary: { present: false },
      requested_at: { present: true, raw: requestedAt },
      locator: { invocation_id: 'review-invocation', generation_ordinal: 1, collection_ordinals: [2] },
      form_fields: { ...form }, accepted_response: { present: false }, response_source: '',
      actor: { legacy_user_id: { present: false }, provenance: '' },
    }],
  };
  await page.route(`**/api/projects/${tenant}/jobs/one/conversation?*`, route => route.fulfill({ json: snapshot }));
  await page.route(`**/api/projects/${tenant}/user-inputs/pending`, route => route.fulfill({ json: [
    { ...jobIdentity, id: 'one', request_id: form.request_id, client_payload_revision: 1 },
  ] }));
}
