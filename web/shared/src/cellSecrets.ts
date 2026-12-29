import { API_BASE } from './apiBase';

export interface CellSecretOverride { name: string; revision: string }
export type CellSecretMutation = { name: string } & (
  { operation: 'add'; value: string } |
  { operation: 'replace'; value: string; revision: string } |
  { operation: 'remove'; revision: string }
);

export class CellSecretRequestError extends Error {
  constructor(readonly status: number) { super('Cell secret request failed'); }
}

function overridesURL(projectId: string, cellId: string) {
  return `${API_BASE}/projects/${encodeURIComponent(projectId)}/cells/${encodeURIComponent(cellId)}/secret-overrides`;
}

export async function listCellSecretOverrides(projectId: string, cellId: string, signal: AbortSignal): Promise<CellSecretOverride[]> {
  const response = await fetch(overridesURL(projectId, cellId), { signal, cache: 'no-store', redirect: 'error' });
  if (response.status !== 200) throw new CellSecretRequestError(response.status);
  const { overrides } = await response.json() as { overrides: CellSecretOverride[] };
  if (!Array.isArray(overrides) || !overrides.every(item => item && typeof item.name === 'string' && item.name && typeof item.revision === 'string' && item.revision)) {
    throw new CellSecretRequestError(502);
  }
  return overrides.map(({ name, revision }) => ({ name, revision }));
}

export async function mutateCellSecretOverride(projectId: string, cellId: string, input: CellSecretMutation, signal: AbortSignal): Promise<void> {
  const response = await fetch(overridesURL(projectId, cellId), {
    method: 'POST', signal, cache: 'no-store', redirect: 'error', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input),
  });
  if (response.status !== 204) throw new CellSecretRequestError(response.status);
}
