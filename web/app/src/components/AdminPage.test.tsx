import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, expect, it, vi } from 'vitest';
import { AdminRequestError, getAdmin, updateAdmin } from '@colony2/shared';
import type { AdminSnapshot } from '@colony2/shared';
import AdminPage, { AdminPanel } from './AdminPage';

vi.mock('@colony2/shared', async original => ({ ...await original<object>(), getAdmin: vi.fn(), updateAdmin: vi.fn() }));
const emptyHook = { perms: { jobdb: {} } };
const snapshot: AdminSnapshot = { revision: 'rev1', configs: [{ name: 'model', value: 'initial', source: 'tenant' }], hooks: [{ name: '.c2/hooks/build.yaml', source: 'tenant', tenant: emptyHook, value: emptyHook }], git: [], secretReferences: ['token'], secretWrites: true };
const tenantNotice = /can affect live grants for a valid hook when a worker later reads the updated policy and no applicable legacy repository override supplies the entry/;
const cellNotice = /does not change live worker grants while the worker switch is deferred/;
beforeEach(() => { vi.mocked(getAdmin).mockReset().mockResolvedValue(snapshot); vi.mocked(updateAdmin).mockReset().mockResolvedValue(); });
it('opens a deep-linked tab and sends a revision with configuration edits', async () => {
 render(<MemoryRouter initialEntries={['/admin?tab=configs']}><AdminPage projectId="tenant" /></MemoryRouter>);
 await screen.findByText('model');
 fireEvent.click(screen.getByRole('button', { name: 'Edit', exact: true }));
 const dialog = screen.getByRole('dialog');
 fireEvent.change(within(dialog).getByLabelText('Value (JSON)'), { target: { value: '"updated"' } });
 fireEvent.click(within(dialog).getByRole('button', { name: 'Save', exact: true }));
 await waitFor(() => expect(updateAdmin).toHaveBeenCalledWith('tenant', 'configs', { name: 'model', operation: 'set', value: 'updated', revision: 'rev1' }, undefined));
});
it('preserves JSON edits after a conflict and never silently overwrites', async () => {
 vi.mocked(updateAdmin).mockRejectedValue(new Error('Settings changed; refresh and review.'));
 render(<MemoryRouter><AdminPanel projectId="tenant" kind="configs" /></MemoryRouter>);
 fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
 fireEvent.change(screen.getByLabelText('Value (JSON)'), { target: { value: '"my edit"' } });
 fireEvent.click(screen.getByRole('button', { name: 'Save', exact: true }));
 await screen.findByText('Settings changed; refresh and review.');
 expect(screen.getByLabelText('Value (JSON)')).toHaveValue('"my edit"');
 expect(updateAdmin).toHaveBeenCalledTimes(1);
});
it('distinguishes clearing a cell policy from restoring tenant inheritance', async () => {
 vi.mocked(getAdmin).mockResolvedValue({ ...snapshot, tenantRevision: 'tenant1', hooks: [{ ...snapshot.hooks[0], source: 'cell', local: emptyHook }] });
 render(<MemoryRouter><AdminPanel projectId="tenant" cellId="cell-1" kind="hooks" /></MemoryRouter>);
 fireEvent.click(await screen.findByRole('button', { name: 'Clear permissions' }));
 expect(screen.getByText(cellNotice)).toBeVisible();
 expect(updateAdmin).not.toHaveBeenCalled();
 fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
 await waitFor(() => expect(updateAdmin).toHaveBeenCalledWith('tenant', 'hooks', { name: '.c2/hooks/build.yaml', operation: 'clear', revision: 'rev1' }, 'cell-1'));
 await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
 fireEvent.click(await screen.findByRole('button', { name: 'Inherit', exact: true }));
 expect(screen.getByText(cellNotice)).toBeVisible();
 expect(updateAdmin).toHaveBeenCalledTimes(1);
 fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
 await waitFor(() => expect(updateAdmin).toHaveBeenLastCalledWith('tenant', 'hooks', { name: '.c2/hooks/build.yaml', operation: 'inherit', revision: 'rev1' }, 'cell-1'));
});

it('reviews tenant Set, Clear and whole-entry Remove before any write', async () => {
 render(<MemoryRouter><AdminPanel projectId="tenant" kind="hooks" /></MemoryRouter>);
 for (const action of ['Edit', 'Clear permissions', 'Remove']) {
  fireEvent.click(await screen.findByRole('button', { name: action, exact: true }));
  const dialog = screen.getByRole('dialog');
  expect(within(dialog).getByText(tenantNotice)).toBeVisible();
  expect(within(dialog).queryByText(cellNotice)).not.toBeInTheDocument();
  if (action === 'Remove') {
   expect(within(dialog).getByText(/Delete the entire tenant entry/)).toBeVisible();
   expect(within(dialog).getByRole('button', { name: 'Remove setting' })).toBeEnabled();
  }
  fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
 }
 expect(updateAdmin).not.toHaveBeenCalled();
});

it('sends whole-entry Remove with the reviewed tenant revision after confirmation', async () => {
 render(<MemoryRouter><AdminPanel projectId="tenant" kind="hooks" /></MemoryRouter>);
 fireEvent.click(await screen.findByRole('button', { name: 'Remove', exact: true }));
 expect(updateAdmin).not.toHaveBeenCalled();
 fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Remove setting' }));
 await waitFor(() => expect(updateAdmin).toHaveBeenCalledExactlyOnceWith('tenant', 'hooks', { name: snapshot.hooks[0].name, operation: 'remove', revision: 'rev1' }, undefined));
});

it('discards a conflicting hook draft, does not retry and hides a failed refreshed view', async () => {
 vi.mocked(getAdmin).mockResolvedValueOnce(snapshot).mockRejectedValueOnce(new AdminRequestError('stored hook policy is invalid', 422));
 vi.mocked(updateAdmin).mockRejectedValueOnce(new AdminRequestError('revision mismatch', 409));
 render(<MemoryRouter><AdminPanel projectId="tenant" kind="hooks" /></MemoryRouter>);
 fireEvent.click(await screen.findByRole('button', { name: 'Clear permissions' }));
 fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
 await screen.findByText('Nothing was saved. Reload and review the current policy.');
 expect(updateAdmin).toHaveBeenCalledExactlyOnceWith('tenant', 'hooks', { name: snapshot.hooks[0].name, operation: 'clear', revision: 'rev1' }, undefined);
 expect(getAdmin).toHaveBeenCalledTimes(1);
 expect(screen.queryByText(snapshot.hooks[0].name)).not.toBeInTheDocument();
 fireEvent.click(screen.getByRole('button', { name: 'Refresh settings' }));
 await screen.findByText('stored hook policy is invalid');
 expect(screen.queryByRole('button', { name: 'Add hook policy' })).not.toBeInTheDocument();
});
it('shows tenant, override and effective values and removes with the local revision', async () => {
 vi.mocked(getAdmin).mockResolvedValue({ ...snapshot, revision: 'local1', tenantRevision: 'tenant1', configs: [{ name: 'model', tenant: 'initial', local: null, value: null, source: 'cell' }] });
 render(<MemoryRouter><AdminPanel projectId="other tenant" cellId="cell-1" kind="configs" /></MemoryRouter>);
 await screen.findByText('model');
 expect(getAdmin).toHaveBeenCalledWith('other tenant', 'cell-1', 'configs');
 expect(screen.getByText('"initial"')).toBeVisible();
 expect(screen.getAllByText('null')).toHaveLength(2);
 fireEvent.click(screen.getByRole('button', { name: 'Use tenant default' }));
 fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
 await waitFor(() => expect(updateAdmin).toHaveBeenCalledWith('other tenant', 'configs', { name: 'model', operation: 'remove', revision: 'local1' }, 'cell-1'));
});
it('shows stored tenant names without mixing in references or showing a warning', async () => {
 vi.mocked(getAdmin).mockResolvedValue({ ...snapshot, secretNames: ['unreferenced'] });
 render(<MemoryRouter><AdminPanel projectId="tenant" kind="secrets" /></MemoryRouter>);
 await screen.findByText('unreferenced');
 expect(getAdmin).toHaveBeenCalledWith('tenant', undefined, 'secrets');
 expect(screen.queryByText('token', { exact: true })).not.toBeInTheDocument();
 expect(screen.queryByText('Could not list stored tenant secrets')).not.toBeInTheDocument();
});
it('keeps JobDB names outside the Cortex write format visible without row actions', async () => {
 vi.mocked(getAdmin).mockResolvedValue({ ...snapshot, secretNames: ['bot.token', 'bot_token'] });
 render(<MemoryRouter><AdminPanel projectId="tenant" kind="secrets" /></MemoryRouter>);
 expect(await screen.findByText('bot.token', { exact: true })).toBeVisible();
 expect(screen.getByText('Read-only: Cortex cannot change secrets with this name.')).toBeVisible();
 expect(screen.getByText('bot_token', { exact: true })).toBeVisible();
 expect(screen.getByRole('button', { name: 'Remove', exact: true })).toBeEnabled();
 fireEvent.click(screen.getByRole('button', { name: 'Replace value', exact: true }));
 expect(within(screen.getByRole('dialog')).getByLabelText('Name')).toHaveValue('bot_token');
 expect(updateAdmin).not.toHaveBeenCalled();
});
it('distinguishes whitespace-only and space-padded names from an ordinary name', async () => {
 vi.mocked(getAdmin).mockResolvedValue({ ...snapshot, secretNames: [' ', ' release_token ', 'release_token'] });
 render(<MemoryRouter><AdminPanel projectId="tenant" kind="secrets" /></MemoryRouter>);
 const exact = { exact: true, normalizer: (text: string) => text };
 expect(await screen.findByText('" "', exact)).toBeVisible();
 expect(screen.getByText('" release_token "', exact)).toBeVisible();
 expect(screen.getByText('release_token', exact)).toBeVisible();
 expect(screen.getAllByText('Read-only: Cortex cannot change secrets with this name.')).toHaveLength(2);
 fireEvent.click(screen.getByRole('button', { name: 'Replace value', exact: true }));
 expect(within(screen.getByRole('dialog')).getByLabelText('Name')).toHaveValue('release_token');
});
it('warns only after an unavailable inventory and clears the warning after a successful empty refresh', async () => {
 render(<MemoryRouter><AdminPanel projectId="tenant" kind="secrets" /></MemoryRouter>);
 expect(screen.queryByText('Could not list stored tenant secrets')).not.toBeInTheDocument();
 await screen.findByText('Could not list stored tenant secrets');
 expect(screen.getByText('token', { exact: true })).toBeVisible();
 vi.mocked(getAdmin).mockResolvedValue({ ...snapshot, secretNames: [] });
 fireEvent.click(screen.getByRole('button', { name: 'Refresh', exact: true }));
 await screen.findByText('No stored tenant secrets');
 expect(screen.queryByText('token', { exact: true })).not.toBeInTheDocument();
 expect(screen.queryByText('Could not list stored tenant secrets')).not.toBeInTheDocument();
});
it('never fetches existing secret values, masks replacements and discards failed drafts', async () => {
 vi.mocked(updateAdmin).mockRejectedValue(new Error('Secret update failed.'));
 render(<MemoryRouter><AdminPanel projectId="tenant" kind="secrets" /></MemoryRouter>);
 await screen.findByText('token');
 expect(screen.getByText(/A reference is not proof that a secret exists/)).toBeVisible();
 fireEvent.click(screen.getByRole('button', { name: 'Replace value' }));
 const input = screen.getByLabelText('New secret value');
 expect(input).toHaveAttribute('type', 'password');
 expect(input).toHaveValue('');
 fireEvent.change(input, { target: { value: 'sensitive-new-value' } });
 fireEvent.click(screen.getByRole('button', { name: 'Save', exact: true }));
 await screen.findByText('Secret update failed.');
 expect(input).toHaveValue('');
 expect(screen.queryByText('sensitive-new-value')).not.toBeInTheDocument();
 expect(updateAdmin).toHaveBeenCalledWith('tenant', 'secrets', { name: 'token', operation: 'set', value: 'sensitive-new-value' }, undefined);
 fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
 fireEvent.click(screen.getByRole('button', { name: 'Add or replace secret' }));
 expect(screen.getByLabelText('New secret value')).toHaveValue('');
});
it('preserves an explicit null configuration and rejects accidental duplicate additions', async () => {
 vi.mocked(getAdmin).mockResolvedValue({ ...snapshot, configs: [{ name: 'nullable', value: null }] });
 render(<MemoryRouter><AdminPanel projectId="tenant" kind="configs" /></MemoryRouter>);
 fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
 expect(screen.getByLabelText('Value (JSON)')).toHaveValue('null');
 fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
 fireEvent.click(screen.getByRole('button', { name: 'Add config' }));
 fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'nullable' } });
 fireEvent.click(screen.getByRole('button', { name: 'Save', exact: true }));
 await screen.findByText('This name already exists. Edit the existing setting instead.');
 expect(updateAdmin).not.toHaveBeenCalled();
});
it('edits hook grants through fields while preserving restrictions and source trust', async () => {
 const policy = {
  perms: { jobdb: { secrets: { resolve: ['token'] }, jobs: { submit: true, cellNames: ['app'] }, cells: { create: true, cellNames: ['new-app'] } }, limit: { jobdb: { secrets: { resolve: ['token', 'extra'] }, jobs: { submit: true }, cells: { create: true } } } },
  source_trust: { 'jobdb.secrets.resolve': { token: { mode: 'commit', commit: 'a'.repeat(40) } }, 'jobdb.jobs.submit': { mode: 'candidate' }, 'jobdb.cells.create': { mode: 'commit', commit: 'b'.repeat(40) } },
 };
 vi.mocked(getAdmin).mockResolvedValue({ ...snapshot, hooks: [{ name: 'hooks/build.yaml', local: policy, value: policy, source: 'cell' }] });
 render(<MemoryRouter><AdminPanel projectId="tenant" cellId="cell-1" kind="hooks" /></MemoryRouter>);
 const preview = await screen.findByRole('region', { name: 'Editor preview — not live worker authority' });
 expect(within(preview).getByText(/Only commit aaaaa/)).toBeVisible();
 expect(document.querySelector('pre')).toBeNull();
 fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
 const dialog = screen.getByRole('dialog');
 expect(within(dialog).getByText(cellNotice)).toBeVisible();
 expect(updateAdmin).not.toHaveBeenCalled();
 expect(within(dialog).queryByLabelText('Value (JSON)')).not.toBeInTheDocument();
 expect(within(dialog).getByLabelText('Submit jobs — cell names')).toHaveValue('app');
 expect(within(dialog).getByLabelText('Create cells — commit SHA')).toHaveValue('b'.repeat(40));
 fireEvent.change(within(dialog).getByLabelText('Secret 1 — commit SHA'), { target: { value: 'c'.repeat(40) } });
 fireEvent.click(within(dialog).getByRole('button', { name: 'Save', exact: true }));
 await waitFor(() => expect(updateAdmin).toHaveBeenCalledWith('tenant', 'hooks', {
  name: 'hooks/build.yaml', operation: 'set', revision: 'rev1', value: { ...policy, source_trust: { ...policy.source_trust, 'jobdb.secrets.resolve': { token: { mode: 'commit', commit: 'c'.repeat(40) } } } },
 }, 'cell-1'));
});
it('requires commit trust on new secret grants and retains the form on invalid input', async () => {
 render(<MemoryRouter><AdminPanel projectId="tenant" kind="hooks" /></MemoryRouter>);
 fireEvent.click(await screen.findByRole('button', { name: 'Add hook policy' }));
 fireEvent.change(screen.getByLabelText('Hook path'), { target: { value: 'hooks/new.yaml' } });
 fireEvent.click(screen.getByRole('button', { name: 'Add secret access' }));
 fireEvent.change(screen.getByLabelText('Secret 1 name'), { target: { value: 'token' } });
 fireEvent.click(screen.getByRole('button', { name: 'Save', exact: true }));
 await screen.findByText(/Enter a full 40-character/);
 expect(updateAdmin).not.toHaveBeenCalled();
 expect(screen.getByLabelText('Secret 1 name')).toHaveValue('token');
});
it('edits Git destinations and credentials without JSON or retrieving secret values', async () => {
 const profile = { version: 1, entries: [{ url: 'https://github.com/acme/', rewrite_from: ['git@github.com:acme/'], username: 'git', secret_ref: 'token' }, { url: 'https://public.example/' }] };
 vi.mocked(getAdmin).mockResolvedValue({ ...snapshot, git: [{ name: 'read', value: profile }] });
 render(<MemoryRouter><AdminPanel projectId="tenant" kind="git" /></MemoryRouter>);
 await screen.findByText(/Credential secret: token/);
 expect(document.querySelector('pre')).toBeNull();
 fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
 expect(screen.queryByLabelText('Value (JSON)')).not.toBeInTheDocument();
 expect(screen.getByLabelText('Destination 1 — rewrite from')).toHaveValue('git@github.com:acme/');
 fireEvent.click(screen.getByRole('button', { name: 'Remove destination 1' }));
 expect(screen.getByLabelText('Destination 1 URL')).toHaveValue('https://public.example/');
 fireEvent.click(screen.getByRole('button', { name: 'Add repository destination' }));
 fireEvent.change(screen.getByLabelText('Destination 2 URL'), { target: { value: 'https://other.example/' } });
 fireEvent.click(screen.getByRole('button', { name: 'Save', exact: true }));
 await waitFor(() => expect(updateAdmin).toHaveBeenCalledWith('tenant', 'git', { name: 'read', operation: 'set', revision: 'rev1', value: { version: 1, entries: [{ url: 'https://public.example/' }, { url: 'https://other.example/' }] } }, undefined));
});
