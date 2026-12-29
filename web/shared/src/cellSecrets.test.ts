import { afterEach, expect, test, vi } from 'vitest';
import { API_BASE } from './apiBase';
import { listCellSecretOverrides, mutateCellSecretOverride } from './cellSecrets';

const signal = new AbortController().signal;
const canary = 'SYNTHETIC-SECRET-CANARY';

afterEach(() => vi.unstubAllGlobals());

test('lists metadata on the explicit cell route and drops unexpected fields', async () => {
  const fetch = vi.fn().mockResolvedValue(Response.json({ overrides: [{ name: 'key', revision: 'first', value: canary }] }));
  vi.stubGlobal('fetch', fetch);
  await expect(listCellSecretOverrides('project +', 'cell#1', signal)).resolves.toEqual([{ name: 'key', revision: 'first' }]);
  expect(fetch).toHaveBeenCalledExactlyOnceWith(`${API_BASE}/projects/project%20%2B/cells/cell%231/secret-overrides`, { signal, cache: 'no-store', redirect: 'error' });
});

test.each([403, 404, 501, 503])('does not interpret inventory failure %s as empty inventory', async status => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(canary, { status })));
  await expect(listCellSecretOverrides('project', 'cell', signal)).rejects.toMatchObject({ status, message: 'Cell secret request failed' });
});

test('sends secret values only in a JSON POST and does not read conflict bodies', async () => {
  const fetch = vi.fn().mockResolvedValue(new Response(canary, { status: 412 }));
  vi.stubGlobal('fetch', fetch);
  const input = { operation: 'replace', name: 'key', value: canary, revision: 'old' } as const;
  await expect(mutateCellSecretOverride('project', 'cell', input, signal)).rejects.toMatchObject({ status: 412, message: 'Cell secret request failed' });
  expect(fetch).toHaveBeenCalledExactlyOnceWith(`${API_BASE}/projects/project/cells/cell/secret-overrides`, {
    method: 'POST', signal, cache: 'no-store', redirect: 'error', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input),
  });
});
