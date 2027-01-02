import { beforeEach, expect, it, vi } from 'vitest';
import { AppShell } from './App';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter, useLocation, useNavigate, useParams } from 'react-router-dom';
import { listCells } from '@colony2/shared/api';
import { registryCell } from './test/cellFixtures';
const activity = vi.hoisted(() => ({ pendingInputs: [] as {id:string;cell_id:string}[], discoveryStatus:'current', currentProjectId:'navigation', setCurrentProjectId: vi.fn(), refresh: vi.fn() }));
vi.mock('@colony2/shared', async original => ({ ...await original<typeof import('@colony2/shared')>(), isAuthenticated: () => true, useInputActivity: () => activity, getProject: vi.fn().mockRejectedValue(new Error('catalog unavailable')) }));
vi.mock('@colony2/shared/api', async original => ({ ...await original<typeof import('@colony2/shared/api')>(), listJobs: vi.fn().mockResolvedValue({jobs:[]}), listCells: vi.fn(), getJobInboxCounts: vi.fn().mockResolvedValue({active: 0, waiting: 0, failed: 0, successful: 0}) }));
vi.mock('./hooks/useCompact', () => ({ useCompact: () => false }));
vi.mock('./components/JobsListPage', () => ({ default: () => <input aria-label="Page draft" /> }));
vi.mock('./components/JobStoryPage', () => ({ default: ({ projectId }: { projectId: string }) => {
  const { jobId } = useParams();
  return <input aria-label="Review draft" placeholder={`${projectId}/${jobId}`} />;
} }));
function shell(path='/project/navigation/jobs') { return <MemoryRouter initialEntries={[path]}><AppShell /></MemoryRouter>; }
beforeEach(() => { vi.mocked(listCells).mockResolvedValue({cells:[registryCell('platform','navigation')]}); activity.pendingInputs=[]; activity.currentProjectId='navigation'; activity.discoveryStatus='current'; });
it('lands in the default project Inbox regardless of the legacy query', async () => {
  vi.mocked(listCells).mockResolvedValue({cells:[]});
  render(shell('/?tenantId=old'));
  await screen.findByLabelText('Page draft');
  expect(await screen.findByText('c2', { exact: true })).toBeVisible();
  const inbox = screen.getByRole('link', {name:'Inbox', exact:true});
  expect(inbox).toHaveAttribute('aria-current', 'page');
  expect(inbox).toHaveAttribute('href', '/project/c2/jobs?inbox=reviews');
});
it('preserves an explicit folder at a project root', async () => {
  render(shell('/project/navigation/?inbox=archive'));
  expect(await screen.findByRole('link', { name: 'Archive', exact: true })).toHaveAttribute('aria-current', 'page');
});
it('takes the current project back to its unfiltered Inbox from the Cortex logo', async () => {
  render(shell('/project/other/jobs/one?q=old'));
  expect(screen.getByLabelText('Review draft')).toBeVisible();
  const logo = screen.getByRole('link', { name: 'Cortex Inbox' });
  expect(logo).toHaveAttribute('href', '/project/other/jobs?inbox=reviews');
  fireEvent.click(logo);
  expect(await screen.findByRole('link', { name: 'Inbox', exact: true })).toHaveAttribute('aria-current', 'page');
  expect(screen.getByRole('searchbox', { name: 'Search threads' })).toHaveValue('');
});
it('keeps the logo scoped to the current project in the project picker', async () => {
  render(shell('/project/other/jobs'));
  fireEvent.click(screen.getByRole('link', { name: 'Switch project' }));
  const logo = await screen.findByRole('link', { name: 'Cortex Inbox' });
  expect(logo).toHaveAttribute('href', '/project/other/jobs?inbox=reviews');
  fireEvent.click(logo);
  expect(await screen.findByRole('link', { name: 'Inbox', exact: true })).toHaveAttribute('aria-current', 'page');
});
it('omits zero badges while keeping All, cells and Archive reachable', async () => {
  render(shell());
  const all=screen.getByRole('link',{name:'All',exact:true});
  expect(all.querySelector('.inbox-badge')).toBeNull();
  expect(await screen.findByRole('link',{name:'platform',exact:true})).toBeVisible();
  expect(screen.getByRole('link',{name:'Archive',exact:true}).querySelector('.inbox-badge')).toBeNull();
  expect(screen.queryByRole('link',{name:'Goals',exact:true})).toBeNull();
  expect(screen.getByRole('link',{name:'Runners',exact:true})).toHaveAttribute('href','/project/navigation/runners');
  expect(screen.getByRole('link',{name:'Settings',exact:true})).toHaveAttribute('href','/project/navigation/admin');
});
it('shows pending counts without changing them on navigation width changes', async () => {
  activity.pendingInputs=[{id:'one',cell_id:'cell-platform'}]; render(shell());
  await screen.findByRole('link', { name: 'platform', exact: true });
  fireEvent.click(screen.getByRole('button',{name:'Collapse navigation'}));
  expect(screen.getByLabelText('1 pending response')).toBeVisible();
  expect(screen.getByLabelText('1 job')).toBeVisible();
  fireEvent.click(screen.getByRole('button',{name:'Expand navigation'}));
  expect(screen.getByLabelText('1 pending response')).toBeVisible();
  expect(screen.getByLabelText('1 job')).toBeVisible();
});
it('keeps a selected archived cell with pending work out of both sidebar modes', async () => {
  const archived = { ...registryCell('legacy', 'navigation'), state: 'RETIRED' as const };
  vi.mocked(listCells).mockResolvedValue({ cells: [registryCell('platform', 'navigation'), archived] });
  activity.pendingInputs = [{ id: 'historical-job', cell_id: archived.id }];
  render(shell(`/project/navigation/jobs?inbox=cell&cellId=${archived.id}`));
  await screen.findByRole('link', { name: 'platform', exact: true });
  expect(screen.queryByRole('link', { name: 'legacy', exact: true })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Search all cells' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Search cells' }), { target: { value: 'legacy' } });
  expect(screen.queryByRole('link', { name: 'legacy', exact: true })).not.toBeInTheDocument();
  expect(screen.getByLabelText('Page draft')).toBeVisible();
});
it('never shows another tenant count as current or empty', () => {
  activity.currentProjectId='other'; activity.pendingInputs=[{id:'one',cell_id:'cell-platform'}]; render(shell());
  expect(screen.getByRole('link',{name:'Inbox',exact:true})).toHaveTextContent('?');
});
it('starts stories expanded and preserves mounted review text through width toggles', () => {
  render(shell('/project/navigation/jobs/one'));
  fireEvent.change(screen.getByLabelText('Review draft'),{target:{value:'Unsent feedback'}});
  fireEvent.click(screen.getByRole('button',{name:'Collapse navigation'}));
  fireEvent.click(screen.getByRole('button',{name:'Expand navigation'}));
  expect(screen.getByLabelText('Review draft')).toHaveValue('Unsent feedback');
});
it('opens a canonical job URL in its own project when the catalog is unavailable', () => {
  render(shell('/project/other/jobs/one'));
  expect(screen.getByPlaceholderText('other/one')).toBeVisible();
  expect(screen.getByRole('link', { name: 'All', exact: true })).toHaveAttribute('href', '/project/other/jobs');
  expect(activity.setCurrentProjectId).toHaveBeenCalledWith('other');
});
it.each([
  '/navigation/jobs/job%20%23',
  '/project/navigation/jobs/job%20%23/story',
])('replaces alias %s without losing selectors, hash, or inbox state', async pathname => {
  const state = { inboxReturnTo: '/project/navigation/jobs?inbox=reviews' };
  const alias = { pathname, search: '?tab=dag&tag=a%2Fb', hash: '#selected', state };
  function HistoryProbe() {
    const { pathname, search, hash, state } = useLocation();
    const navigate = useNavigate();
    return <><output aria-label="Location">{pathname + search + hash}</output>
      <output aria-label="Return URL">{state?.inboxReturnTo}</output>
      <button onClick={() => navigate(-1)}>History back</button></>;
  }
  render(<MemoryRouter initialEntries={['/project/navigation/jobs', alias]}><HistoryProbe /><AppShell /></MemoryRouter>);
  expect(await screen.findByPlaceholderText('navigation/job #')).toBeVisible();
  expect(screen.getByLabelText('Location')).toHaveTextContent('/project/navigation/jobs/job%20%23?tab=dag&tag=a%2Fb#selected');
  expect(screen.getByLabelText('Return URL')).toHaveTextContent(state.inboxReturnTo);
  fireEvent.click(screen.getByRole('button', { name: 'History back' }));
  expect(await screen.findByLabelText('Page draft')).toBeVisible();
  expect(screen.getByLabelText('Location')).toHaveTextContent('/project/navigation/jobs');
});
it('explains retired goal links and offers All instead of opening an arbitrary job', () => {
  render(shell('/project/navigation/goals/legacy'));
  expect(screen.getByText('Goal links have been retired')).toBeVisible();
  expect(screen.getByRole('link',{name:'Open All jobs'})).toHaveAttribute('href','/project/navigation/jobs');
});
