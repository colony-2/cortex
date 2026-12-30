import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { APIError, changeCellLifecycle, createCell, getCell, listCells } from '@colony2/shared/api';
import { registryCell } from '../test/cellFixtures';
import CreateCellDialog from './CreateCellDialog';
import CellsList from './CellsList';
import CellPage from './CellPage';
vi.mock('@colony2/shared/api', async importOriginal => ({
  ...await importOriginal<typeof import('@colony2/shared/api')>(),
  changeCellLifecycle: vi.fn(), createCell: vi.fn(), getCell: vi.fn(), listCells: vi.fn(),
}));
beforeEach(() => {
  vi.mocked(changeCellLifecycle).mockReset(); vi.mocked(createCell).mockReset(); vi.mocked(getCell).mockReset(); vi.mocked(listCells).mockReset();
});
it('creates a cell without a job and opens its detail page with a stable inbox link', async () => {
  const cell = registryCell('payments');
  vi.mocked(listCells).mockResolvedValue({ cells: [] });
  vi.mocked(createCell).mockResolvedValue(cell);
  vi.mocked(getCell).mockResolvedValue(cell);
  render(<MemoryRouter initialEntries={['/project/tenant/cells']}><Routes>
    <Route path="/project/:tenant/cells" element={<CellsList projectId="tenant" />} />
    <Route path="/project/:tenant/cells/:id" element={<CellPage projectId="tenant" cellId={cell.id} />} />
  </Routes></MemoryRouter>);
  fireEvent.click(screen.getByRole('button', { name: 'Create cell' }));
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'payments' } });
  fireEvent.change(screen.getByLabelText('Repository'), { target: { value: 'https://github.com/acme/payments.git' } });
  fireEvent.change(screen.getByLabelText('Metadata (optional JSON object)'), { target: { value: '{"nested":{"items":[null,true]}}' } });
  fireEvent.click(screen.getAllByRole('button', { name: 'Create cell' }).at(-1)!);
  const link = await screen.findByRole('link', { name: 'Jobs for this cell' });
  expect(link).toHaveAttribute('href', '/project/tenant/jobs?inbox=cell&cellId=cell-payments');
  expect(createCell).toHaveBeenCalledWith('tenant', { name: 'payments', repo: 'https://github.com/acme/payments.git', description: '', metadata: { nested: { items: [null, true] } }, requestId: expect.any(String) });
});
it('keeps creation fields and the request ID when retrying a lost response', async () => {
  vi.mocked(createCell).mockRejectedValueOnce(new Error('Connection lost')).mockResolvedValue(registryCell());
  render(<CreateCellDialog projectId="tenant" onClose={vi.fn()} onCreated={vi.fn()} />);
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'platform' } });
  fireEvent.change(screen.getByLabelText('Repository'), { target: { value: 'github.com/acme/platform' } });
  fireEvent.click(screen.getByRole('button', { name: 'Create cell' }));
  await screen.findByText('Connection lost');
  fireEvent.click(screen.getByRole('button', { name: 'Create cell' }));
  await waitFor(() => expect(createCell).toHaveBeenCalledTimes(2));
  expect(vi.mocked(createCell).mock.calls[1]).toEqual(vi.mocked(createCell).mock.calls[0]);
});
it('paginates registry cells with no jobs and sends lifecycle filters to the backend', async () => {
  vi.mocked(listCells).mockResolvedValueOnce({ cells: [registryCell('first')], nextPageToken: 'next' })
    .mockResolvedValueOnce({ cells: [registryCell('second')] }).mockResolvedValue({ cells: [] });
  render(<MemoryRouter><CellsList projectId="tenant" /></MemoryRouter>);
  await screen.findByRole('link', { name: 'first' });
  expect(screen.getByRole('button', { name: 'Archive', exact: true })).toBeDisabled();
  expect(screen.getByText('Cell restore support has not been verified for this deployment.')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Next cells' }));
  await screen.findByRole('link', { name: 'second' });
  expect(listCells).toHaveBeenLastCalledWith('tenant', { state: 'ACTIVE', pageSize: 50, pageToken: 'next' });
  fireEvent.mouseDown(screen.getByRole('combobox', { name: 'Cell state' }));
  fireEvent.click(await screen.findByText('Archived'));
  await waitFor(() => expect(listCells).toHaveBeenLastCalledWith('tenant', expect.objectContaining({ state: 'RETIRED', pageToken: undefined })));
});
it('refreshes the first page with both filters after one confirmed write', async () => {
  const archived = { ...registryCell('legacy'), state: 'RETIRED' as const };
  const name = 'legacy-alias';
  vi.mocked(listCells).mockImplementation(async (_project, options) => {
    if (options?.state !== 'RETIRED' || options.name !== name || vi.mocked(changeCellLifecycle).mock.calls.length) return { cells: [], lifecycleSupport: 'confirmed' };
    return options.pageToken ? { cells: [archived], lifecycleSupport: 'confirmed' } : { cells: [], nextPageToken: 'next', lifecycleSupport: 'confirmed' };
  });
  vi.mocked(changeCellLifecycle).mockResolvedValue({ ...archived, state: 'ACTIVE', revision: 'restored' });
  render(<MemoryRouter><CellsList projectId="tenant" /></MemoryRouter>);
  const search = screen.getByRole('searchbox', { name: 'Find cell by name' });
  fireEvent.change(search, { target: { value: name } });
  fireEvent.keyDown(search, { key: 'Enter', code: 'Enter', keyCode: 13 });
  fireEvent.mouseDown(screen.getByRole('combobox', { name: 'Cell state' }));
  fireEvent.click(await screen.findByText('Archived'));
  fireEvent.click(await screen.findByRole('button', { name: 'Next cells' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Unarchive' }));
  expect(listCells).toHaveBeenLastCalledWith('tenant', { name, state: 'RETIRED', pageSize: 50, pageToken: 'next' });
  const dialog = screen.getByRole('dialog', { name: 'Unarchive legacy?' });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Unarchive' }));
  await screen.findByText('Unarchived legacy.');
  expect(changeCellLifecycle).toHaveBeenCalledExactlyOnceWith('tenant', archived, 'unarchive');
  expect(listCells).toHaveBeenLastCalledWith('tenant', { name, state: 'RETIRED', pageSize: 50, pageToken: undefined });
  expect(search).toHaveValue(name);
});
it('asks the operator to inspect state after an unrecognized coded server error', async () => {
  const cell = registryCell('platform');
  vi.mocked(listCells).mockResolvedValue({ cells: [cell], lifecycleSupport: 'confirmed' });
  vi.mocked(changeCellLifecycle).mockRejectedValue(new APIError('Gateway lost response', 503, 'upstream_unavailable'));
  render(<MemoryRouter><CellsList projectId="tenant" /></MemoryRouter>);
  fireEvent.click(await screen.findByRole('button', { name: 'Archive' }));
  fireEvent.click(within(screen.getByRole('dialog', { name: 'Archive platform?' })).getByRole('button', { name: 'Archive' }));
  await screen.findByText('The change could not be confirmed. Refresh and check the cell before trying again.');
  expect(changeCellLifecycle).toHaveBeenCalledExactlyOnceWith('tenant', cell, 'archive');
});
