import type { RecipeJob } from './types';
import type { UserInputDetails } from './services/inputActivityService';
import { API_BASE } from './apiBase';
import { APIError, type InputArtifact } from './api';
import { parseJobJSON } from './jobJSON';

export interface HistoryValue { present: boolean; raw?: unknown; source?: string }
export interface HistoryDiagnostic { code: string; message: string; entry_id?: string; ordinal?: number }
export interface HistoryEntry {
  entry_id: string; request_id?: string; kind: string; title: HistoryValue; summary: HistoryValue;
  state: string; state_evidence?: string[]; requested_at: HistoryValue;
  locator: { invocation_id: string; generation_ordinal?: number; collection_invocation_ids?: string[]; collection_ordinals?: number[]; accepted_ordinal?: number; job_attempt?: number; task_attempt?: number; path?: string; story_node_id?: string };
  form_fields: Record<string, unknown>; accepted_response: HistoryValue; response_source: string;
  actor: { receipt?: unknown; legacy_user_id: HistoryValue; provenance: string };
  review_attachments?: { request: HistoryMember[] | null; response: HistoryMember[] | null };
  diagnostics?: HistoryDiagnostic[];
}
export interface ConversationSection<T> { availability: 'available' | 'unavailable'; value?: T; diagnostic?: string; observed_at?: string; attempt_ordinal?: number }
export interface ChildMessage {
  id: string; ordinal: number; at?: string; job_id: string; title: string;
  kind: 'submission' | 'wait' | 'result'; state?: string;
  result?: { type?: string; message?: string }; completion?: boolean;
}
export interface HistoryPage {
  thread_cursor?: string;
  child_activity?: { messages: ChildMessage[]; incomplete?: boolean };
  current_input_entry_id?: string;
  current_input?: UserInputDetails | null;
  review_id?: string;
  input_artifacts?: InputArtifact[];
  activity?: ConversationSection<RecipeJob>; final_documents?: ConversationSection<FinalDocuments>;
  merges?: HistoryMerge[]; events?: HistoryEvent[]; publication_coverage?: string;
  snapshot_revision: number; tenant_id: string; job_id: string; entries: HistoryEntry[];
  next_page_token?: string; snapshot_token: string; observed_at: string; completeness: string; diagnostics?: HistoryDiagnostic[];
}
export interface HistoryMember {
  artifact_id: string; ref: unknown; original_ref?: unknown; resolution_source?: string;
  associations: { kind: string; source: string }[]; availability: string; reason?: string;
}
export interface HistoryDetail extends HistoryEntry {
  snapshot_revision: number; raw_form?: unknown; raw_accepted_output?: unknown;
  request_manifest: HistoryMember[]; response_manifest: HistoryMember[];
  snapshot_token: string; observed_at: string; completeness: string;
  actionability: { actionable: boolean; observation: string; observed_at: string; reason?: string };
}
function base(tenant: string, job: string) {
  return `${API_BASE}/projects/${encodeURIComponent(tenant)}/jobs/${encodeURIComponent(job)}/conversation`;
}
async function read<T>(url: string, signal?: AbortSignal, unchanged?: T): Promise<T> {
  return readResponse(await fetch(url, { signal }), unchanged);
}
async function readResponse<T>(response: Response, unchanged?: T): Promise<T> {
  if (response.status === 204 && unchanged !== undefined) return unchanged;
  const text = await response.text();
  if (!response.ok) {
    let error = text, code: string | undefined;
    try { const body = JSON.parse(text); error = body.error || text; code = body.code; } catch { /* raw transport error */ }
    throw new APIError(error, response.status, code);
  }
  return parseJobJSON(text) as T;
}
type ConversationWirePage = HistoryPage & { reused_entries?: number; child_activity_only?: boolean };

export async function getConversation(tenant: string, job: string, options: { previousThread?: HistoryPage; thread?: boolean; onParent?: (page: HistoryPage) => void; pageToken?: string; pageSize?: number; includeSections?: boolean; includeReviewAttachments?: boolean; reviewId?: string; signal?: AbortSignal } = {}): Promise<HistoryPage> {
  const query = new URLSearchParams({ page_size: String(options.pageSize ?? 50) });
  if (options.thread) query.set('thread','true');
  if (options.includeSections === false) query.set('include_sections', 'false');
  if (options.includeReviewAttachments) query.set('include_review_attachments', 'true');
  if (options.reviewId) query.set('review_id', options.reviewId);
  if (options.pageToken) query.set('page_token', options.pageToken);
  const prior = options.previousThread;
  const cached = options.thread && prior?.thread_cursor && prior.tenant_id === tenant && prior.job_id === job ? prior : undefined;
  if (cached) query.set('since_snapshot', cached.thread_cursor!);
  const onParent = options.thread ? options.onParent : undefined;
  if (onParent) query.set('thread_format', 'ndjson');
  const response = await fetch(`${base(tenant, job)}?${query}`, { signal: options.signal });
  if (onParent && response.ok && response.headers.get('Content-Type')?.split(';')[0] === 'application/x-ndjson') {
    return readThreadFrames(response, tenant, job, cached, onParent, options.signal);
  }
  const page = await readResponse<ConversationWirePage>(response, cached);
  if (page === cached) return cached;
  if (page.child_activity_only) {
    if (!cached || page.tenant_id !== tenant || page.job_id !== job || !page.thread_cursor || !Array.isArray(page.child_activity?.messages)) {
      throw new Error('Invalid child activity refresh');
    }
    return { ...cached, thread_cursor: page.thread_cursor, child_activity: page.child_activity };
  }
  return validatePage(page, tenant, job, cached);
}

function validatePage(page: ConversationWirePage, tenant: string, job: string, cached?: HistoryPage): HistoryPage {
  if (page.tenant_id !== tenant || page.job_id !== job || !Array.isArray(page.entries)) throw new Error('History response does not match the selected job');
  if (page.activity?.value && (page.activity.value.tenant_id !== tenant || page.activity.value.job_id !== job)) throw new Error('Activity does not match the selected job');
  if (page.final_documents?.value && page.final_documents.value.job_id !== job) throw new Error('Returned documents do not match the selected job');
  if (page.current_input && page.current_input.jobId !== job) throw new Error('Input request does not match the selected job');
  if (page.reused_entries !== undefined) {
    const count = page.reused_entries;
    if (!cached || !Number.isSafeInteger(count) || count < 0 || count > cached.entries.length) throw new Error('Invalid cached thread range');
    const { reused_entries, ...updated } = page;
    return { ...updated, entries: [...cached.entries.slice(0, count), ...page.entries] };
  }
  return page;
}

type ThreadFrame = { phase: 'parent'; page: ConversationWirePage }
  | { phase: 'complete'; tenant_id: string; job_id: string; thread_cursor?: string; child_activity: NonNullable<HistoryPage['child_activity']> };

async function readThreadFrames(response: Response, tenant: string, job: string, cached: HistoryPage | undefined, onParent: (page: HistoryPage) => void, signal?: AbortSignal): Promise<HistoryPage> {
  const reader = response.body?.getReader();
  if (!reader) throw new Error('Missing thread response body');
  const decoder = new TextDecoder();
  let pending = '';
  let parent: HistoryPage | undefined;
  let terminal: HistoryPage | undefined;
  try {
    while (true) {
      const { value, done } = await reader.read();
      signal?.throwIfAborted();
      if (done) break;
      pending += decoder.decode(value, { stream: true });
      let newline: number;
      while ((newline = pending.indexOf('\n')) !== -1) {
        const frame = parseJobJSON(pending.slice(0, newline)) as ThreadFrame;
        pending = pending.slice(newline + 1);
        if (!terminal && !parent && frame.phase === 'parent' && frame.page && !frame.page.child_activity && !frame.page.child_activity_only && !frame.page.thread_cursor) {
          parent = validatePage(frame.page, tenant, job, cached);
          onParent(parent);
        } else if (!terminal && frame.phase === 'complete' && (parent || cached) && frame.tenant_id === tenant && frame.job_id === job &&
          (typeof frame.thread_cursor === 'string' || (parent && frame.thread_cursor === undefined)) && Array.isArray(frame.child_activity?.messages)) {
          terminal = { ...(parent ?? cached!), thread_cursor: frame.thread_cursor, child_activity: frame.child_activity };
        } else {
          throw new Error('Invalid thread frame');
        }
      }
    }
    if (pending || decoder.decode() || !terminal) throw new Error('Incomplete thread response');
    return terminal;
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
export function getConversationEntry(tenant: string, job: string, entry: string, options: { snapshotToken?: string; signal?: AbortSignal } = {}): Promise<HistoryDetail> {
  const query = new URLSearchParams({ entry_id: entry });
  if (options.snapshotToken) query.set('snapshot_token', options.snapshotToken);
  return read<HistoryDetail>(`${base(tenant, job)}/entry?${query}`, options.signal).then(detail => {
    if (detail.entry_id !== entry) throw new Error('History response does not match the selected occurrence');
    return detail;
  });
}
export function conversationArtifactURL(tenant: string, job: string, entry: string, member: string, snapshotToken?: string) {
  const query = new URLSearchParams({ entry_id: entry, artifact_id: member });
  if (snapshotToken) query.set('snapshot_token', snapshotToken);
  return `${base(tenant, job)}/artifact?${query}`;
}

// Legacy links identify a frozen request rather than a durable occurrence.
// Refuse ambiguous reused requests instead of substituting any live form.
export async function getConversationRequest(tenant: string, job: string, request: string, signal?: AbortSignal): Promise<HistoryDetail> {
  let page = await getConversation(tenant, job, { signal });
  const snapshot = page.snapshot_token;
  let matches = page.entries.filter(entry => entry.request_id === request || entry.entry_id === request);
  while (page.next_page_token) {
    page = await getConversation(tenant, job, { pageToken: page.next_page_token, signal });
    matches = [...matches, ...page.entries.filter(entry => entry.request_id === request || entry.entry_id === request)];
  }
  if (matches.length !== 1) throw new Error(matches.length ? 'Request identity is ambiguous; open its occurrence link.' : 'The selected request is not retained.');
  return getConversationEntry(tenant, job, matches[0].entry_id, { snapshotToken: snapshot, signal });
}

export interface HistoryMerge {
  entry_id: string; tenant_id: string; job_id: string; job_attempt: number; task_attempt: number;
  invocation_id: string; result_ordinal: number; operation: string; completed_at?: string;
  evidence_availability: string; candidate_sha?: string; candidate_subject?: string | null;
  publication_branch?: string; publication_disposition?: string;
}
export interface HistoryEvent { ordinal: number; invocation_id: string; kind: string; entry_id: string }
export interface FinalDocument {
  alias: string; resolution: string; diagnostic?: string; ref: unknown; raw?: unknown;
  producer?: { jobId: string; taskOrdinal: number; name: string; sizeBytes?: number };
}
export interface ResultDocument {
  document_id: string; title?: string; description?: string; diagnostic?: string;
}
export type ConversationResult = {summary: string} & (
  {type: 'result/v1'; documents: ResultDocument[]} | {type?: undefined}
);
export interface FinalDocuments {
  job_id: string; attempt_ordinal?: number; manifest_id?: string; state: string;
  documents?: FinalDocument[]; diagnostic?: string; result?: ConversationResult;
}
export async function getFinalDocuments(tenant: string, job: string, signal?: AbortSignal): Promise<FinalDocuments | {status: 'pending'}> {
  const result = await read<FinalDocuments | {status:'pending'}>(`${base(tenant,job).replace(/\/conversation$/, '')}/final-documents`, signal);
  if ('status' in result && result.status === 'pending') return result;
  const manifest = result as FinalDocuments;
  if (manifest.job_id !== job || !Array.isArray(manifest.documents) || !manifest.manifest_id) throw new Error('Returned documents do not match the selected job');
  return manifest;
}
export function finalDocumentURL(tenant: string, job: string, manifest: string, alias: string) {
  const query = new URLSearchParams({manifest_id:manifest, alias});
  return `${base(tenant,job).replace(/\/conversation$/, '')}/final-documents/document?${query}`;
}
