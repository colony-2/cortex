vi.mock('./MessageEditor', () => import('../test/messageEditorDouble'));

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { message } from 'antd';
import { APIError, archiveJob, cancelJob, getJob, DEFAULT_CANCELLATION_REASON } from '@colony2/shared/api';
import type { RecipeJob } from '@colony2/shared/types';
import JobActionDialog from './JobActionDialog';
import CancelJobButton from './CancelJobButton';
import { jobIdentity } from '../test/cellFixtures';
import { StrictMode } from 'react';

vi.mock('@colony2/shared/api', async original => ({
  ...await original<typeof import('@colony2/shared/api')>(),
  cancelJob: vi.fn(), archiveJob: vi.fn(), getJob: vi.fn(),
}));
const ready = { ...jobIdentity, job_id: 'one', status: 'READY', store: 'ACTIVE' } as RecipeJob;
beforeEach(() => { vi.mocked(cancelJob).mockReset().mockResolvedValue(); vi.mocked(archiveJob).mockReset().mockResolvedValue(); vi.mocked(getJob).mockReset().mockResolvedValue(ready); });
afterEach(async () => {
  // Static messages have their own React root outside the rendered dialog.
  await act(async () => { cleanup(); message.destroy(); });
});
const field = () => screen.getByRole('textbox', { name: 'Cancellation message (optional)' });
const confirm = async (name: string) => {
  const button = within(screen.getByRole('dialog')).getByRole('button', {name,exact:true});
  await waitFor(() => { expect(button).toBeEnabled(); expect(button).not.toHaveClass('ant-btn-loading'); });
  fireEvent.click(button);
};

it.each(['cancel', 'archive'] as const)('retains a single %s message across failure and sends normalized Unicode', async action => {
  const mutation = action === 'cancel' ? cancelJob : archiveJob;
  vi.mocked(mutation).mockRejectedValueOnce(new APIError('retry', 403));
  const completed = vi.fn();
  render(<JobActionDialog projectId="tenant" jobIds={['one']} job={ready} action={action} onClose={vi.fn()} onComplete={completed} />);
  expect(mutation).not.toHaveBeenCalled();
  fireEvent.change(field(), { target: { value: '  雪🧪\n<script>text</script>  ' } });
  await confirm('Send');
  await screen.findByText('1 job operation failed');
  expect(field()).toHaveValue('  雪🧪\n<script>text</script>  ');
  expect(field()).toBeEnabled();
  await confirm('Send');
  await waitFor(() => expect(completed).toHaveBeenCalledWith(['one']));
  expect(mutation).toHaveBeenNthCalledWith(2, 'tenant', 'one', '雪🧪\n<script>text</script>');
});

it('locks the accepted text and explains archive-only retries', async () => {
  vi.mocked(archiveJob).mockRejectedValueOnce(new APIError('Cancellation succeeded; archiving failed', 500, 'archive_failed_after_cancel'));
  render(<JobActionDialog projectId="tenant" jobIds={['one']} job={ready} action="archive" onClose={vi.fn()} onComplete={vi.fn()} />);
  fireEvent.change(field(), { target: { value: 'accepted' } });
  await confirm('Send');
  await screen.findByText(/only archiving remains/);
  expect(field()).toBeDisabled();
  await confirm('Send');
  await waitFor(() => expect(archiveJob).toHaveBeenCalledTimes(2));
  expect(archiveJob).toHaveBeenLastCalledWith('tenant', 'one', 'accepted');
});

it('keeps a draft after a lost Cancel response even when reconciliation finds cancellation', async () => {
  vi.mocked(cancelJob).mockRejectedValueOnce(new TypeError('Failed to fetch'));
  const close = vi.fn();
  const completed = vi.fn();
  const settled = vi.fn().mockResolvedValue(true);
  render(<JobActionDialog projectId="tenant" jobIds={['one']} job={ready} action="cancel" onSettled={settled} onClose={close} onComplete={completed} />);
  fireEvent.change(field(), { target: { value: 'Keep my draft' } });
  fireEvent.keyDown(field(), { key: 'Enter', ctrlKey: true, repeat: true });
  fireEvent.keyDown(field(), { key: 'Enter', ctrlKey: true, isComposing: true });
  expect(cancelJob).not.toHaveBeenCalled();
  fireEvent.keyDown(field(), { key: 'Enter', metaKey: true });
  await screen.findByText(/We couldn’t confirm the cancellation/);
  expect(field()).toHaveValue('Keep my draft');
  expect(within(screen.getByRole('dialog')).getByRole('button', { name: 'Send' })).toBeDisabled();
  expect(cancelJob).toHaveBeenCalledExactlyOnceWith('tenant', 'one', 'Keep my draft');
  expect(completed).not.toHaveBeenCalled();
  expect(close).not.toHaveBeenCalled();
});

it.each(['cancel', 'archive'] as const)('keeps original bulk %s mode when one failure remains', async action => {
  const mutation = action === 'cancel' ? cancelJob : archiveJob;
  vi.mocked(mutation).mockImplementation(async (_tenant, id) => { if (id === 'two') throw new Error('retry'); });
  const completed = vi.fn();
  render(<JobActionDialog projectId="tenant" jobIds={['one','two']} action={action} onClose={vi.fn()} onComplete={completed} />);
  expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  await confirm('Send');
  await screen.findByText('1 job operation failed');
  expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  expect(completed).toHaveBeenCalledWith(['one']);
  vi.mocked(mutation).mockResolvedValue();
  await confirm('Send');
  await waitFor(() => expect(mutation).toHaveBeenCalledTimes(3));
  expect(mutation).toHaveBeenLastCalledWith('tenant','two',undefined);
});

it.each(['cancel', 'archive'] as const)('keeps oversized %s drafts editable and accepts corrected messages above 4,000 characters', async action => {
  const mutation = action === 'cancel' ? cancelJob : archiveJob;
  render(<JobActionDialog projectId="tenant" jobIds={['one']} job={ready} action={action} onClose={vi.fn()} onComplete={vi.fn()} />);
  const oversized = '🧪'.repeat(16381);
  fireEvent.change(field(), { target: { value: oversized } });
  expect(field()).toHaveValue(oversized);
  expect(field()).toBeEnabled();
  expect(screen.getByText(/exceeds 64 KiB, including JSON encoding/)).toBeVisible();
  expect(within(screen.getByRole('dialog')).getByRole('button', { name: 'Send', exact: true })).toBeDisabled();
  expect(mutation).not.toHaveBeenCalled();
  const corrected = '🧪'.repeat(5000);
  fireEvent.change(field(), { target: { value: corrected } });
  expect(screen.queryByText(/exceeds 64 KiB/)).not.toBeInTheDocument();
  await confirm('Send');
  await waitFor(() => expect(mutation).toHaveBeenCalledExactlyOnceWith('tenant', 'one', corrected));
});

it.each(['cancel', 'archive'] as const)('keeps the complete %s draft editable after a server size rejection', async action => {
  const mutation = action === 'cancel' ? cancelJob : archiveJob;
  vi.mocked(mutation).mockRejectedValueOnce(new APIError('This request exceeds 64 KiB, including JSON encoding. Shorten the message.', 413));
  render(<JobActionDialog projectId="tenant" jobIds={['one']} job={ready} action={action} onClose={vi.fn()} onComplete={vi.fn()} />);
  const text = '雪'.repeat(5000);
  fireEvent.change(field(), { target: { value: text } });
  await confirm('Send');
  await screen.findByText(/exceeds 64 KiB/);
  expect(field()).toHaveValue(text);
  expect(field()).toBeEnabled();
});

it('uses the explicit default for a blank single unfinished archive', async () => {
  render(<JobActionDialog projectId="tenant" jobIds={['one']} job={ready} action="archive" onClose={vi.fn()} onComplete={vi.fn()} />);
  fireEvent.change(field(), { target: { value: ' \n ' } }); await confirm('Send');
  await waitFor(() => expect(archiveJob).toHaveBeenCalledWith('tenant','one',DEFAULT_CANCELLATION_REASON));
});

it('resolves unknown archive status before allowing confirmation and retries failed reads', async () => {
  vi.mocked(getJob).mockRejectedValueOnce(new Error('status unavailable'));
  render(<JobActionDialog projectId="tenant" jobIds={['one']} action="archive" onClose={vi.fn()} onComplete={vi.fn()} />);
  await screen.findByText('status unavailable');
  expect(within(screen.getByRole('dialog')).getByRole('button', { name: 'Send', exact:true })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name:'Retry status check' }));
  await screen.findByRole('textbox');
  expect(archiveJob).not.toHaveBeenCalled();
});

it('omits reasons for finished archive and retains an existing cancellation message', async () => {
  render(<JobActionDialog projectId="tenant" jobIds={['one']} job={{ ...ready, status:'COMPLETED', store:'ARCHIVED', completion_status:'success' }} action="archive" onClose={vi.fn()} onComplete={vi.fn()} />);
  expect(screen.queryByRole('textbox')).not.toBeInTheDocument(); await confirm('Send');
  await waitFor(() => expect(archiveJob).toHaveBeenCalledWith('tenant','one',undefined));
});

it('starts empty on reopen, dismisses without mutation, and restores trigger focus', async () => {
  render(<CancelJobButton projectId="tenant" jobId="one" onCancelled={vi.fn()} />);
  const trigger = screen.getByRole('button', { name:'Cancel job' }); trigger.focus(); fireEvent.click(trigger);
  fireEvent.change(field(), { target:{value:'discard'} }); await confirm('Close composer');
  await waitFor(() => expect(trigger).toHaveFocus());
  expect(cancelJob).not.toHaveBeenCalled(); fireEvent.click(trigger); expect(field()).toHaveValue('');
});

it('locks editing and dismissal during submission and keeps concurrency at five', async () => {
  const releases: (() => void)[] = [];
  vi.mocked(cancelJob).mockImplementation(() => new Promise(resolve => releases.push(resolve)));
  const close = vi.fn();
  const { unmount } = render(<JobActionDialog projectId="tenant" jobIds={['one']} action="cancel" onClose={close} onComplete={vi.fn()} />);
  await confirm('Send'); expect(field()).toBeDisabled();
  expect(screen.getByRole('button',{name:'Close composer'})).toBeDisabled();
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button',{name: 'Send',exact:true})); expect(cancelJob).toHaveBeenCalledTimes(1);
  await act(async () => releases.shift()!()); unmount(); vi.mocked(cancelJob).mockClear();
  render(<JobActionDialog projectId="tenant" jobIds={Array.from({length:12},(_,i)=>String(i))} action="cancel" onClose={close} onComplete={vi.fn()} />);
  await confirm('Send'); expect(cancelJob).toHaveBeenCalledTimes(5);
  await act(async () => releases.splice(0).forEach(resolve => resolve())); expect(cancelJob).toHaveBeenCalledTimes(10);
  await act(async () => releases.splice(0).forEach(resolve => resolve())); expect(cancelJob).toHaveBeenCalledTimes(12);
  await act(async () => releases.splice(0).forEach(resolve => resolve()));
});

it('retains an already requested cancellation while keeping stale completion details editable', async () => {
  const props = {projectId:'tenant',jobIds:['one'],action:'archive' as const,onClose:vi.fn(),onComplete:vi.fn()};
  const {unmount} = render(<JobActionDialog {...props} job={{...ready,cancel_requested:true}} />);
  expect(field()).toBeDisabled();
  expect(screen.getByText(/only archiving remains/)).toBeVisible();
  unmount();
  render(<JobActionDialog {...props} job={{...ready,completion_status:'cancelled'}} />);
  expect(field()).toBeEnabled();
  expect(screen.queryByText(/only archiving remains/)).not.toBeInTheDocument();
});

it.each([true, false])('AR-016 submits archive once during StrictMode replay or repeated clicks (immediate: %s)', async immediate => {
  let resolve!: () => void;
  vi.mocked(archiveJob).mockReturnValue(new Promise<void>(done => { resolve = done; }));
  const completed = vi.fn();
  const close = vi.fn();
  const success = vi.spyOn(message, 'success');
  try {
    render(<StrictMode><JobActionDialog projectId="tenant" jobIds={['one']} job={{ ...ready, status: 'COMPLETED', completion_status: 'success' }}
      action="archive" immediate={immediate} onClose={close} onComplete={completed} /></StrictMode>);
    if (!immediate) {
      const submit = within(screen.getByRole('dialog')).getByRole('button', { name: 'Send', exact: true });
      fireEvent.click(submit);
      fireEvent.click(submit);
    }
    expect(archiveJob).toHaveBeenCalledTimes(1);
    expect(completed).not.toHaveBeenCalled();
    await act(async () => resolve());
    expect(success).toHaveBeenCalledExactlyOnceWith('Archived 1 job');
    expect(completed).toHaveBeenCalledExactlyOnceWith(['one']);
    expect(close).toHaveBeenCalledTimes(1);
  } finally { success.mockRestore(); }
});

it('CT-23 emits no archive success while pending or after failure', async () => {
  let reject!: (error: Error) => void;
  vi.mocked(archiveJob).mockReturnValue(new Promise<void>((_, fail) => { reject = fail; }));
  const success = vi.spyOn(message, 'success');
  try {
    render(<JobActionDialog projectId="tenant" jobIds={['one']} job={ready} action="archive" onClose={vi.fn()} onComplete={vi.fn()} />);
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Send', exact: true }));
    expect(success).not.toHaveBeenCalled();
    await act(async () => reject(new Error('Archive unavailable')));
    expect(await screen.findByText('Archive unavailable')).toBeVisible();
    expect(success).not.toHaveBeenCalled();
  } finally { success.mockRestore(); }
});
