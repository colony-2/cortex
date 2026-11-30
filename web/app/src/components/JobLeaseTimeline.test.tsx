import { renderToString } from 'react-dom/server';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, useNavigate } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import JobLeaseTimeline from './JobLeaseTimeline';
import { APIError, getJobLeaseEvents } from '@colony2/shared/api';
import { clearUserEmail, setUserEmail } from '@colony2/shared/auth';
import { leaseEvent, preciseTime } from '@colony2/shared/test/leaseEventFixtures';
import type { JobLeaseEventPage } from '@colony2/shared/types';

vi.mock('@colony2/shared/api', async original => ({ ...await original<typeof import('@colony2/shared/api')>(), getJobLeaseEvents: vi.fn() }));
const getEvents = vi.mocked(getJobLeaseEvents);
const createdAt = '2026-11-07T00:00:00.000000001Z';
const initial = { projectId: 'tenant', jobId: 'job', createdAt };
async function mount(props = initial) { const view = render(<MemoryRouter><JobLeaseTimeline expanded {...props} /></MemoryRouter>); await act(async () => {}); return view; }
function click(name: string) { fireEvent.click(screen.getByRole('button', { name, exact: true })); }
function deferred() {
  let resolve!: (value: JobLeaseEventPage) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<JobLeaseEventPage>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
beforeEach(() => { getEvents.mockReset().mockResolvedValue({ events: [] }); clearUserEmail(); });
afterEach(() => { vi.useRealTimers(); });

it('JS-017 SSR makes zero requests and mounting the active tab loads history immediately', async () => {
  expect(renderToString(<MemoryRouter><JobLeaseTimeline expanded {...initial} /></MemoryRouter>)).toContain('Lease timeline');
  expect(getEvents).not.toHaveBeenCalled();
  await mount();
  expect(screen.queryByRole('button', { name: 'Timeline' })).toBeNull();

  await screen.findByText('No retained lease events are available.');
  expect(getEvents).toHaveBeenCalledTimes(1);
  expect(getEvents.mock.calls[0].slice(0,3)).toEqual(['tenant','job',{ pageSize: 100, pageToken: undefined }]);
  expect(screen.getByText('Job created')).toBeVisible();
  expect(screen.getByText(createdAt)).toBeVisible();
  expect(screen.getByText(/Collection and retention/)).toBeVisible();
});
it('retains opaque identities, timestamp ties, shortened renewal, historical snapshots and escaped text', async () => {
  getEvents.mockResolvedValue({ events: [leaseEvent(), leaseEvent('1', { eventType:'lease_acquired', acquisitionSource:'targeted', previousLeaseId:'old-lease' })] });
  const { container } = await mount();
  const table = await screen.findByRole('table', {name:'Recorded leases'});
  const row = within(table).getByRole('link').closest('tr')!;
  expect(within(row).getByText('1')).toBeVisible();
  click('Expand row');
  fireEvent.click(screen.getByText('Lease renewed · 900719925474099312345678901234567890'));
  for (const text of [preciseTime,'historical-cell','github.com/old/repo','original-type','2026-11-08T06:00:00.999999999Z','2026-11-08T05:01:00.987654321Z']) expect(screen.getByText(text)).toBeInTheDocument();
  expect(screen.queryByText('primary-goal')).not.toBeInTheDocument();
  fireEvent.click(screen.getByText('Lease acquired · 1'));
  expect(screen.getByText('old-lease')).toBeVisible();
  expect(container.querySelector('img,script')).toBeNull();
  expect(container.textContent).not.toMatch(/Lease released|Lease completed|Lease cancelled|Current owner/);
});
it('does not invent a recorded time for missing/invalid timestamps', async () => {
  await mount({ ...initial, createdAt: 'not-a-date' });
  await screen.findByText('No retained lease events are available.');
  expect(screen.getByText(/Recorded time unavailable/)).toBeVisible();
  expect(screen.queryByText('not-a-date')).toBeNull();
});
it('loads older only on action, blocks overlap, and deduplicates event IDs in unchanged server order', async () => {
  const next = deferred();
  getEvents.mockResolvedValueOnce({ events:[leaseEvent('9'),leaseEvent('2')],nextPageToken:'opaque+/=' }).mockReturnValueOnce(next.promise);
  await mount(); await screen.findByRole('table', {name:'Recorded leases'});
  expect(getEvents).toHaveBeenCalledTimes(1);
  click('Load older lease events'); click('Load older lease events');
  expect(getEvents).toHaveBeenCalledTimes(2);
  expect(getEvents.mock.calls[1][2]).toEqual({ pageSize:100, pageToken:'opaque+/=' });
  await act(async () => next.resolve({ events:[leaseEvent('2'),leaseEvent('1'),leaseEvent('1')]}));
  const row = screen.getByRole('link', {name:leaseEvent().workerId}).closest('tr')!;
  expect(within(row).getByText('3')).toBeVisible();
  click('Expand row');
  for(const id of ['9','2','1']) expect(screen.getByText('Lease renewed · '+id)).toBeVisible();
  expect(screen.queryByRole('button',{name:'Load older lease events'})).toBeNull();
});
it('keeps rows after older-page failure, retries the same cursor and refreshes invalid cursors from page one', async () => {
  getEvents.mockResolvedValueOnce({events:[leaseEvent('first')],nextPageToken:'cursor'}).mockRejectedValueOnce(new Error('offline')).mockRejectedValueOnce(new APIError('stale',400,'invalid_lease_event_page_token')).mockResolvedValueOnce({events:[]});
  await mount(); await screen.findByRole('table', {name:'Recorded leases'}); click('Load older lease events');
  await screen.findByRole('alert');
  expect(screen.getAllByRole('button', {name:'Expand row'})).toHaveLength(1); expect(screen.getByText('Job created')).toBeVisible();
  click('Retry lease history'); await screen.findByRole('button',{name:'Refresh from first page'});
  expect(getEvents.mock.calls[2][2]?.pageToken).toBe('cursor');
  click('Refresh from first page');
  expect(screen.getByRole('table', { name: 'Recorded leases' })).toBeVisible();
  await screen.findByText('No retained lease events are available.');
  expect(getEvents.mock.calls[3][2]?.pageToken).toBeUndefined();
});
it.each([[403,'lease_permission_denied'],[401,'authentication_required'],[501,'unsupported_lease_events'],[502,'incompatible_response']])('keeps status %s %s as a local error and exposes retry', async (status,code) => {
  getEvents.mockRejectedValue(new APIError('denied or incompatible',Number(status),String(code)));
  await mount(); await screen.findByRole('alert');
  expect(screen.queryByText('No retained lease events are available.')).toBeNull();
  expect(screen.getByRole('button',{name:'Retry lease history'})).toBeEnabled();
  expect(screen.getByRole('button',{name:'Refresh timeline'})).toBeEnabled();
});
it('refresh retains the table while aborting older work and ignores late responses from transports that ignore abort', async () => {
  const older=deferred(), fresh=deferred();
  getEvents.mockResolvedValueOnce({events:[leaseEvent('first')],nextPageToken:'old-cursor'}).mockReturnValueOnce(older.promise).mockReturnValueOnce(fresh.promise);
  await mount(); await screen.findByRole('table', {name:'Recorded leases'}); click('Load older lease events');
  const signal=getEvents.mock.calls[1][3]!;
  const table = screen.getByRole('table', {name:'Recorded leases'});
  click('Refresh timeline'); expect(signal.aborted).toBe(true);
  expect(screen.getByRole('table', {name:'Recorded leases'})).toBe(table);
  expect(screen.queryByText('Loading lease history…')).toBeNull();
  expect(getEvents.mock.calls[2][2]?.pageToken).toBeUndefined();
  await act(async()=>older.resolve({events:[leaseEvent('stale')],nextPageToken:'stale-cursor'}));
  expect(screen.getByRole('table', {name:'Recorded leases'})).toBe(table);
  await act(async()=>fresh.resolve({events:[leaseEvent('fresh')]}));
  click('Expand row'); expect(screen.getByText('Lease renewed · fresh')).toBeVisible();
  expect(screen.queryByText('Lease renewed · stale')).toBeNull();
});
it('close cancels supported requests, discards pages, and reopening revalidates without polling', async () => {
  const late=deferred(); getEvents.mockReturnValueOnce(late.promise).mockResolvedValue({events:[]});
  const view=await mount(); await waitFor(()=>expect(getEvents).toHaveBeenCalledTimes(1)); const signal=getEvents.mock.calls[0][3]!; view.unmount();
  expect(signal.aborted).toBe(true);
  await act(async()=>late.resolve({events:[leaseEvent('stale')]}));
  expect(screen.queryByText('Job created')).toBeNull();
  await mount(); await screen.findByText('No retained lease events are available.');
  vi.useFakeTimers(); await act(async()=>vi.advanceTimersByTimeAsync(300_000));
  expect(getEvents).toHaveBeenCalledTimes(2);
});
it.each(['tenant','job','options','identity','navigation'])('clears local state and cancels on %s changes', async change => {
  const late=deferred(); getEvents.mockReturnValueOnce(late.promise).mockResolvedValue({events:[]});
  function Harness({projectId='tenant',jobId='job',pageSize=100}) {
    const navigate=useNavigate();
    return <><button onClick={()=>navigate('/other')}>Navigate</button><JobLeaseTimeline expanded projectId={projectId} jobId={jobId} pageSize={pageSize} /></>;
  }
  const view=render(<MemoryRouter><Harness /></MemoryRouter>);
  await waitFor(()=>expect(getEvents).toHaveBeenCalledTimes(1));
  const signal=getEvents.mock.calls[0][3]!;
  if(change==='identity') act(()=>setUserEmail('changed@example.com'));
  else if(change==='navigation') click('Navigate');
  else view.rerender(<MemoryRouter><Harness projectId={change==='tenant'?'other':'tenant'} jobId={change==='job'?'other':'job'} pageSize={change==='options'?2:100} /></MemoryRouter>);
  expect(signal.aborted).toBe(true);
  expect(screen.getByRole('button',{name:'Refresh timeline'})).toBeVisible();
  await act(async()=>late.resolve({events:[leaseEvent('stale')],nextPageToken:'stale'}));
  expect(screen.queryByText('Lease renewed · stale')).toBeNull();
  await waitFor(()=>expect(getEvents).toHaveBeenCalledTimes(2));
  expect(getEvents.mock.calls[1][2]?.pageToken).toBeUndefined();
  expect(getEvents.mock.calls[1][0]).toBe(change==='tenant'?'other':'tenant');
  expect(getEvents.mock.calls[1][1]).toBe(change==='job'?'other':'job');
  expect(getEvents.mock.calls[1][2]?.pageSize).toBe(change==='options'?2:100);
});
it('unmount aborts pending work', async () => {
  getEvents.mockReturnValue(deferred().promise);
  const view=await mount(); await waitFor(()=>expect(getEvents).toHaveBeenCalledTimes(1)); const signal=getEvents.mock.calls[0][3]!;
  view.unmount(); expect(signal.aborted).toBe(true);
});

it('counts a lease through now, stops at the latest renewal expiry, and fills a paged acquisition', async () => {
  const start = '2026-01-01T00:00:00Z';
  vi.useFakeTimers({toFake:['Date','setInterval','clearInterval']});
  vi.setSystemTime(new Date('2026-01-01T00:00:10Z'));
  getEvents.mockResolvedValueOnce({events:[leaseEvent('2', {workerId:'launch', occurredAt:'2026-01-01T00:00:08Z', leaseExpiresAt:'2026-01-01T00:00:15Z'})],nextPageToken:'older'})
    .mockResolvedValueOnce({events:[
      leaseEvent('1', {workerId:'launch', eventType:'lease_acquired', occurredAt:start,leaseExpiresAt:'2026-01-01T01:00:00Z'}),
      leaseEvent('0', {workerId:'launch', leaseId:'another-lease',eventType:'lease_acquired',occurredAt:start,leaseExpiresAt:'2026-01-01T00:00:05Z'}),
    ]});
  await mount();
  expect(screen.queryByText('10s')).toBeNull();
  await screen.findByRole('button',{name:'Load older lease events'});
  await act(async()=>click('Load older lease events'));
  expect(screen.getAllByRole('link',{name:'launch'})).toHaveLength(2);
  expect(screen.getByText('10s')).toBeVisible();
  expect(screen.getByText('5s')).toBeVisible();
  act(()=>vi.advanceTimersByTime(9000));
  expect(screen.getByText('15s')).toBeVisible();
  expect(getEvents).toHaveBeenCalledTimes(2);
});
