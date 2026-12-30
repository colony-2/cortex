import { API_BASE } from './apiBase';
import { parseJobJSON, stringifyJobJSON } from './jobJSON';

export type AdminKind = 'hooks' | 'configs' | 'git' | 'secrets';
export interface AdminEntry { name: string; value?: unknown; source?: string; tenant?: unknown; local?: unknown; selector?: boolean }
export interface AdminSnapshot {
  revision: string;
  tenantRevision?: string;
  hooks: AdminEntry[];
  configs: AdminEntry[];
  git: AdminEntry[];
  secretReferences: string[];
  secretNames?: string[];
  secretWrites: boolean;
  repository?: string;
}
export interface AdminMutation { name: string; operation: 'set' | 'remove' | 'clear' | 'inherit'; value?: unknown; revision?: string; selector?: boolean }
export class AdminRequestError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}
function adminURL(tenant: string, kind?: AdminKind, cellId?: string, panel?: AdminKind) {
  return `${API_BASE}/projects/${encodeURIComponent(tenant)}/admin${kind ? `/${kind}` : ''}${cellId ? `?cellId=${encodeURIComponent(cellId)}` : ''}${panel ? `${cellId ? '&' : '?'}panel=${panel}` : ''}`;
}
async function check(response: Response, secret = false) {
  if (response.ok) return;
  // Secret responses are deliberately never echoed, even if a proxy upstream
  // accidentally includes credentials in its error body.
  if (secret) throw new Error('Secret update failed. Verify that JobDB has a writable secret store configured.');
  const body = await response.json().catch(() => ({}));
  throw new AdminRequestError(body.error || `Settings request failed (${response.status})`, response.status);
}
export async function getAdmin(tenant: string, cellId?: string, panel?: AdminKind): Promise<AdminSnapshot> {
  const response = await fetch(adminURL(tenant, undefined, cellId, panel), { cache: 'no-store' });
  await check(response);
  return parseJobJSON(await response.text()) as AdminSnapshot;
}
export async function updateAdmin(tenant: string, kind: AdminKind, input: AdminMutation, cellId?: string): Promise<void> {
  const response = await fetch(adminURL(tenant, kind, cellId), {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: stringifyJobJSON(input),
  });
  await check(response, kind === 'secrets');
}
