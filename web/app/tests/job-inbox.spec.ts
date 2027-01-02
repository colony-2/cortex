import { expectEditorFooter } from './helpers/messageEditor';
import { test, expect, type Locator, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { authorizeV2, reviewV2BrowserFixture, v2Selected } from './helpers/reviewV2';
import { cellFixture } from './helpers/cells';
import { openCompose, switchProject } from './helpers/inbox';
import { jobStatusValue } from '../src/utils/jobStatus';

async function dropFiles(target: Locator, ...names: string[]) {
  const consumed = await target.evaluate((element, names) => {
    const dataTransfer = new DataTransfer();
    for (const name of names) dataTransfer.items.add(new File(['Attachment content'], name, { type: 'text/plain' }));
    const options = { bubbles: true, cancelable: true, dataTransfer };
    return ['dragover', 'drop'].map(type => !element.dispatchEvent(new DragEvent(type, options)));
  }, names);
  expect(consumed).toEqual([true, true]);
}

async function capture(page: Page, name: string) {
  if (!process.env.CORTEX_INBOX_SCREENSHOTS) return;
  mkdirSync(process.env.CORTEX_INBOX_SCREENSHOTS, { recursive: true });
  await page.screenshot({ path: `${process.env.CORTEX_INBOX_SCREENSHOTS}/${name}.png`, animations: 'disabled' });
}

async function inboxFixture(page: Page, withRequirements = false) {
  const review = await reviewV2BrowserFixture(page, true);
  const cells = Array.from({ length: 40 }, (_, index) => cellFixture(index === 0 ? 'platform' : `cell-${String(index).padStart(2, '0')}`, 'v2'));
  const jobs = Array.from({ length: 52 }, (_, index) => {
    const cell = cells[index < 8 ? 0 : (index - 8) % 39 + 1];
    return { tenant_id: 'v2', job_id: index === 0 ? 'one' : `job-${index}`, goal_id: 'same-goal', cell_id: cell.id, cell_name: cell.name, repo: cell.repo, execution: withRequirements && index === 0 ? { status: 'specified', source: 'yield', published: true, demand: { effective: { base: 'linux', resources: { cpu: '4', memory: '8Gi' }, capabilities: ['browser'] } } } : undefined, title: index === 0 ? 'Make reviews easier to read' : `Improve ${cell.name} workflow`, prompt: 'Keep the current request in focus and the conversation close by.', status: index < 24 ? 'READY' : 'COMPLETED', store: index < 24 ? 'ACTIVE' : 'ARCHIVED', archived_at: index < 24 ? undefined : '2026-11-21T12:00:00Z', created_at: '2026-11-20T10:00:00Z', inboxArchived: index >= 44 };
  });
  const state = { jobs, submissions: [] as any[], submittedFilenames: [] as string[][], jobReads: [] as URLSearchParams[], withoutReviews: new Set<string>() };
  if (withRequirements) Object.assign(jobs[0], { last_lease_updated_at: '2026-11-22T14:00:00Z' });
  await page.route(/\/api\/projects\/v2\/jobs\/one(?:\?.*)?$/, route => route.fulfill({ json: jobs[0] }));
  await page.route(/\/api\/projects\/v2\/cells(?:\/[^/?]+)?(?:\?.*)?$/, route => {
    const selected = new URL(route.request().url()).pathname.split('/')[5];
    return route.fulfill({ json: selected ? cells.find(cell => cell.id === selected) : { cells } });
  });
  await page.route(/\/api\/projects\/v2\/jobs\?/, route => {
    if (route.request().method() !== 'GET') return route.fallback();
    const params = new URL(route.request().url()).searchParams;
    state.jobReads.push(params);
    const inclusive = params.get('includeHidden') === 'true';
    const names = params.getAll('cellNames');
    const statuses = params.getAll('status'), outcomes = params.getAll('displayStatus');
    return route.fulfill({ json: { jobs: state.jobs.filter(job => (inclusive || !job.inboxArchived)
      && (!names.length || names.includes(job.cell_name))
      && (!statuses.length || statuses.includes('all') || statuses.includes(job.status))
      && (!outcomes.length || outcomes.includes(jobStatusValue(job)))) } });
  });
  const pendingJobs = () => state.jobs.filter(job => !job.inboxArchived && !state.withoutReviews.has(job.job_id) && job.status === 'READY' && (job.job_id !== 'one' || review.state.pending));
  await page.route('**/api/projects/v2/job-inbox-counts', route => {
    const counts = { active: 0, waiting: 0, failed: 0, successful: 0 };
    const pendingIds = new Set(pendingJobs().map(job => job.job_id));
    for (const job of jobs.filter(job => !job.inboxArchived)) {
      const status = jobStatusValue(job);
      if (status === 'success') counts.successful++;
      if (['failed_app', 'failed_system', 'failed_timeout'].includes(status)) counts.failed++;
      if (['ACTIVE', 'READY'].includes(status) && !pendingIds.has(job.job_id)) counts.active++;
      if (['PENDING_JOBS', 'AWAITING_FUTURE'].includes(status)) counts.waiting++;
    }
    return route.fulfill({ json: counts });
  });
  await page.route('**/api/projects/v2/jobs', async route => {
    if (route.request().method() !== 'POST') return route.fallback();
    const request = route.request();
    if (request.headers()['content-type']?.startsWith('multipart/form-data')) {
      const body = request.postData()!;
      state.submissions.push(JSON.parse(body.match(/name="submission"\r\n\r\n([^\r]*)/)![1]));
      state.submittedFilenames.push(JSON.parse(body.match(/name="filenames"\r\n\r\n([^\r]*)/)![1]));
    } else state.submissions.push(request.postDataJSON());
    return route.fulfill({ json: { tenant_id: 'v2', job_id: `submitted-${state.submissions.length}`, goal_id: 'opaque', cell_id: 'cell-platform', cell_name: 'platform', repo: cells[0].repo } });
  });
  await page.route('**/api/projects/v2/user-inputs/pending', route => route.fulfill({ json: pendingJobs().map(job => ({ ...job, id: job.job_id, client_payload_revision: 1, request_id: job.job_id === 'one' ? review.state.native : `request-${job.job_id}`, requested_at: withRequirements && job.job_id === 'one' ? '2026-11-22T14:00:00Z' : '2026-11-21T14:00:00Z' })) }));
  await page.route('**/api/projects/v2/jobs/one/story', route => route.fulfill({ json: { job_id: 'one', status: 'running', root: null } }));
  await page.route('**/api/projects/v2/jobs/one/input-artifacts', route => route.fulfill({ json: { artifacts: [] } }));
  await page.route('**/api/projects/v2/jobs/one/review-workspace-diff?*', route => route.fulfill({ json: { error: 'No retained review boundary', diagnostic: { version: 1, code: 'review_diff_unavailable' } }, status: 422 }));
  await page.route('**/api/projects/v2/jobs/one/conversation?*', route => route.fulfill({ json: {
    tenant_id: 'v2', job_id: 'one', snapshot_token: 'snapshot', snapshot_revision: 1, completeness: 'complete',
    activity: { availability: 'available', value: jobs[0] },
    entries: [1, 2, 3, 4].map(index => ({ entry_id: `previous-${index}`, request_id: `previous-native-${index}`, kind: 'ordinary', title: { present: true, raw: `Earlier update ${index}` }, summary: { present: false }, requested_at: { present: false }, state: 'answered', locator: {}, form_fields: { question: 'Review the inbox layout' }, accepted_response: { present: true, raw: 'Keep the current review in focus.' }, actor: { provenance: 'reported_receipt', receipt: {}, legacy_user_id: { present: false } } })).concat([{
      entry_id: 'entry', request_id: review.state.native, kind: 'structured', title: { present: true, raw: review.state.request.title }, summary: { present: false }, requested_at: { present: false }, state: review.state.pending ? 'pending' : 'answered', locator: { generation_ordinal: 1 }, form_fields: { request_id: review.state.native, presentation: { type: 'review/v2' }, request: review.state.request, request_schema: { type: 'object' }, response_schema: { type: 'object' } }, accepted_response: { present: !!review.state.output, raw: review.state.output }, actor: { provenance: 'reported_receipt', receipt: review.state.output?.receipt, legacy_user_id: { present: false } },
      ...(review.state.output && { review_attachments: { request: [], response: review.state.output.response.attachments.map(ref => ({ artifact_id: ref.name, ref, associations: [], availability: 'retained' })) } }),
    }] as any),
  } }));
  return { ...review, ...state };
}

const pageErrors = new Map<Page, Error[]>();
const assistantRequests = new Map<Page, string[]>();
test.beforeEach(async ({ page, baseURL }) => {
  pageErrors.set(page, []);
  assistantRequests.set(page, []);
  page.on('request', request => {
    if (/\/assistant(?:\/|$)/.test(new URL(request.url()).pathname)) assistantRequests.get(page)!.push(request.url());
  });
  page.on('pageerror', error => pageErrors.get(page)!.push(error));
  await authorizeV2(page, baseURL!);
});
test.afterEach(async ({ page }) => {
  // The inbox must retain upstream's Assistant removal across shell, story,
  // embedded review and Compose navigation, without a capabilities probe.
  expect(assistantRequests.get(page), 'Removed Assistant API requests').toEqual([]);
  expect(pageErrors.get(page)).toEqual([]);
  assistantRequests.delete(page); pageErrors.delete(page);
});

for (const device of ['desktop', 'mobile'] as const) test.describe(`cell inbox on ${device}`, () => {
  const mobile = device === 'mobile';
  test.use({ hasTouch: mobile, isMobile: mobile, viewport: { width: mobile ? 390 : 1440, height: mobile ? 844 : 900 } });

  test('cell configuration shortcut opens that cell’s Config tab', async ({ page }) => {
    await inboxFixture(page);
    const cell = cellFixture(mobile ? 'cell-01' : 'platform', 'v2');
    const destination = `/project/v2/cells/${cell.id}?tab=configs`;
    await page.route('**/api/projects/v2/admin?*', route => {
      const params = new URL(route.request().url()).searchParams;
      expect(params.get('cellId')).toBe(cell.id);
      expect(params.get('panel')).toBe('configs');
      return route.fulfill({ json: {
        revision: 'cell-1', tenantRevision: 'tenant-1', configs: [], git: [], hooks: [], secretReferences: [], secretWrites: false,
      } });
    });

    await page.goto('/project/v2/jobs');
    const gear = page.getByRole('link', { name: 'Cell configuration', exact: true });
    const filter = page.getByRole('button', { name: 'Filter by status', exact: true });
    await expect(filter).toBeVisible();
    await expect(gear).toHaveCount(0);

    await page.goto(`/project/v2/jobs?inbox=cell&cellId=${cell.id}`);
    await expect(page.getByRole('heading', { name: cell.name, exact: true })).toBeVisible();
    await expect(page.getByRole('list', { name: 'Jobs' }).getByRole('listitem').first()).toBeVisible();
    await expect(gear).toHaveAttribute('href', destination);
    await filter.click();
    const allStatuses = page.getByRole('menuitem', { name: 'All statuses', exact: true });
    await allStatuses.click();
    await expect(allStatuses).toBeHidden();
    if (!mobile) {
      await filter.focus();
      await page.keyboard.press('Tab');
      await expect(gear).toBeFocused();
      await expect(page.getByRole('tooltip', { name: 'Cell configuration' })).toBeVisible();
    }
    await capture(page, `cell-inbox-configuration-gear-${device}`);
    if (mobile) await gear.tap();
    else await page.keyboard.press('Enter');

    await expect(page).toHaveURL(destination);
    await expect(page.getByRole('tab', { name: 'Config', exact: true })).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByText('No settings configured', { exact: true })).toBeVisible();
  });
});

test('flat inbox, pending badges, forty cells, Archive and browser-local read state', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await inboxFixture(page);
  await page.goto('/project/v2/jobs');
  await expect(page.getByRole('list', { name: 'Jobs' }).getByRole('listitem')).toHaveCount(44);
  const all = page.getByRole('navigation', { name: 'Inboxes' }).getByRole('link', { name: 'All', exact: true });
  const waiting = page.getByRole('link', { name: 'Inbox', exact: true });
  await expect(waiting.getByLabel('24 jobs')).toBeVisible();
  await waiting.click();
  await expect(page.getByRole('heading', { name: 'Inbox', exact: true })).toBeVisible();
  await expect(page.getByRole('list', { name: 'Jobs' }).getByRole('listitem')).toHaveCount(24);
  await all.click();
  await expect(page.locator('.inbox-job-row.waiting')).toHaveCount(24);
  await expect(page.getByRole('checkbox', { name: 'Select job job-44', exact: true })).toHaveCount(0);
  await expect(page.locator('.inbox-cell-scroll > a')).toHaveCount(8);
  await page.getByRole('button', { name: 'Search all cells' }).click();
  await page.getByRole('textbox', { name: 'Search cells' }).fill('cell-39');
  await page.getByRole('link', { name: 'cell-39', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'cell-39', exact: true })).toBeVisible();
  await expect(page.getByRole('checkbox', { name: 'Select job job-46', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Add cell' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'All Cells', exact: true })).toHaveAttribute('href','/project/v2/cells');
  await page.getByRole('button', { name: 'Show fewer cells' }).click();
  await all.click();
  await page.screenshot({ path: test.info().outputPath('inbox-desktop.png') });
  const row = page.getByRole('link', { name: 'platform: Make reviews easier to read', exact: true });
  await row.locator('time').hover();
  await expect(page.getByRole('tooltip', { name: /2026/ })).toBeVisible();
  await expect(row.getByLabel('Unread')).toBeVisible();
  await row.click(); await expect(page.getByRole('button', { name: 'Collapse navigation' })).toBeVisible();
  await page.getByRole('link', { name: 'Back to inbox', exact: true }).click();
  await expect(row.getByLabel('Unread')).toHaveCount(0);
  await page.getByRole('navigation', { name: 'Inboxes' }).getByRole('link', { name: 'Archive', exact: true }).click();
  await expect(page.getByRole('list', { name: 'Jobs' }).getByRole('listitem')).toHaveCount(8);
  await expect(page.locator('.inbox-job-row.unread')).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Archive', exact: true }).locator('.inbox-badge')).toHaveCount(0);
});

test('Active, Waiting and Failed filter visible jobs by scheduling and review state', async ({ page }) => {
  const fixture = await inboxFixture(page);
  Object.assign(fixture.jobs[1], { status: 'PENDING_JOBS', title: 'Visible dependency' });
  Object.assign(fixture.jobs[2], { status: 'AWAITING_FUTURE', title: 'Scheduled task' });
  Object.assign(fixture.jobs[3], { status: 'ACTIVE', title: 'Running task' });
  Object.assign(fixture.jobs[4], { title: 'Ready task' });
  fixture.withoutReviews.add('job-4');
  Object.assign(fixture.jobs[45], { status: 'PENDING_JOBS', store: 'ACTIVE', archived_at: undefined, title: 'Archived dependency' });
  Object.assign(fixture.jobs[24], { completion_status: 'failed_app', title: 'Visible failure' });
  Object.assign(fixture.jobs[25], { completion_status: 'failed_timeout', title: 'Visible timeout' });
  Object.assign(fixture.jobs[46], { completion_status: 'failed_system', title: 'Archived failure' });
  await page.goto('/project/v2/jobs');
  const navigation = page.getByRole('navigation', { name: 'Inboxes' });
  const list = page.getByRole('list', { name: 'Jobs' });
  await navigation.getByRole('link', { name: 'Active', exact: true }).click();
  await expect(list.getByRole('listitem')).toHaveCount(2);
  await expect(list).toContainText('Running task');
  await expect(list).toContainText('Ready task');
  expect(fixture.jobReads.at(-1)?.getAll('status')).toEqual(['ACTIVE','READY']);
  await navigation.getByRole('link', { name: 'Waiting', exact: true }).click();
  await expect(list.getByRole('listitem')).toHaveCount(2);
  await expect(list).toContainText('Visible dependency');
  await expect(list).toContainText('Scheduled task');
  expect(fixture.jobReads.at(-1)?.getAll('status')).toEqual(['PENDING_JOBS','AWAITING_FUTURE']);
  expect(fixture.jobReads.at(-1)?.get('includeHidden')).toBe('false');
  await navigation.getByRole('link', { name: 'Failed', exact: true }).click();
  await expect(list.getByRole('listitem')).toHaveCount(2);
  await expect(list).toContainText('Visible failure');
  await expect(list).toContainText('Visible timeout');
  expect(fixture.jobReads.at(-1)?.getAll('displayStatus')).toEqual(['failed_app', 'failed_system', 'failed_timeout']);
  expect(fixture.jobReads.at(-1)?.get('includeHidden')).toBe('false');
});

test('sidebar counts, cell expansion and status filters', async ({ page }) => {
  await page.setViewportSize({ width: 1360, height: 1080 });
  const fixture = await inboxFixture(page);
  Object.assign(fixture.jobs[3], { status: 'ACTIVE', title: 'Running task' });
  Object.assign(fixture.jobs[4], { status: 'PENDING_JOBS', title: 'Waiting on dependency' });
  Object.assign(fixture.jobs[5], { status: 'COMPLETED', completion_status: 'success', title: 'Shipped platform changes' });
  Object.assign(fixture.jobs[24], { completion_status: 'failed_timeout', title: 'Visible timeout' });
  Object.assign(fixture.jobs[44], { completion_status: 'success', title: 'Archived success' });
  Object.assign(fixture.jobs[45], { completion_status: 'failed_app', title: 'Archived failure' });
  await page.goto('/project/v2/jobs');
  const nav = page.getByRole('navigation', { name: 'Inboxes' });
  const navLink = (name: string) => nav.getByRole('link', { name, exact: true });
  const rows = page.getByRole('list', { name: 'Jobs' }).getByRole('listitem');
  const filter = page.getByRole('button', { name: /^Filter by status/ });
  const selectStatus = async (name: string) => {
    await filter.click();
    await page.getByRole('menuitem', { name, exact: true }).click();
  };
  await expect(navLink('Inbox').getByLabel('21 jobs')).toBeVisible();
  for (const name of ['Active', 'Waiting', 'Failed', 'Successful']) {
    await expect(navLink(name).getByLabel('1 job')).toBeVisible();
  }
  await expect(navLink('platform').getByLabel('5 pending responses')).toBeVisible();
  const cellLinks = nav.locator('.inbox-cell-scroll > a');
  await expect(cellLinks.first()).toHaveAttribute('aria-label', 'platform');
  await expect(navLink('All')).toBeVisible();
  const divider = nav.getByRole('separator');
  expect((await navLink('All').boundingBox())!.y - (await divider.boundingBox())!.y).toBeLessThan(15);
  await page.screenshot({ path: test.info().outputPath('sidebar-overview.png') });

  await page.getByRole('button', { name: 'Collapse navigation' }).click();
  await expect(nav).toHaveClass(/rail/);
  const archive = navLink('Archive');
  expect((await archive.boundingBox())!.y).toBeLessThan(1000);
  await page.mouse.move(400, 50);
  await page.screenshot({ path: test.info().outputPath('sidebar-collapsed-rail.png'), animations: 'disabled' });
  await nav.getByRole('button', { name: 'Expand cells list' }).click();
  await expect(cellLinks).toHaveCount(40);
  await expect(page.getByRole('button', { name: 'Collapse navigation' })).toBeVisible();
  await expect(cellLinks.nth(16)).toHaveAttribute('aria-label', 'cell-16');
  await expect(cellLinks.nth(17)).toHaveAttribute('aria-label', 'cell-17');
  for (const name of ['Inbox', 'Drafts', 'Active', 'Waiting', 'Failed', 'Successful', 'All', 'Archive']) {
    await expect(navLink(name)).toHaveCount(0);
  }
  await page.mouse.move(400, 50);
  await page.screenshot({ path: test.info().outputPath('sidebar-expanded-cells.png'), animations: 'disabled' });
  await nav.getByRole('button', { name: 'Show fewer cells' }).click();
  await expect(cellLinks).toHaveCount(8);

  await navLink('Successful').click();
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText('Shipped platform changes');
  await expect(filter).toHaveCount(0);
  await navLink('All').click();
  await page.getByRole('button', { name: 'Sort threads' }).click();
  await page.getByRole('menuitem', { name: 'Date (oldest first)' }).click();
  await expect(page.getByRole('menuitem', { name: 'Date (oldest first)' })).toBeHidden();
  await filter.click();
  await expect(page.getByRole('menuitem', { name: 'Succeeded', exact: true })).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('inbox-status-filter.png'), animations: 'disabled' });
  await page.getByRole('menuitem', { name: 'Succeeded', exact: true }).click();
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText('Shipped platform changes');
  await expect(page).toHaveURL(/sort=oldest.*status=success/);
  await selectStatus('Needs review');
  await expect(rows).toHaveCount(21);

  await navLink('platform').click();
  await selectStatus('Running');
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText('Running task');
  expect(fixture.jobReads.at(-1)?.get('cellNames')).toBe('platform');
  expect(fixture.jobReads.at(-1)?.get('displayStatus')).toBe('ACTIVE');

  await navLink('Archive').click();
  await selectStatus('Succeeded');
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText('Archived success');
  await selectStatus('All statuses');
  await expect(rows).toHaveCount(8);
});

test('All and cell inboxes query one visible page and Archive reads on demand', async ({ page }) => {
  const fixture = await inboxFixture(page);
  await page.route(/\/api\/projects\/v2\/jobs\?/, route => {
    const params = new URL(route.request().url()).searchParams;
    if (params.has('cellNames') || params.get('includeHidden') !== 'false') return route.fallback();
    fixture.jobReads.push(params);
    const visible = fixture.jobs.filter(job => !job.inboxArchived);
    return route.fulfill({ json: params.has('pageToken') ? { jobs: visible.slice(2) } : { jobs: visible.slice(0, 2), next_page_token: 'next' } });
  });
  await page.goto('/project/v2/jobs');
  const rows = page.getByRole('list', { name: 'Jobs' }).getByRole('listitem');
  const nav = page.getByRole('navigation', { name: 'Inboxes' });
  await expect(rows).toHaveCount(2);
  expect(fixture.jobReads.map(params => params.get('includeHidden'))).toEqual(['false']);
  await page.getByRole('button', { name: 'Load more jobs' }).click();
  await expect(rows).toHaveCount(44);
  expect(fixture.jobReads[1].get('pageToken')).toBe('next');
  await nav.getByRole('link', { name: 'platform', exact: true }).click();
  await expect(rows).toHaveCount(8);
  expect(fixture.jobReads.map(params => params.getAll('cellNames'))).toEqual([[], [], ['platform']]);
  expect(fixture.jobReads.map(params => params.get('includeLeaseActivity'))).toEqual(['true', 'true', 'true']);
  await nav.getByRole('link', { name: 'Inbox', exact: true }).click();
  await expect(rows).toHaveCount(24);
  expect(fixture.jobReads).toHaveLength(3);
  await nav.getByRole('link', { name: 'Archive', exact: true }).click();
  await expect(rows).toHaveCount(8);
  expect(fixture.jobReads.some(params => params.get('includeHidden') === 'true')).toBe(true);
  expect(fixture.jobReads.slice(3).every(params => !params.has('includeLeaseActivity'))).toBe(true);

  await nav.getByRole('link', { name: 'All', exact: true }).click();
  await expect(rows).toHaveCount(2);
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  await page.route(/\/api\/projects\/v2\/jobs\?.*cellNames=platform/, async route => {
    await held;
    await route.fulfill({ json: { jobs: [] } }).catch(() => {});
  });
  try {
    const requested = page.waitForRequest(request => new URL(request.url()).searchParams.get('cellNames') === 'platform');
    await nav.getByRole('link', { name: 'platform', exact: true }).click();
    await requested;
    await nav.getByRole('link', { name: 'All', exact: true }).click();
    await expect(rows).toHaveCount(2);
  } finally { release(); }
});

test('the header aligns search with the thread list and preserves sorting when a thread opens', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await inboxFixture(page, true);
  await page.goto('/project/v2/jobs');
  const header = page.getByRole('banner');
  const search = header.getByRole('searchbox', { name: 'Search threads' });
  const sidebar = page.locator('.desktop-navigation');
  const alignment = async () => {
    const sidebarEdge = await sidebar.evaluate(element => element.getBoundingClientRect().right);
    const searchEdge = await search.evaluate(element => element.closest('.inbox-thread-search')!.getBoundingClientRect().left);
    return Math.abs(sidebarEdge - searchEdge);
  };
  await expect.poll(alignment).toBeLessThan(1);
  const x = (label: string) => header.getByLabel(label, { exact: true }).evaluate(element => element.getBoundingClientRect().left);
  expect(await x('Runners')).toBeLessThan(await x('Settings'));
  expect(await x('Settings')).toBeLessThan(await x('User account'));
  await header.getByRole('button', { name: 'Collapse navigation' }).click();
  await expect.poll(alignment).toBeLessThan(1);
  const rows = page.getByRole('list', { name: 'Jobs' }).getByRole('listitem');
  await expect(rows.first()).toContainText('Make reviews easier to read');
  await expect(rows.first()).toContainText('Needs review');
  for (const [mode, first] of [['Date (oldest first)', 'Needs review'], ['Cell', 'cell-01'], ['Status', 'Finished'], ['Date (newest first)', 'Make reviews easier to read']]) {
    await page.getByRole('button', { name: 'Sort threads' }).click();
    await page.getByRole('menuitem', { name: mode, exact: true }).click();
    await expect(rows.first()).toContainText(first);
  }
  await page.getByRole('button', { name: 'Sort threads' }).click();
  await page.getByRole('menuitem', { name: 'Subject', exact: true }).click();
  await search.fill('Make reviews');
  await expect(rows).toHaveCount(1);
  await rows.first().getByRole('link', { name: 'platform: Make reviews easier to read' }).click();
  await expect(page.getByLabel('Job status')).toHaveText('Needs review');
  await page.getByRole('link', { name: 'Back to inbox' }).click();
  await expect(search).toHaveValue('Make reviews');
  expect(new URL(page.url()).searchParams.get('sort')).toBe('subject');
  await rows.first().getByRole('link', { name: 'platform: Make reviews easier to read' }).click();
  await search.fill('workflow');
  await expect(page).toHaveURL(/\/one(?:[?#]|$)/);
  await search.press('Enter');
  await expect(rows).toHaveCount(43);
});

test.describe('compact inbox dates and selection', () => {
  test.use({ locale: 'en-US', timezoneId: 'UTC' });

  test('sorts lease updates and fallback deadlines without changing read state', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 850 });
    await page.clock.setFixedTime(new Date('2026-11-22T16:30:00Z'));
    const fixture = await inboxFixture(page);
    const future = '2026-12-15T12:00:00Z';
    const firstUpdate = '2026-11-10T12:00:00Z';
    const secondUpdate = '2026-11-08T12:00:00Z';
    Object.assign(fixture.jobs[0], { status: 'ACTIVE', title: 'Job using a lease deadline', created_at: '2026-11-01T12:00:00Z', lease_expires_at: future });
    Object.assign(fixture.jobs[1], { status: 'ACTIVE', title: 'Job with a recorded lease update', last_lease_updated_at: firstUpdate, lease_expires_at: future });
    Object.assign(fixture.jobs[44], { title: 'Archived job using a lease deadline', lease_expires_at: '2026-12-28T12:00:00Z' });
    const detailHistory: string[] = [];
    page.on('request', request => { if (/\/jobs\/[^/]+\/events(?:\?|$)/.test(request.url())) detailHistory.push(request.url()); });
    await page.goto('/project/v2/jobs?inbox=active');
    const rows = page.getByRole('list', { name: 'Jobs' }).getByRole('listitem');
    const fallback = page.getByRole('link', { name: 'platform: Job using a lease deadline' });
    const refreshed = page.getByRole('link', { name: 'platform: Job with a recorded lease update' });
    await expect(rows).toHaveCount(2);
    await expect(rows.locator('time')).toHaveText(['Dec 15', 'Nov 10']);
    await expect(fallback.getByLabel('Unread')).toBeVisible();
    await fallback.click();
    await page.getByRole('link', { name: 'Back to inbox' }).click();
    await expect(fallback.getByLabel('Unread')).toHaveCount(0);
    await page.mouse.move(1020, 315);
    await page.screenshot({ path: test.info().outputPath('inbox-lease-date-fallback.png') });

    const sort = async (direction: 'oldest' | 'newest') => {
      await page.getByRole('button', { name: 'Sort threads' }).click();
      await page.getByRole('menuitem', { name: `Date (${direction} first)`, exact: true }).click();
    };
    await sort('oldest');
    await expect(rows.locator('time')).toHaveText(['Nov 10', 'Dec 15']);
    await sort('newest');

    Object.assign(fixture.jobs[0], { lease_expires_at: '2026-11-09T12:00:00Z' });
    const reload = () => page.getByRole('button', { name: 'Refresh inbox' }).click();
    await reload();
    await expect(rows.locator('time')).toHaveText(['Nov 10', 'Nov 9']);
    await expect(fallback.getByLabel('Unread')).toHaveCount(0);
    Object.assign(fixture.jobs[0], { lease_expires_at: future });
    await reload();
    await expect(rows.first().locator('time')).toHaveText('Dec 15');
    Object.assign(fixture.jobs[0], { last_lease_updated_at: secondUpdate });
    await reload();
    await expect(rows.locator('time')).toHaveText(['Nov 10', 'Nov 8']);
    await expect(refreshed.locator('time')).toHaveAttribute('datetime', firstUpdate);
    await expect(fallback.locator('time')).toHaveAttribute('datetime', secondUpdate);
    await expect(fallback.getByLabel('Unread')).toHaveCount(0);
    await page.mouse.move(1020, 315);
    await page.screenshot({ path: test.info().outputPath('inbox-lease-date-resolved.png') });

    const readsBeforeArchive = fixture.jobReads.length;
    await page.getByRole('navigation', { name: 'Inboxes' }).getByRole('link', { name: 'Archive', exact: true }).click();
    await expect(page.getByRole('link', { name: /Archived job using a lease deadline/ }).locator('time')).toHaveText('Dec 28');
    const archiveReads = fixture.jobReads.slice(readsBeforeArchive);
    expect(archiveReads).toHaveLength(3);
    expect(archiveReads.every(params => !params.has('includeLeaseActivity'))).toBe(true);
    expect(detailHistory).toEqual([]);
  });

  for (const width of [320, 1440]) test(`selection keeps job rows in place at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.clock.setFixedTime(new Date('2026-11-22T16:30:00Z'));
    await inboxFixture(page, true);
    await page.goto('/project/v2/jobs');
    const list = page.getByRole('list', { name: 'Jobs' });
    const rows = list.getByRole('listitem');
    await expect(rows).toHaveCount(44);
    const job = page.getByRole('link', { name: 'platform: Make reviews easier to read' });
    const actions = rows.filter({ has: job }).locator('.inbox-row-actions');
    if (width < 768) {
      await expect(list.getByRole('button', { name: /^(Copy job ID|Archive job) / })).toHaveCount(0);
    } else {
      await expect(actions.getByRole('button', { name: 'Copy job ID one', exact: true })).toBeVisible();
      await expect(actions.getByRole('button', { name: 'Archive job one', exact: true }).locator('svg')).toBeVisible();
    }
    await expect(job.locator('time')).toHaveText('2:00 PM');
    await job.click();
    await page.getByRole('link', { name: 'Back to inbox', exact: true }).click();
    await expect(job.getByLabel('Unread')).toHaveCount(0);
    await page.clock.setFixedTime(new Date('2026-11-23T00:01:00Z'));
    await page.getByRole('button', { name: 'Refresh inbox' }).click();
    await expect(job.locator('time')).toHaveText('Nov 22');
    const getRowTops = () => rows.evaluateAll(elements => elements.map(row => row.getBoundingClientRect().top));
    const initial = await getRowTops();
    const checkbox = page.getByRole('checkbox', { name: 'Select job one', exact: true });
    const all = page.getByRole('checkbox', { name: 'Select all jobs' });
    const options = page.getByRole('button', { name: 'Select jobs by' });
    const select = async (mode: string) => {
      await options.click();
      const item = page.getByRole('menuitem', { name: mode, exact: true });
      await expect(item).toBeInViewport();
      expect(await getRowTops(), `Opening the selection menu for ${mode}`).toEqual(initial);
      await item.click();
      await expect(item).toBeHidden();
      expect(await getRowTops(), `Choosing ${mode}`).toEqual(initial);
    };
    await checkbox.check();
    await expect(page.getByRole('button', { name: 'Archive selected' })).toBeVisible();
    await expect(all).toHaveJSProperty('indeterminate', true);
    expect(await getRowTops()).toEqual(initial);
    await checkbox.uncheck();
    expect(await getRowTops()).toEqual(initial);
    await select('All');
    await expect(all).toBeChecked();
    await select('None');
    await expect(checkbox).not.toBeChecked();
    await select('Finished');
    await expect(list.getByRole('checkbox', { checked: true })).toHaveCount(20);
    await expect(checkbox).not.toBeChecked();
    await select('Unfinished');
    await expect(list.getByRole('checkbox', { checked: true })).toHaveCount(24);
    await expect(checkbox).toBeChecked();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
  });
});

test('embedded review preserves draft through sidebar expansion and Settings, and sends the native response', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  const fixture = await inboxFixture(page);
  await page.route('**/api/projects/v2/admin*', route => route.fulfill({ json: { revision: '1', hooks: [], configs: [], git: [], secretReferences: [], secretWrites: false } }));
  await page.goto('/project/v2/jobs/one');
  await expect(page.getByRole('button', { name: 'Collapse navigation' })).toBeVisible({ timeout: 45_000 });
  await expect(page.locator('.inbox-history-message[open] > summary').filter({ hasText: 'Make reviews easier to read' })).toBeVisible();
  await v2Selected(page, 0);
  const primary = page.locator('.embedded-review .review-primary-document');
  const heading = primary.getByRole('heading', { name: 'Viewer changes', exact: true });
  const gear = primary.getByRole('button', { name: 'Document options' });
  expect(Math.abs((await heading.boundingBox())!.y - (await gear.boundingBox())!.y)).toBeLessThan(8);
  const attachments = page.locator('.embedded-review').getByRole('navigation', { name: 'Review attachments' });
  const icons = await attachments.locator('svg').evaluateAll(elements => elements.map(icon => getComputedStyle(icon).color));
  expect(new Set(icons).size).toBe(4);
  const link = primary.getByRole('link', { name: 'Open checks' });
  // Exercise browsers that leave the thread panel focused on a pointer activation.
  await page.getByRole('tabpanel', { name: 'Thread', exact: true }).focus();
  await link.dispatchEvent('click');
  const attachment = page.getByRole('dialog', { name: 'Acceptance checks', exact: true });
  await attachment.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(link).toBeFocused();
  await expect(page.getByText('2 earlier messages')).toBeVisible();
  const earlier = page.locator('.inbox-history-message').first();
  await earlier.locator('summary').click();
  await expect(earlier.getByLabel('Accepted response', { exact: true })).toBeVisible();
  await earlier.locator('summary').click();
  await page.locator('.embedded-review').getByRole('heading', { name: 'Viewer changes', exact: true }).evaluate(element => element.scrollIntoView({ block: 'start' }));
  await expect(page.getByText('FINAL DOCUMENT CONTENT', { exact: true })).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('inbox-review-reading.png') });
  await page.getByRole('button', { name: 'Ask a question', exact: true }).click();
  const editor = page.getByLabel('Question or requested change (required)', { exact: true });
  const initialHeight = (await editor.boundingBox())!.height;
  await editor.fill('One line of feedback.\n'.repeat(8));
  expect((await editor.boundingBox())!.height).toBeGreaterThan(initialHeight);
  expect(await editor.evaluate(el => el.scrollHeight <= el.clientHeight + 1)).toBe(true);
  await editor.fill('Keep this response while I inspect the cell list.');
  await page.getByRole('tab', { name: 'Execution', exact: true }).click();
  await page.getByRole('tab', { name: 'Thread', exact: true }).click();
  await expect(editor).toHaveText('Keep this response while I inspect the cell list.');
  await page.getByRole('region', { name: 'Response composer' }).getByRole('button', { name: 'Back', exact: true }).click();
  await page.getByRole('button', { name: 'Collapse navigation' }).click();
  await expect(page.locator('.desktop-navigation')).toHaveCSS('width', '76px');
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: test.info().outputPath('inbox-review-desktop.png'), animations: 'disabled' });
  await page.getByRole('link', { name: 'Settings', exact: true }).click();
  await page.getByRole('link', { name: 'Drafts', exact: true }).click();
  await page.getByRole('link', { name: /Review response · Keep this response/ }).click();
  await expect(page).toHaveURL(/\/jobs\/one\?/);
  await v2Selected(page, 0);
  await expect(editor).toHaveText('Keep this response while I inspect the cell list.');
  await page.getByRole('tab', { name: 'Execution', exact: true }).click();
  await page.keyboard.press('Control+Enter');
  expect(fixture.state.submits).toHaveLength(0);
  await page.getByRole('tab', { name: 'Thread', exact: true }).click();
  await page.getByRole('button', { name: 'Document options', exact: true }).focus();
  await page.keyboard.press('Control+Enter');
  await expect.poll(() => fixture.state.submits.length).toBe(1);
  expect(fixture.state.submits[0].response.feedback).toBe('Keep this response while I inspect the cell list.');
  await expect(page).toHaveURL(/\/jobs\?inbox=drafts$/);
});

test('quick send skips optional feedback and returns to the same filtered inbox', async ({page}) => {
  const fixture = await inboxFixture(page);
  const origin = '/project/v2/jobs?inbox=reviews&q=reviews';
  await page.goto(origin);
  await page.getByRole('link', {name:'platform: Make reviews easier to read',exact:true}).click();
  const quick = page.getByRole('button',{name:'Send Another recipe choice without feedback'});
  await expect(quick).toBeVisible();
  expect((await quick.boundingBox())!.width).toBe(20);
  await expect(page.getByRole('region',{name:'Response composer'})).toHaveCount(0);
  await quick.focus();
  await quick.press('Enter');
  await expect(page).toHaveURL(url => url.pathname + url.search === origin);
  expect(fixture.state.submits.map(item=>item.response)).toEqual([{direction:'other',feedback:'',attachments:[],settings:{}}]);
});

test('opens a closed review inline and retains its attachment preview across thread tabs', async ({ page }) => {
  const fixture = await inboxFixture(page);
  fixture.state.pending = false;
  fixture.jobs[0].title = '';
  Object.assign(fixture.jobs[0], { metadata: { cortex_submitted_by: 'author@example.com' } });
  const reads: string[] = [];
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (path.endsWith('/conversation') || path.endsWith('/conversation/entry')) reads.push(path);
  });
  await page.goto('/project/v2/jobs/one');
  await expect(page.getByRole('heading', { name: fixture.jobs[0].prompt, exact: true })).toBeVisible();
  await expect(page.locator('.inbox-original > summary')).toContainText('author@example.com');
  const latest = page.locator('.inbox-history-message[data-occurrence="entry"]');
  await expect(latest).toHaveAttribute('open', '');
  await expect(latest.locator('.thread-message-sender')).toHaveText('platform');
  await expect(latest.locator('.thread-message-subject')).toHaveText('Make reviews easier to read');
  await expect(latest).toHaveCSS('border-top-width', '0px');
  await expect(latest).toHaveCSS('border-bottom-width', '1px');
  const recorded = page.getByRole('region', { name: 'Recorded request', exact: true });
  await expect(recorded).toContainText(fixture.state.request.question);
  await expect(recorded.getByText('FINAL DOCUMENT CONTENT', { exact: true })).toBeVisible();
  const before = reads.length;
  await page.getByRole('tab', { name: 'Execution', exact: true }).click();
  await page.getByRole('tab', { name: 'Thread', exact: true }).click();
  await expect(recorded.getByText('FINAL DOCUMENT CONTENT', { exact: true })).toBeVisible();
  expect(reads).toHaveLength(before);
});

test('attachment drops in inline and popped-out replies survive navigation', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  const fixture = await inboxFixture(page);
  await page.route('**/api/projects/other/jobs?*', route => route.fulfill({ json: { jobs: [] } }));
  await page.route('**/api/projects/other/cells?*', route => route.fulfill({ json: { cells: [] } }));
  await page.route('**/api/projects/other/user-inputs/pending', route => route.fulfill({ json: [] }));
  await page.goto('/project/v2/jobs');
  const first = page.getByRole('region', { name: 'New message', exact: true });
  const docked = page.getByRole('region', { name: 'Popped-out review reply', exact: true });
  const feedback = 'Keep this question and its attachment.';
  const field = 'Question or requested change (required)';
  await page.getByRole('button', { name: 'New message', exact: true }).click();
  const firstBounds = (await first.boundingBox())!;
  await first.getByRole('button', { name: 'Minimize composer' }).click();
  await page.getByRole('link', { name: 'platform: Make reviews easier to read', exact: true }).click();
  await v2Selected(page, 0);
  const inline = page.getByRole('region', { name: 'Response composer', exact: true });
  await page.getByRole('button', { name: 'Another recipe choice', exact: true }).click();
  await expect(inline.getByRole('button', { name: 'Attach files to response' })).toHaveCount(0);
  await dropFiles(inline.getByRole('textbox'), 'not-allowed.txt');
  await expect(inline.getByText(/not-allowed\.txt/)).toHaveCount(0);
  await inline.getByRole('button', { name: 'Back', exact: true }).click();
  await page.getByRole('button', { name: 'Ask a question', exact: true }).click();
  await page.getByLabel(field, { exact: true }).fill(feedback);
  await page.getByLabel('Attach notes', { exact: true }).setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('Attached notes') });
  await dropFiles(inline.getByLabel(field, { exact: true }), 'inline.txt');
  await expect(inline.getByText(/inline\.txt/)).toBeVisible();
  await expect(inline.getByText(/not-allowed\.txt/)).toHaveCount(0);
  await inline.getByRole('button', { name: 'Send · Ask a question' }).scrollIntoViewIfNeeded();
  await capture(page, 'reply-inline-attachments');
  await expect(page.getByText('Draft', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Pop out reply', exact: true }).click();
  await expect(docked.getByLabel(field, { exact: true })).toHaveText(feedback);
  await expect(docked.getByText(/notes\.txt/)).toBeVisible();
  await first.getByRole('button', { name: 'Expand composer' }).click();
  expect((await first.boundingBox())!.x).toBe(firstBounds.x);
  const replyBounds = (await docked.boundingBox())!;
  expect(replyBounds.x + replyBounds.width).toBeLessThan(firstBounds.x);
  expect(replyBounds.height).toBe(firstBounds.height);
  const sendBounds = (await docked.getByRole('button', { name: 'Send · Ask a question', exact: true }).boundingBox())!;
  expect(replyBounds.y + replyBounds.height - sendBounds.y - sendBounds.height).toBeLessThan(24);
  await dropFiles(docked.locator('.review-v2-composer-header'), 'docked.txt');
  await expect(docked.getByText(/docked\.txt/)).toBeVisible();
  await capture(page, 'reply-docked-attachments');
  await page.getByRole('navigation', { name: 'Inboxes' }).getByRole('link', { name: 'All', exact: true }).click();
  await expect(docked.getByLabel(field, { exact: true })).toHaveText(feedback);
  await expect(page.getByRole('link', { name: 'platform: Make reviews easier to read', exact: true }).getByText('Draft', { exact: true })).toBeVisible();
  await switchProject(page, 'other');
  await expect(page).toHaveURL('/project/other/jobs?inbox=reviews');
  await expect(docked.getByLabel(field, { exact: true })).toHaveText(feedback);
  await docked.getByRole('button', { name: 'Maximize composer', exact: true }).click();
  await expect(docked).toHaveClass(/maximized/);
  await dropFiles(docked.locator('.review-reply-footer'), 'maximized.txt');
  await expect(docked.getByText(/maximized\.txt/)).toBeVisible();
  await docked.getByRole('button', { name: 'Restore composer size', exact: true }).click();
  await docked.getByRole('button', { name: 'Return reply to thread', exact: true }).click();
  await expect(page).toHaveURL(/\/jobs\/one\?/);
  await expect(docked).toHaveCount(0);
  await first.getByRole('button', { name: 'Minimize composer' }).click();
  await expect(inline.getByLabel(field, { exact: true })).toHaveText(feedback);
  for (const name of ['notes.txt', 'inline.txt', 'docked.txt', 'maximized.txt']) {
    await expect(inline.getByText(`${name} (`, { exact: false })).toBeVisible();
  }
  const send = page.waitForRequest('**/reviews/one/respond');
  await inline.getByLabel(field, { exact: true }).press('Control+Enter');
  expect((await send).postData()?.match(/filename="[^"]+"/g)).toEqual([
    'filename="notes.txt"', 'filename="inline.txt"', 'filename="docked.txt"', 'filename="maximized.txt"',
  ]);
  await expect.poll(() => fixture.state.submits.length).toBe(1);
  expect(fixture.state.submits[0].response.feedback).toBe(feedback);
});

test('old review links redirect to the inbox and the matching thread document', async ({ page }) => {
  const fixture = await inboxFixture(page);
  await page.goto('/project/v2/reviews');
  await expect(page).toHaveURL('/project/v2/jobs?inbox=reviews');
  await expect(page.getByRole('heading', { name: 'Inbox', exact: true })).toBeVisible();
  const query = new URLSearchParams({ review_id: fixture.state.request.review_id, document_id: 'review/source.txt' });
  await page.goto(`/project/v2/reviews/one?${query}`);
  await expect(page).toHaveURL(/\/v2\/jobs\/one\?/);
  await v2Selected(page, 2);
});

test('a recorded review question aligns with other thread messages and shows its reply attachment', async ({ page }) => {
  const fixture = await inboxFixture(page);
  fixture.state.pending = false;
  fixture.state.output = {
    response: { direction: 'ask', feedback: 'Please read the retained note.', settings: {}, attachments: [
      { kind: 'stored', name: 'note.md', stored: { key: { jobId: 'producer', taskOrdinal: 1, name: 'review/note.md', sizeBytes: 16 } } },
    ] },
    receipt: { actor: { id: 'review@example.com' } },
  };
  await page.route('**/jobs/producer/stored-document?*', route =>
    new URL(route.request().url()).searchParams.get('name') === 'review/note.md'
      ? route.fulfill({ contentType: 'text/markdown', body: '# Retained note' }) : route.fallback());
  await page.goto('/project/v2/jobs/one');
  const request = page.locator('details.inbox-history-message[data-occurrence="entry"]').filter({ hasText: fixture.state.request.title });
  const response = page.locator('details.inbox-history-message[data-occurrence="entry"]').filter({ hasText: 'Please read the retained note.' });
  await page.getByText('4 earlier messages', {exact:true}).click();
  await request.locator('summary').click();
  await expect(response).toHaveAttribute('open', '');
  await expect(response.locator('summary')).toContainText('Question');
  await expect(response.locator('summary')).not.toContainText('Please read the retained note.');
  await expect(response.getByLabel('Accepted response', {exact:true})).toContainText('Please read the retained note.');
  const card = response.getByLabel('Accepted response', {exact:true});
  await expect(card).toHaveCSS('border-left-width', '0px');
  await expect(card).toHaveCSS('margin-left', '0px');
  await expect(request.getByRole('region', { name: 'Recorded request' })).toBeVisible();
  await expect(request).not.toContainText('Please read the retained note.');
  await expect(request).not.toContainText('Accepted response');
  await response.getByRole('button', { name: 'note.md', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'note.md', exact: true }).getByRole('heading', { name: 'Retained note' })).toBeVisible();
});

test('a waiting thread uses listed job titles and looks up missing dependencies', async ({ page }) => {
  const fixture = await inboxFixture(page);
  fixture.state.pending = false;
  Object.assign(fixture.jobs[0], { status: 'PENDING_JOBS', wait_for: ['job-1', 'unlisted'] });
  fixture.jobs[1].title = 'Cached prerequisite';
  const reads: string[] = [];
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (path.endsWith('/tree-node')) reads.push(path);
  });
  await page.route('**/jobs/unlisted/tree-node', route => route.fulfill({ json: {
    node: { tenant_id: 'v2', job_id: 'unlisted', prompt: 'Run the unlisted prerequisite first.', status: 'ACTIVE' },
  } }));
  await page.goto('/project/v2/jobs');
  await page.getByRole('link', { name: 'platform: Make reviews easier to read', exact: true }).click();
  const dependencies = page.getByRole('list', { name: 'Jobs this thread is waiting for' });
  await expect(dependencies.getByRole('link', { name: 'Cached prerequisite' })).toHaveAttribute('href', '/project/v2/jobs/job-1');
  await expect(dependencies.getByRole('link', { name: 'Run the unlisted prerequisite first.' })).toHaveAttribute('href', '/project/v2/jobs/unlisted');
  expect(reads.filter(path => /\/(job-1|unlisted)\/tree-node$/.test(path))).toEqual(['/api/projects/v2/jobs/unlisted/tree-node']);
});

test('opens a single original message and presents its inputs as attachments', async ({ page }) => {
  const fixture = await inboxFixture(page);
  fixture.state.pending = false;
  const job = fixture.jobs[0];
  const opening = 'The original prompt starts here. ';
  job.prompt = opening + 'Keep the complete prompt readable when the message opens. '.repeat(3).trim();
  let fallbackReads = 0;
  await page.route('**/jobs/one/input-artifacts', route => {
    fallbackReads++;
    return route.fulfill({ json: { artifacts: [] } });
  });
  await page.route('**/jobs/one/conversation?*', route => route.fulfill({ json: {
    tenant_id: 'v2', job_id: 'one', completeness: 'complete', snapshot_token: 'snapshot', entries: [],
    activity: { availability: 'available', value: job },
    input_artifacts: [{ jobId: 'one', taskOrdinal: 0, inputOrdinal: 0, name: 'brief.md', sizeBytes: 20 }],
  } }));
  await page.route('**/jobs/one/tasks/0/artifacts/brief.md', route =>
    route.fulfill({ contentType: 'text/plain', body: '# Attached brief' }));
  await page.goto('/project/v2/jobs/one');
  const original = page.locator('.inbox-original');
  await expect(original).toHaveCount(1);
  await expect(original).toHaveAttribute('open', '');
  const sender = original.locator('.thread-message-sender');
  const subject = original.locator('.thread-message-subject');
  const prose = original.getByRole('region', { name: 'Job prompt' }).locator('p');
  await expect(sender).toHaveText('Requester');
  await expect(subject).toHaveText(job.title);
  await expect(subject).toBeVisible();
  await expect(prose).toHaveText(job.prompt);
  const openOffset = await subject.evaluate(element => element.getBoundingClientRect().top - element.closest('details')!.getBoundingClientRect().top);
  await original.locator(':scope > summary').click();
  await expect(original).not.toHaveAttribute('open', '');
  await expect(sender).toHaveText('Requester');
  await expect(subject).toHaveText(job.title);
  await expect(subject).toBeVisible();
  await expect(prose).toBeHidden();
  expect((await sender.boundingBox())!.y).toBeLessThan((await subject.boundingBox())!.y);
  const closedOffset = await subject.evaluate(element => element.getBoundingClientRect().top - element.closest('details')!.getBoundingClientRect().top);
  expect(openOffset).toBeCloseTo(closedOffset, 0);
  await original.locator(':scope > summary').click();
  await expect(prose).toBeVisible();
  await expect(prose).toHaveText(job.prompt);
  const attachments = original.getByRole('region', { name: 'Input attachments' });
  await expect(attachments).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Input artifacts' })).toHaveCount(0);
  const brief = attachments.getByRole('button', { name: 'brief.md', exact: true });
  await expect(brief.locator('svg[data-icon="file-markdown"]')).toBeVisible();
  await brief.click();
  const preview = page.getByRole('dialog', { name: 'brief.md', exact: true });
  await expect(preview.getByRole('heading', { name: 'Attached brief' })).toBeVisible();
  await preview.getByRole('button', { name: 'Document options' }).click();
  await expect(page.getByRole('dialog', { name: 'Document options' }).getByRole('link', { name: 'Download' }))
    .toHaveAttribute('href', /\/jobs\/one\/tasks\/0\/artifacts\/brief\.md$/);
  expect(fallbackReads).toBe(0);
});

for (const width of [390, 767, 768, 800]) test(`responsive inbox and story at ${width}px`, async ({ page }) => {
  await page.setViewportSize({ width, height: width === 800 ? 600 : 844 });
  await inboxFixture(page); await page.goto('/project/v2/jobs');
  await expect(page.getByRole('list', { name: 'Jobs' }).getByRole('listitem')).toHaveCount(44);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  if (width < 768) {
    await page.getByRole('button', { name: 'Open navigation' }).click();
    await expect(page.getByRole('dialog').getByRole('link', { name: 'Archive', exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toBeHidden();
    await expect(page.getByRole('button', { name: 'Open navigation' })).toBeFocused();
  }
  if (width === 390) await page.screenshot({ path: test.info().outputPath('inbox-phone.png') });
  await page.getByRole('link', { name: 'platform: Make reviews easier to read', exact: true }).click();
  const header = page.getByTestId('job-story-header');
  const cell = header.getByLabel('Job cell', { exact: true });
  const title = header.getByRole('heading', { name: 'Make reviews easier to read', exact: true });
  const status = header.getByLabel('Job status', { exact: true });
  await expect(cell).toHaveText('platform');
  const left = async (element: typeof cell) => (await element.boundingBox())!.x;
  expect(await left(header.getByRole('link', { name: 'Back to inbox' }))).toBeLessThan(await left(cell));
  expect(await left(cell)).toBeLessThan(await left(title));
  await expect(status).toHaveText('Needs review');
  expect(await status.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
  await expect(page.locator('.inbox-history-message[open] > summary').filter({ hasText: 'Make reviews easier to read' })).toBeVisible();
  await v2Selected(page, 0);
  await page.getByRole('button', { name: 'Ask a question', exact: true }).click();
  await page.getByLabel('Question or requested change (required)').fill('Please keep the response accessible.');
  await page.getByRole('button', { name: 'Send · Ask a question' }).scrollIntoViewIfNeeded();
  await expect(page.getByRole('button', { name: 'Send · Ask a question' })).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  if (width === 390) await page.screenshot({ path: test.info().outputPath('inbox-review-phone.png') });
});

for (const width of [390, 1440]) test(`archive confirmation uses the correct layout at ${width}px`, async ({ page }) => {
  await page.setViewportSize({ width, height: 844 });
  const fixture = await inboxFixture(page);
  Object.assign(fixture.jobs[24], { completion_status: 'success' });
  const archived: string[] = [];
  await page.route(/\/api\/projects\/v2\/jobs\/(one|job-24)$/, route => {
    if (route.request().method() !== 'DELETE') return route.fallback();
    const id = new URL(route.request().url()).pathname.split('/').at(-1)!;
    archived.push(id);
    fixture.jobs.find(job => job.job_id === id)!.inboxArchived = true;
    return route.fulfill({ status: 204 });
  });
  await page.goto('/project/v2/jobs?inbox=all');
  const select = page.getByRole('checkbox', { name: 'Select job one', exact: true });
  const archive = page.getByRole('button', { name: 'Archive selected' });
  await select.check();
  await archive.click();
  const dialog = page.getByRole('dialog', { name:'Archive job' });
  await expect(dialog.getByRole('textbox', { name: 'Cancellation message (optional)' })).toBeVisible();
  await dropFiles(dialog.getByRole('textbox', { name: 'Cancellation message (optional)' }), 'not-an-attachment.png');
  await expect(dialog).not.toHaveClass(/zoom-(appear|enter)/);
  if (width < 768) {
    await expect.poll(() => dialog.boundingBox()).toEqual({ x: 0, y: 0, width, height: 844 });
    await expect.poll(() => dialog.locator('.ant-modal-content').boundingBox()).toEqual({ x: 0, y: 0, width, height: 844 });
    const footer = (await dialog.locator('footer').boundingBox())!;
    expect(footer.y + footer.height).toBe(844);
  } else {
    const bounds = (await dialog.boundingBox())!;
    expect(bounds.x).toBeGreaterThan(0);
    expect(bounds.width).toBeLessThan(width);
    expect(bounds.y).toBeGreaterThan(0);
  }
  await expect(dialog.getByRole('button', { name: 'Send', exact: true })).toBeInViewport();
  expect(archived).toEqual([]);
  await dialog.getByRole('textbox').fill('We no longer need this review update.');
  await capture(page, `single-archive-composer-${width}px`);
  await dialog.getByRole('button', { name: 'Close composer' }).click();
  await expect(dialog).toHaveCount(0);
  await select.uncheck();
  await page.getByRole('checkbox', { name: 'Select job job-24', exact: true }).check();
  await archive.click();
  await expect.poll(() => archived).toEqual(['job-24']);
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

for (const width of [390, 1440]) test(`Cancel and Archive composers use exact targets and only text at ${width}px`, async ({ page, context }) => {
  await page.setViewportSize({ width, height: 844 });
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const fixture = await inboxFixture(page);
  Object.assign(fixture.jobs[0], { status: 'ACTIVE' });
  Object.assign(fixture.jobs[1], { status: 'ACTIVE', title: 'Update the release report' });
  Object.assign(fixture.jobs[24], { completion_status: 'failed_timeout', title: 'Finished validation' });
  const operations: { method: string; id: string; body: string | null }[] = [];
  await page.route(/\/api\/projects\/v2\/jobs\/(one|job-1|job-24)(?:\/cancel)?$/, async route => {
    const request = route.request();
    if (request.method() === 'GET') return route.fallback();
    const id = new URL(request.url()).pathname.split('/')[5];
    operations.push({ method: request.method(), id, body: request.postData() });
    await route.fulfill({ status: 204 });
  });
  await page.goto('/project/v2/jobs?inbox=all');
  const select = (id: string) => page.getByRole('checkbox', { name: `Select job ${id}`, exact: true });
  const dialog = page.getByRole('dialog');
  const send = dialog.getByRole('button', { name: 'Send', exact: true });
  const note = dialog.getByRole('textbox', { name: 'Cancellation message (optional)' });
  const form = dialog.locator('form');
  const chooseAction = (action: string) => page.getByRole('button', { name: `${action} selected`, exact: true }).click();
  const noAttachments = async (target: Locator) => {
    await expect(dialog.locator('input[type=file]')).toHaveCount(0);
    await expect(dialog.getByRole('button', { name: 'Attach files' })).toHaveCount(0);
    await expect(dialog.getByRole('list', { name: 'Attachments' })).toHaveCount(0);
    await dropFiles(target, 'discard.txt', 'discard.png');
    expect(await target.evaluate(element => {
      const data = new DataTransfer();
      data.items.add(new File(['x'], 'discard.txt', { type: 'text/plain' }));
      data.items.add(new File(['x'], 'discard.png', { type: 'image/png' }));
      return !element.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    })).toBe(true);
    await expect(page).toHaveURL(/inbox=all/);
  };
  await select('job-24').check();
  await expect(page.getByRole('button', { name: 'Cancel selected' })).toHaveCount(0);
  await chooseAction('Archive');
  await expect(dialog.getByText('archive: Finished validation')).toBeVisible();
  await expect(note).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Close composer' }).click();
  await select('one').check();
  await chooseAction('Cancel');
  await expect(dialog.getByText('platform', { exact: true })).toBeVisible();
  await expect(dialog.getByText('cancel: Make reviews easier to read')).toBeVisible();
  await expect(dialog.getByText('1 selected finished job will not be cancelled.')).toBeVisible();
  await expect(note).toBeFocused();
  await expect(note).toHaveAttribute('contenteditable', 'true');
  await noAttachments(note);
  const noteLabel = dialog.locator('label').filter({ hasText: 'Cancellation message (optional)' });
  await send.focus();
  await noteLabel.click();
  await expect(note).toBeFocused();
  await expect(note).toHaveCSS('outline-style', 'none');
  await expect(dialog.getByRole('button', { name: 'Markdown source' })).toHaveText('');
  await dialog.getByRole('button', { name: 'Formatting options' }).click();
  await expect(dialog.getByRole('toolbar', { name: 'Text formatting' })).toBeVisible();
  await capture(page, `cancel-formatting-${width}px`);
  await dialog.getByRole('button', { name: 'Markdown source' }).click();
  await send.focus();
  await noteLabel.click();
  await expect(note).toBeFocused();
  await expect(note).toHaveValue('');
  await page.evaluate(() => navigator.clipboard.writeText('Two lines\nfrom the clipboard'));
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+v' : 'Control+v');
  await expect(note).toHaveValue('Two lines\nfrom the clipboard');
  await page.keyboard.press('Enter');
  expect(operations).toHaveLength(0);
  await note.evaluate(element => {
    const data = new DataTransfer();
    data.setData('text/plain', 'and only the text');
    data.setData('text/html', '<img src="file.png">');
    data.items.add(new File(['pixels'], 'discard.png', { type: 'image/png' }));
    element.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  });
  const reason = 'Two lines\nfrom the clipboard\nand only the text';
  await expect(note).toHaveValue(reason);
  await capture(page, `mixed-selection-single-cancel-${width}px`);
  await page.keyboard.press('Control+Enter');
  await expect(dialog).toHaveCount(0);
  expect(operations).toEqual([{ method: 'POST', id: 'one', body: JSON.stringify({ reason }) }]);
  const cancellationReceipt = page.getByText('Cancellation requested for 1 job', { exact: true });
  await expect(cancellationReceipt).toBeVisible();
  await expect(cancellationReceipt).toHaveCount(0);

  await select('one').check();
  await select('job-1').check();
  await chooseAction('Cancel');
  const cancelTargets = dialog.getByRole('list', { name: 'Jobs to cancel' });
  await expect(cancelTargets.locator('small')).toHaveText(['job-1', 'one']);
  await expect(note).toHaveCount(0);
  await noAttachments(form);
  await capture(page, `bulk-cancel-composer-${width}px`);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Cancel selected' })).toBeFocused();

  await chooseAction('Archive');
  const archiveTargets = dialog.getByRole('list', { name: 'Jobs to archive' });
  await expect(archiveTargets.locator('small')).toHaveText(['job-24', 'job-1', 'one']);
  await expect(note).toHaveCount(0);
  await expect(send).toBeInViewport();
  await noAttachments(form);
  await capture(page, `bulk-archive-composer-${width}px`);
  await page.keyboard.press('Meta+Enter');
  await expect(dialog).toHaveCount(0);
  expect(operations.slice(1).sort((left, right) => left.id.localeCompare(right.id))).toEqual(
    ['job-1', 'job-24', 'one'].map(id => ({ method: 'DELETE', id, body: null })),
  );
  expect(fixture.submissions).toHaveLength(0);
  const message = await openCompose(page, 'platform');
  await message.getByLabel('Subject', { exact: true }).fill('Send ordinary attachments');
  const messageBody = message.getByRole('textbox', { name: 'Message', exact: true });
  await messageBody.click();
  await page.keyboard.insertText('An ordinary New Message');
  await message.getByLabel('Job attachments').setInputFiles({ name: 'picked.txt', mimeType: 'text/plain', buffer: Buffer.from('picked') });
  await dropFiles(messageBody, 'dropped.txt');
  await messageBody.evaluate(element => {
    const canvas = document.createElement('canvas');
    canvas.width = 24;
    canvas.height = 16;
    const context = canvas.getContext('2d')!;
    context.fillStyle = 'royalblue';
    context.fillRect(0, 0, 24, 16);
    const data = new DataTransfer();
    data.items.add(new File([Uint8Array.from(atob(canvas.toDataURL().split(',')[1]), char => char.charCodeAt(0))], 'diagram.png', { type: 'image/png' }));
    element.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  });
  const attachments = message.getByRole('list', { name: 'Attachments' });
  await expect(attachments.getByRole('listitem')).toHaveCount(2);
  const files = await attachments.locator('li > span:not(.anticon)').allTextContents();
  expect(files).toEqual(['picked.txt', 'dropped.txt']);
  await expect(message.getByRole('img', { name: 'diagram.png' })).toBeVisible();
  await message.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByText('Message sent', { exact: true })).toBeVisible();
  expect(fixture.submittedFilenames).toEqual([[...files, expect.stringMatching(/^pasted-.*\.png$/)]]);
});

for (const width of [390, 1440]) test(`Cancel and Archive composers trim rich-text padding without rewriting Markdown source at ${width}px`, async ({ page }) => {
  await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
  const fixture = await inboxFixture(page);
  Object.assign(fixture.jobs[0], { status: 'ACTIVE' });
  const operations: { method: string; reason: string }[] = [];
  await page.route(/\/api\/projects\/v2\/jobs\/one(?:\/cancel)?$/, async route => {
    const request = route.request();
    if (request.method() === 'GET') return route.fallback();
    operations.push({ method: request.method(), reason: request.postDataJSON().reason });
    await route.fulfill({ status: 204 });
  });

  const dialog = page.getByRole('dialog');
  const note = dialog.getByRole('textbox', { name: 'Cancellation message (optional)' });
  for (const { action, text, source, method, reason } of [
    { action: 'Cancel', text: '   ', method: 'POST', reason: 'Cancelled from Cortex' },
    { action: 'Archive', text: '  Release &#x20; notes &#x20;  ', method: 'DELETE', reason: 'Release \\&#x20; notes \\&#x20;' },
    { action: 'Cancel', text: '  &#x20;**Keep Markdown**&#x20;  ', source: true, method: 'POST', reason: '&#x20;**Keep Markdown**&#x20;' },
  ]) {
    await page.goto('/project/v2/jobs?inbox=all');
    await page.getByRole('checkbox', { name: 'Select job one', exact: true }).check();
    await page.getByRole('button', { name: `${action} selected`, exact: true }).click();
    await expectEditorFooter(dialog, dialog.getByRole('button', { name: 'Send', exact: true }));
    if (source) {
      await dialog.getByRole('button', { name: 'Formatting options' }).click();
      await capture(page, `cancellation-icons-${width}px`);
      await dialog.getByRole('button', { name: 'Markdown source' }).click();
    }
    await note.fill(text);
    if (action === 'Archive') {
      await expect(note).toHaveAttribute('contenteditable', 'true');
      await dialog.getByRole('button', { name: 'Send', exact: true }).focus();
      await dialog.locator('label').filter({ hasText: 'Cancellation message (optional)' }).click();
      await expect(note).toBeFocused();
      await expect(dialog.getByRole('button', { name: 'Markdown source' })).toHaveText('');
      await expect(dialog.getByRole('toolbar', { name: 'Text formatting' })).toBeHidden();
      await capture(page, `archive-icons-${width}px`);
    }
    if (source) await dialog.getByRole('button', { name: 'Rich text', exact: true }).click();
    await dialog.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    expect(operations.pop()).toEqual({ method, reason });
  }
});

test('attachment drops in New message follow picker validation and survive draft restore', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const fixture = await inboxFixture(page);
  await page.goto('/project/v2/jobs');
  const newMessage = page.getByRole('button', { name: 'New message', exact: true });
  const composers = page.getByRole('region', { name: 'New message', exact: true });
  await newMessage.click();
  const first = composers.first();
  const firstBounds = (await first.boundingBox())!;
  await expect(first.getByText('Cell', { exact: true })).toBeVisible();
  await expect(first.getByRole('toolbar', { name: 'Text formatting' })).toHaveCount(0);
  await first.getByRole('combobox', { name: 'Recipient cell' }).click();
  await page.getByRole('option', { name: 'platform', exact: true }).click();
  await expect(first.getByLabel('Subject', { exact: true })).toBeFocused();
  await expect(first.getByLabel('Subject', { exact: true })).toHaveCSS('outline-style', 'none');
  await first.getByLabel('Subject', { exact: true }).fill('Inbox request');
  await page.keyboard.press('Tab');
  await expect(first.getByLabel('Message', { exact: true })).toBeFocused();
  const footerOrder = ['Send', 'Attach files', 'Formatting options', 'Markdown source', 'Job settings', 'Discard draft'];
  for (const name of footerOrder) {
    await page.keyboard.press('Tab');
    await expect(first.getByRole('button', { name, exact: true })).toBeFocused();
  }
  for (const name of footerOrder.slice(0, -1).reverse()) {
    await page.keyboard.press('Shift+Tab');
    await expect(first.getByRole('button', { name, exact: true })).toBeFocused();
  }
  await page.keyboard.press('Shift+Tab');
  await expect(first.getByLabel('Message', { exact: true })).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(first.getByLabel('Subject', { exact: true })).toBeFocused();
  await first.getByRole('button', { name: 'Formatting options' }).click();
  await expect(first.getByRole('toolbar', { name: 'Text formatting' })).toBeVisible();
  await first.getByLabel('Message', { exact: true }).fill('First line\n\nSecond line');
  await first.getByLabel('Job attachments', { exact: true }).setInputFiles({ name: 'picked.txt', mimeType: 'text/plain', buffer: Buffer.from('Picked') });
  await dropFiles(first.getByLabel('Subject', { exact: true }), 'picked.txt');
  await expect(first.getByRole('alert')).toContainText('already attached');
  await dropFiles(first.getByLabel('Subject', { exact: true }), 'brief.txt', 'checklist.txt');
  await expect(first.getByRole('list', { name: 'Attachments' }).getByRole('listitem')).toHaveCount(3);
  await expect(first.getByRole('alert')).toHaveCount(0);
  const interceptedText = await first.getByLabel('Subject', { exact: true }).evaluate(element => {
    const dataTransfer = new DataTransfer();
    dataTransfer.setData('text/plain', 'ordinary text drag');
    return ['dragover', 'drop'].map(type => !element.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer })));
  });
  expect(interceptedText).toEqual([false, false]);
  await capture(page, 'new-message-docked-attachments');
  await newMessage.click();
  await expect(composers).toHaveCount(2);
  const second = composers.last();
  const secondBounds = (await second.boundingBox())!;
  expect((await first.boundingBox())!.x).toBe(firstBounds.x);
  expect(secondBounds.x + secondBounds.width).toBeLessThan(firstBounds.x);
  await second.getByLabel('Subject', { exact: true }).fill('Discard this draft');
  await second.getByRole('button', { name: 'Discard draft' }).click();
  await expect(composers).toHaveCount(1);
  await first.getByRole('button', { name: 'Maximize composer' }).click();
  await expect(first).toHaveClass(/maximized/);
  await dropFiles(first.getByLabel('Message', { exact: true }), 'wide.txt');
  await expect(first.getByText('wide.txt', { exact: true })).toBeVisible();
  await page.route('**/api/projects/v2/jobs', route => route.abort('connectionreset'), { times: 1 });
  await first.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(first.getByRole('status')).toHaveText('request failed');
  await expect(first.getByRole('alert')).toHaveCount(0);
  await first.getByRole('button', { name: 'Close composer' }).click();
  await page.getByRole('link', { name: 'Drafts', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Drafts', exact: true })).toBeVisible();
  await expect(page.getByText('Discard this draft')).toHaveCount(0);
  await page.getByRole('button', { name: 'Inbox request', exact: true }).click();
  await expect(composers.getByLabel('Message', { exact: true })).toContainText(/First line[\s\S]*Second line/);
  await expect(composers.getByRole('list', { name: 'Attachments' }).getByRole('listitem')).toHaveCount(4);
  await composers.getByLabel('Message', { exact: true }).press('Control+Enter');
  await expect(page.getByText('Message sent', { exact: true })).toBeVisible();
  await expect(composers).toHaveCount(0);
  await expect(page).toHaveURL('/project/v2/jobs?inbox=drafts');
  await expect.poll(() => fixture.submissions.length).toBe(1);
  expect(fixture.submissions[0].title).toBe('Inbox request');
  expect(fixture.submissions[0].inputs.prompt).toBe('First line\n\nSecond line');
  expect(fixture.submittedFilenames).toEqual([['picked.txt', 'brief.txt', 'checklist.txt', 'wide.txt']]);
  expect(fixture.submissions[0]).not.toHaveProperty('job_id');
  expect(fixture.submissions[0]).not.toHaveProperty('request_id');
});

test('mobile inbox and full-screen composers retain drafts and keep one window visible', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const fixture = await inboxFixture(page, true);
  const prompt = 'A long prompt without a title should use the width available on the phone. '.repeat(4).trim();
  Object.assign(fixture.jobs[1], { title: '', prompt });
  Object.assign(fixture.jobs[2], { title: 'Scheduled task', status: 'AWAITING_FUTURE' });
  Object.assign(fixture.jobs[3], { title: 'Running task', status: 'ACTIVE' });
  await page.goto('/project/v2/jobs');
  const compose = page.getByRole('button', { name: 'New message', exact: true });
  const windows = page.getByRole('region', { name: 'New message', exact: true });
  await compose.click();
  await windows.first().getByLabel('Subject', { exact: true }).fill('First draft');
  await compose.click();
  await windows.last().getByLabel('Subject', { exact: true }).fill('Second draft');
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(windows).toHaveCount(1);
  await expect(windows.getByLabel('Subject', { exact: true })).toHaveValue('Second draft');
  const fullScreen = { x: 0, y: 0, width: 390, height: 844 };
  await expect.poll(() => windows.boundingBox()).toEqual(fullScreen);
  await expect(windows.getByRole('button', { name: 'Minimize composer' })).toHaveCount(0);
  const recipient = windows.getByRole('combobox', { name: 'Recipient cell' });
  const subject = windows.getByLabel('Subject', { exact: true });
  const body = windows.getByLabel('Message', { exact: true });
  await expect(recipient).toHaveCSS('font-size', '16px');
  await recipient.click();
  await page.getByRole('option', { name: 'platform', exact: true }).click();
  await expect(subject).toBeFocused();
  await expect(subject).toHaveCSS('font-size', '16px');
  await body.click();
  await expect(body).toBeFocused();
  await expect(body).toHaveCSS('font-size', '16px');
  await body.fill('Compose at full width.');
  await expect.poll(() => windows.boundingBox()).toEqual(fullScreen);
  await dropFiles(body, 'mobile-brief.txt');
  await expect(windows.getByText('mobile-brief.txt', { exact: true })).toBeVisible();
  await capture(page, 'new-message-mobile-attachments');
  await windows.getByRole('button', { name: 'Close composer' }).click();
  await expect(windows.getByLabel('Subject', { exact: true })).toHaveValue('First draft');
  await windows.getByRole('button', { name: 'Close composer' }).click();
  await expect(windows).toHaveCount(0);

  const row = page.getByRole('link', { name: 'platform: Make reviews easier to read', exact: true });
  await expect(page.getByRole('link', { name: /^req:/ })).toHaveCount(0);
  const status = row.getByText('Needs review', { exact: true });
  const time = row.locator('time');
  expect((await status.boundingBox())!.x).toBeLessThan((await time.boundingBox())!.x);
  const preview = page.locator('.inbox-job-subject').filter({ hasText: prompt });
  await expect(preview).toHaveCSS('-webkit-line-clamp', '2');
  expect(await preview.evaluate(el => el.clientHeight < el.scrollHeight)).toBe(true);

  const openFolder = async (name: string) => {
    await page.getByRole('button', { name: 'Open navigation' }).click();
    await page.getByRole('dialog', { name: 'Navigation' }).getByRole('link', { name, exact: true }).click();
  };
  await openFolder('Active');
  await expect(page.getByRole('link', { name: 'platform: Running task', exact: true }).getByText('Running', { exact: true })).toBeVisible();
  await openFolder('Waiting');
  await expect(page.getByRole('link', { name: 'platform: Scheduled task', exact: true }).getByText('Scheduled', { exact: true })).toBeVisible();
  await openFolder('Inbox');
  await expect(row).toBeVisible();
  await expect(status).toHaveCount(0);
  await row.click();
  await v2Selected(page, 0);
  await page.getByRole('button', { name: 'Ask a question', exact: true }).click();
  const reply = page.getByRole('region', { name: 'Popped-out review reply', exact: true });
  await expect.poll(() => reply.boundingBox()).toEqual(fullScreen);
  await expect(page.locator('.embedded-review .review-v2-composer')).toHaveCount(0);
  const action = reply.getByRole('button', { name: 'Change response type: Ask a question' });
  await expect(action).toHaveText('Ask a question');
  await expect(reply.getByText('platform', { exact: true })).toBeVisible();
  const editor = reply.getByLabel('Question or requested change (required)');
  await expect(editor).toHaveCSS('font-size', '16px');
  await action.focus();
  await reply.locator('label').filter({ hasText: 'Question or requested change (required)' }).click();
  await expect(editor).toBeFocused();
  await editor.fill('Keep this mobile reply.');
  await dropFiles(editor, 'mobile-reply.txt');
  await expect(reply.getByText(/mobile-reply\.txt/)).toBeVisible();
  await capture(page, 'reply-mobile-attachments');
  await reply.getByRole('button', { name: 'Close composer' }).click();
  await expect(reply).toHaveCount(0);
  await openFolder('Drafts');
  await page.getByRole('link', { name: /Review response · Keep this mobile reply/ }).click();
  await expect(editor).toHaveText('Keep this mobile reply.');
  await expect(reply.getByText(/mobile-reply\.txt/)).toBeVisible();
  await editor.press('Meta+Enter');
  await expect(page.getByText('Response submitted', { exact: true })).toBeVisible();
  await expect(reply).toHaveCount(0);
  await expect(page.getByTestId('job-story-header').getByText('Draft', { exact: true })).toHaveCount(0);
  expect(fixture.state.submits).toHaveLength(1);
});

test('Drafts badge counts distinct persisted jobs, not draft rows', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const fixture = await inboxFixture(page);
  await page.goto('/project/v2/jobs?inbox=drafts');
  const nav = page.getByRole('navigation', { name: 'Inboxes' });
  const drafts = nav.getByRole('link', { name: 'Drafts', exact: true });
  const badge = drafts.locator('.inbox-badge');
  const list = page.getByRole('list', { name: 'Drafts' });
  const composer = page.getByRole('region', { name: 'New message', exact: true });
  const subject = 'Unsent release note';
  const expectSingleJob = async () => {
    await expect(badge).toHaveText('1');
    await expect(badge).toHaveAttribute('aria-label', '1 job');
    await expect(drafts).toHaveAccessibleDescription('1 job');
  };
  await page.getByRole('button', { name: 'New message', exact: true }).click();
  await composer.getByLabel('Subject', { exact: true }).fill(subject);
  await composer.getByRole('button', { name: 'Close composer' }).click();
  await expect(list.getByRole('button', { name: subject, exact: true })).toBeVisible();
  await expect(badge).toHaveCount(0);
  await expect(drafts).toHaveAccessibleDescription('');

  const all = nav.getByRole('link', { name: 'All', exact: true });
  const saveReviewDraft = async (feedback: string) => {
    await page.getByRole('link', { name: 'platform: Make reviews easier to read', exact: true }).click();
    await page.getByRole('button', { name: 'Ask a question', exact: true }).click();
    await page.getByLabel('Question or requested change (required)', { exact: true }).fill(feedback);
    await drafts.click();
  };
  const first = 'Clarify the release checks';
  const second = 'Confirm the rollout window';
  const firstReviewId = fixture.state.request.review_id;
  await all.click();
  await saveReviewDraft(first);
  await expect(list.getByRole('listitem')).toHaveCount(2);
  await expectSingleJob();

  fixture.state.native = 'native-two';
  fixture.state.request = { ...fixture.state.request, review_id: 'rollout-review' };
  await all.click();
  await Promise.all([
    page.waitForResponse('**/api/projects/v2/user-inputs/pending'),
    page.getByRole('button', { name: 'Refresh inbox' }).click(),
  ]);
  await saveReviewDraft(second);
  await expect(list.getByRole('listitem')).toHaveCount(3);
  for (const [feedback, reviewId] of [[first, firstReviewId], [second, 'rollout-review']]) {
    const query = new URLSearchParams({ input: '1', review_id: reviewId });
    await expect(list.getByRole('link', { name: `Review response · ${feedback}`, exact: true })).toHaveAttribute('href', `/project/v2/jobs/one?${query}`);
  }
  await expectSingleJob();
  await page.screenshot({ path: testInfo.outputPath('drafts-three-rows-one-job.png'), animations: 'disabled' });

  await list.getByRole('link', { name: `Review response · ${second}`, exact: true }).click();
  await expect(page.getByLabel('Question or requested change (required)', { exact: true })).toHaveText(second);
  await drafts.click();
  await list.getByRole('button', { name: subject, exact: true }).click();
  await expect(composer.getByLabel('Subject', { exact: true })).toHaveValue(subject);
  await composer.getByRole('button', { name: 'Close composer' }).click();

  const discardReviewDraft = async (feedback: string) => {
    await list.getByRole('checkbox', { name: `Select draft Review response · ${feedback}`, exact: true }).check();
    await page.getByRole('button', { name: 'Discard draft', exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Discard', exact: true }).click();
  };
  await discardReviewDraft(first);
  await expect(list.getByRole('listitem')).toHaveCount(2);
  await expectSingleJob();
  await discardReviewDraft(second);
  await expect(list.getByRole('listitem')).toHaveCount(1);
  await expect(list.getByRole('button', { name: subject, exact: true })).toBeVisible();
  await expect(badge).toHaveCount(0);
  await expect(drafts).toHaveAccessibleDescription('');
  await page.screenshot({ path: testInfo.outputPath('drafts-unsent-message-no-badge.png'), animations: 'disabled' });
});

test('Drafts can discard open composers and review responses without shifting the list', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await inboxFixture(page);
  await page.goto('/project/v2/jobs?inbox=drafts');
  const compose = page.getByRole('button', { name: 'New message', exact: true });
  const composers = page.getByRole('region', { name: 'New message', exact: true });
  for (const subject of ['Keep this draft', 'Discard this draft']) {
    await compose.click();
    await composers.last().getByLabel('Subject', { exact: true }).fill(subject);
  }
  const list = page.getByRole('list', { name: 'Drafts' });
  const keep = list.getByRole('checkbox', { name: 'Select draft Keep this draft' });
  const remove = list.getByRole('checkbox', { name: 'Select draft Discard this draft' });
  const top = () => list.evaluate(element => element.getBoundingClientRect().top);
  const initial = await top();
  await page.getByRole('button', { name: 'Select drafts by' }).click();
  await page.getByRole('menuitem', { name: 'All', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Discard drafts', exact: true })).toBeVisible();
  await keep.uncheck();
  await expect(remove).toBeChecked();
  expect(await top()).toBe(initial);
  await page.getByRole('group', { name: 'Draft actions' }).getByRole('button', { name: 'Discard draft', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Discard', exact: true }).click();
  await expect(list.getByRole('listitem')).toHaveCount(1);
  await expect(composers).toHaveCount(1);
  await expect(keep).not.toBeChecked();
  expect(await top()).toBe(initial);

  await composers.getByRole('button', { name: 'Close composer' }).click();
  await page.getByRole('navigation', { name: 'Inboxes' }).getByRole('link', { name: 'All', exact: true }).click();
  await page.getByRole('link', { name: 'platform: Make reviews easier to read', exact: true }).click();
  await page.getByRole('button', { name: 'Ask a question', exact: true }).click();
  await page.getByLabel('Question or requested change (required)', { exact: true }).fill('Unsent review response');
  await page.getByRole('link', { name: 'Drafts', exact: true }).click();
  await expect(list.getByRole('listitem')).toHaveCount(2);
  const bulkTop = await top();
  await page.getByRole('checkbox', { name: 'Select all drafts' }).check();
  await page.getByRole('button', { name: 'Discard drafts', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Discard', exact: true }).click();
  await expect(page.getByText('No saved drafts')).toBeVisible();
  await expect.poll(top).toBe(bulkTop);
});

for (const width of [1440, 768]) test(`upstream runner access and job requirements remain usable at ${width}px`, async ({ page }) => {
  await page.setViewportSize({ width, height: 900 });
  await inboxFixture(page, true);
  await page.goto('/project/v2/jobs');
  const runners = page.getByRole('link', { name: 'Runners', exact: true });
  await expect(runners).toHaveAttribute('href', '/project/v2/runners');
  await expect(runners).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole('button', { name: /Discuss|Assistant/ })).toHaveCount(0);
  const requirements = page.getByRole('link', { name: 'req: linux 4c/8g [browser]', exact: true });
  await expect(requirements).toBeInViewport({ ratio: 1 });
  expect(await requirements.evaluate(el => el.parentElement?.closest('a'))).toBeNull();
  const row = page.locator('.inbox-job-row').filter({ has: requirements });
  const subject = (await row.locator('.inbox-job-subject').boundingBox())!;
  const badge = (await requirements.locator('span').boundingBox())!;
  const date = (await row.locator('time').boundingBox())!;
  const cell = (await row.locator('.inbox-correspondent').boundingBox())!;
  expect(badge.x).toBeGreaterThanOrEqual(subject.x + subject.width);
  expect(Math.abs(badge.x + badge.width - date.x)).toBeLessThanOrEqual(1);
  const center = (box: { y: number; height: number }) => box.y + box.height / 2;
  for (const item of [subject, date, cell]) expect(Math.abs(center(item) - center(badge))).toBeLessThanOrEqual(1);
  const plainRow = page.locator('.inbox-job-row').filter({ hasNot: page.locator('.job-requirements-summary') }).first();
  expect((await row.boundingBox())!.height).toBe((await plainRow.boundingBox())!.height);
  expect((await requirements.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: test.info().outputPath(`inbox-upstream-${width}.png`), animations: 'disabled' });
  await requirements.click();
  await expect(page).toHaveURL(/jobs\/one\?.*tab=runtime/);
  await expect(page.getByRole('tab', { name: 'Execution', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('region', { name: 'Execution requirements' })).toContainText('4 cores');
  await page.getByRole('link', { name: 'Back to inbox', exact: true }).click();
  await expect(requirements).toBeVisible();
});

test('Trace2 preselects the recorded task boundary and loads patch context on demand', async ({page}) => {
  await inboxFixture(page);
  const reads: string[] = [];
  const points = [
    {scope_id:'root', chapter_ordinal:1, title:'Recipe body'},
    {scope_id:'build', chapter_ordinal:7, title:'Build scope'},
  ];
  let release!: () => void;
  const contextReady = new Promise<void>(resolve => { release = resolve; });
  page.on('request', request => {
    const url = new URL(request.url());
    if (url.pathname.startsWith('/api/projects/v2/jobs/one/')) reads.push(url.pathname.split('/').pop()!);
  });
  await page.route('**/jobs/one/recorded-trace', route => route.fulfill({json:{terminal:true, tasks:[
    {id:'first', path:['workflow','prepare'], op_type:'command_execution', title:'command_execution:run', status:'succeeded', task_ordinal:3, attempt:1, started_at:'2026-11-21T12:00:00.010Z', finished_at:'2026-11-21T12:00:01.250Z'},
    {id:'second', path:['workflow','review'], op_type:'nix:github:acme/tools/main#analyze', title:'extension_execution:execute', started_at:'2026-11-21T12:01:00Z', finished_at:'2026-11-21T13:03:45Z', status:'failed', task_ordinal:9, attempt:2, restart_scope_id:'build', restart_chapter_ordinal:7, output:{result:'recorded failure'}},
    {id:'third', path:['workflow','verify'], title:'extension_execution:execute', input:{selector:'nix:github:acme/tools#check'}, status:'running', started_at:'2026-11-21T13:08:01Z', task_ordinal:10, attempt:1},
    {id:'legacy', path:['workflow','legacy'], title:'input:generate_form', status:'succeeded', task_ordinal:7, attempt:1},
    {id:'fourth', path:['workflow','ask'], op_type:'input', title:'input:generate_form', status:'succeeded', started_at:'2026-11-21T13:04:00Z', finished_at:'2026-11-21T13:07:02Z', task_ordinal:11, attempt:1},
  ]}}));
  await page.route('**/jobs/one/restart-points', route => route.fulfill({json:points}));
  await page.route('**/jobs/one/restart-context?*', async route => {
    expect(new URL(route.request().url()).searchParams.get('scope_id')).toBe('build');
    await contextReady;
    await route.fulfill({json:{project_id:'v2', job_id:'one', scope_id:'build', chapter_ordinal:7, job:{}, visible:{}, redacted_paths:[]}});
  });
  await page.route('**/jobs/one/restart', route => route.fulfill({json:{job_id:'restarted'}}));
  await page.goto('/project/v2/jobs/one?tab=trace2');
  const table = page.getByRole('table', {name:'Recorded tasks'});
  await expect(table.getByRole('columnheader')).toHaveText(['Time', 'Name', 'Duration']);
  const shortTasks = page.getByRole('switch', {name:'Show < 10s'});
  await expect(shortTasks).not.toBeChecked();
  await expect(table.getByRole('button')).toHaveCount(4);
  await expect(table.getByRole('button', {name:/prepare:/})).toHaveCount(0);
  await shortTasks.click();
  await expect(table.getByRole('button')).toHaveCount(5);
  const prepare = table.getByRole('row').filter({hasText:'prepare:command_execution:run'});
  await expect(prepare.getByRole('cell')).toHaveText([/^\d{2}:\d{2}$/, 'prepare:command_execution:run', '1s']);
  await expect(prepare.locator('time')).toHaveAttribute('datetime','2026-11-21T12:00:00.010Z');
  await expect(table.getByRole('row').filter({hasText:'ask:input:generate_form'}).getByRole('cell').last()).toHaveText('3m2s');
  await expect(table.getByRole('button', {name:'legacy:input:generate_form', exact:true})).toBeVisible();
  await expect(table.getByRole('button', {name:/verify:check/}).getByRole('img', {name:'Running'})).toBeVisible();
  const failed = table.getByRole('row').filter({hasText:'review:analyze'});
  await expect(failed.getByRole('cell')).toHaveText([/^\d{2}:\d{2}$/, 'review:analyze (2)', '1h2m']);
  await expect(failed.getByRole('img', {name:'Failed'})).toBeVisible();
  await expect(table).not.toContainText('nix:github');
  await failed.getByRole('cell').last().click();
  await expect(failed.getByRole('button')).toHaveAttribute('aria-pressed','true');
  await page.getByRole('tab', {name:'Output', exact:true}).click();
  await expect(page.getByText(/recorded failure/).first()).toBeVisible();
  await page.getByRole('tab', {name:'Overview'}).click();
  await page.getByRole('button', {name:'Restart job', exact:true}).click();
  const dialog = page.getByRole('dialog', {name:'Restart Job'});
  await expect(dialog.getByText(/Build scope · Chapter 7/)).toBeVisible();
  expect(reads).toContain('restart-points');
  expect(reads).not.toContain('story');
  expect(reads).not.toContain('restart-context');
  await dialog.getByRole('switch').click();
  await expect(dialog.getByText('Loading restart context…')).toBeVisible();
  release();
  await expect(dialog.getByRole('region', {name:'Context before patching'})).toBeVisible();
  const submitted = page.waitForRequest(request => new URL(request.url()).pathname.endsWith('/one/restart'));
  await dialog.getByRole('button', {name:'Restart', exact:true}).click();
  expect((await submitted).postDataJSON()).toMatchObject({scope_id:'build', intent: 'independent'});
  expect(reads).not.toContain('story');
});

test('Trace2 shows chapter output status immediately before the op name', async ({page}, info) => {
  await inboxFixture(page);
  const tasks = [
    {id:'prepare', op_type:'command_execution', output:{summary:'Prepared workspace'}},
    {id:'review', op_type:'codex', output:{status:'ready', summary:'Candidate ready for review'}},
    {id:'verify', op_type:'check', output:{status:'  '}},
    {id:'report', op_type:'command_execution', output:{status:200}},
    {id:'finish', op_type:'command_execution'},
  ].map((entry, index) => ({
    ...entry, title:entry.op_type, path:['workflow', entry.id], status:'succeeded', attempt:1, task_ordinal:index + 1,
    started_at:`2026-11-21T12:0${index}:00Z`, finished_at:`2026-11-21T12:0${index + 1}:00Z`,
  }));
  await page.route('**/jobs/one/recorded-trace', route => route.fulfill({json:{terminal:true, tasks}}));
  await page.goto('/project/v2/jobs/one?tab=trace2');
  const table = page.getByRole('table', {name:'Recorded tasks'});
  const review = table.getByRole('button', {name:'ready review:codex', exact:true});
  await expect(review.locator(':scope > span')).toHaveText(['ready', 'review:codex']);
  for (const label of ['prepare:command_execution', 'verify:check', 'report:command_execution', 'finish:command_execution']) {
    await expect(table.getByRole('button', {name:label, exact:true}).locator(':scope > span')).toHaveText([label]);
  }
  await review.click();
  await page.getByRole('tab', {name:'Output', exact:true}).click();
  await expect(page.getByText(/Candidate ready for review/)).toBeVisible();
  await page.screenshot({path:info.outputPath('trace2-chapter-output-status.png'), animations:'disabled'});
});

test('Trace2 filters sub-ten-second tasks and dates the visible user waits across midnight', async ({page}) => {
  await inboxFixture(page);
  await page.route('**/jobs/one/recorded-trace', route => route.fulfill({json:{terminal:true, tasks:[
    {id:'prepare', title:'run', status:'succeeded', started_at:'2026-03-01T23:59:58', finished_at:'2026-03-02T00:00:07.999'},
    {id:'wait', path:['prompt'], op_type:'input', title:'input:collect_user_input', status:'succeeded', started_at:'2026-03-02T00:01:03', finished_at:'2026-03-02T00:01:13'},
  ]}}));
  await page.goto('/project/v2/jobs/one?tab=trace2');
  const table = page.getByRole('table', {name:'Recorded tasks'});
  const times = table.locator('time');
  const wait = table.getByRole('button', {name:'wait for user', exact:true});
  await expect(times).toHaveText(['00:00', '00:01']);
  await expect(wait).toHaveAttribute('aria-pressed', 'true');
  await expect(wait).toHaveCSS('color', 'rgb(105, 65, 165)');
  const toggle = page.getByRole('switch', {name:'Show < 10s'});
  await toggle.click();
  await expect(times).toHaveText(['03/01 23:59', '03/02 00:00', '03/02 00:01']);
  await table.getByRole('button', {name:'run', exact:true}).click();
  await toggle.click();
  await expect(times).toHaveText(['00:00', '00:01']);
  await expect(wait).toHaveAttribute('aria-pressed', 'true');
});

test('Trace2 uses worker measurements and shows estimated idle time even when short tasks are hidden', async ({page}) => {
  await inboxFixture(page);
  const metrics = {runtime:{status:'valid', report:{version:1, mutations:[
    {name:'c2j_task_duration_seconds', kind:'histogram', op:'observe', unit:'s', labels:{phase:'preparation'}, value:2},
    {name:'c2j_task_duration_seconds', kind:'histogram', op:'merge', unit:'s', labels:{phase:'execution'}, delta:{count:1, sum:3}},
    {name:'c2j_task_preparation_component_seconds', kind:'histogram', op:'observe', unit:'s', labels:{component:'input'}, value:1},
  ]}}, producer:{status:'valid', report:{version:1, mutations:[
    {name:'tokens_used', kind:'counter', op:'add', value:42},
  ]}}};
  const longName = 'long_task_name_'.repeat(15);
  const tasks = [
    {id:'prior', title:'prepare', started_at:'2026-11-01T11:59:50', finished_at:'2026-11-01T12:00:00'},
    {id:'work', title:longName, started_at:'2026-11-01T12:00:00', finished_at:'2026-11-01T12:01:05', metrics},
    {id:'ask', title:'input:collect_user_input', started_at:'2026-11-01T12:01:05', finished_at:'2026-11-01T12:04:05', metrics},
    {id:'after', title:'verify', started_at:'2026-11-01T12:04:05', finished_at:'2026-11-01T12:04:15'},
  ].map(task => ({...task, status:'succeeded', attempt:1}));
  await page.route('**/jobs/one/recorded-trace', route => route.fulfill({json:{terminal:true, tasks}}));
  await page.goto('/project/v2/jobs/one?tab=trace2');
  const table = page.getByRole('table', {name:'Recorded tasks'});
  const gap = table.getByRole('row').filter({hasText:'waiting for resources'});
  await expect(gap.getByRole('cell')).toHaveText(['12:00','waiting for resources','1m0s']);
  const work = table.getByRole('row').filter({hasText:longName});
  await expect(work).toHaveCount(0);
  await page.getByRole('switch', {name:'Show < 10s'}).click();
  await expect(work.getByRole('cell')).toHaveText(['12:01', longName, '5s']);
  await expect(gap).toHaveCount(1);
  await work.getByRole('button').click();
  await expect(page.getByRole('tab', {name:'Info', exact:true})).toHaveAttribute('aria-selected', 'true');
  await page.getByRole('tab', {name:'Overview', exact:true}).click();
  const overview = page.getByRole('tabpanel', {name:'Overview', exact:true});
  await expect(overview.getByText('Estimated worker start', {exact:true})).toBeVisible();
  await page.getByRole('tab', {name:'Metrics', exact:true}).click();
  const panel = page.getByRole('tabpanel', {name:'Metrics', exact:true});
  await expect(panel.getByText('Preparation time', {exact:true})).toBeVisible();
  await expect(panel.getByText('Execution time', {exact:true})).toBeVisible();
  await expect(panel.getByText('tokens_used', {exact:true})).toBeVisible();
  await panel.getByText('Full metric reports').click();
  await expect(panel.locator('pre')).toContainText('c2j_task_preparation_component_seconds');
  for (const width of [1200, 375]) {
    await page.setViewportSize({width, height:800});
    await expect.poll(() => table.evaluate(el => el.parentElement!.scrollWidth - el.parentElement!.clientWidth)).toBeLessThanOrEqual(1);
  }
});

test('Execution shows the recorded Git recipe path and full commit', async ({page}) => {
  const fixture = await inboxFixture(page);
  await page.route(/\/api\/projects\/v2\/jobs\/one(?:\?.*)?$/, route => route.fulfill({json:{...fixture.jobs[0], job_type:'recipe'}}));
  const path = 'https://example.org/recipes.git//.c2/recipes/build.yaml';
  const commit = '7fe41a14a5f604f51b206e5de123a6f68d6eb602';
  await page.route('**/jobs/one/recipe-source', route => route.fulfill({json:{path, commit}}));
  await page.goto('/project/v2/jobs/one?tab=runtime');
  const source = page.getByRole('region', {name:'Recipe source'});
  await expect(source.getByText(path, {exact:true})).toBeVisible();
  await expect(source.getByText(commit, {exact:true})).toBeVisible();
});

test('independent restart ignores stale saves and retries exactly the confirmed request', async ({ page }, testInfo) => {
  await inboxFixture(page);
  await page.setViewportSize({width: 1440, height: 1000});
  await page.route('**/jobs/one/restart-points', route => route.fulfill({json: [
    {scope_id: 'submission', chapter_ordinal: 0, title: 'Original submission'},
    {scope_id: 'build', chapter_ordinal: 7, title: 'Build scope'},
  ]}));
  const posts: string[] = [];
  await page.route('**/jobs/one/restart', route => {
    posts.push(route.request().postData()!);
    return posts.length === 1 ? route.abort('connectionfailed') : route.fulfill({json: {job_id: 'restarted'}});
  });
  const key = 'json-patch-v2:cortex:restart:v2:one';
  const readStorage = () => page.evaluate(storageKey => sessionStorage.getItem(storageKey), key);
  await page.goto('/project/v2/jobs/one');
  const open = async () => {
    const restart = page.getByRole('button', { name: 'Restart', exact: true });
    if (!await restart.isVisible()) await page.locator('.inbox-story-more > summary').click();
    await page.getByRole('button', { name: 'Restart', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Restart Job' });
    await expect(dialog.getByText('Restart as an independent job')).toBeVisible();
    return dialog;
  };
  const capture = async (name: string) => {
    const modal = page.getByRole('dialog', { name: 'Restart Job' });
    await expect(modal).not.toHaveClass(/ant-zoom/);
    await expect(modal).toHaveCSS('opacity', '1');
    await page.screenshot({path: testInfo.outputPath(`${name}.png`), animations: 'disabled'});
  };
  for (const [index, fields] of [
    {goal: {mode: 'continue'}}, {}, {goal: {}}, {goal: {mode: ''}}, {goal: {mode: 'new'}},
    {intent: 'unknown'}, {intent: 'independent', goal: null},
  ].entries()) {
    const payload = {scope_id: 'submission', ...fields};
    const old = JSON.stringify({payload: JSON.stringify(payload), request: {...payload, request_id: `old-${index}`}});
    await page.evaluate(([storageKey, value]) => sessionStorage.setItem(storageKey, value), [key, old]);
    const dialog = await open();
    await expect(dialog.getByText("Earlier restart request can't be retried")).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Retry saved request' })).toHaveCount(0);
    await expect(dialog.getByText('Saved restart request', { exact: true })).toHaveCount(0);
    expect(await readStorage()).toBe(old);
    expect(posts).toHaveLength(0);
    if (index === 0) await capture('stale-save-reopen');
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(dialog).toBeHidden();
    expect(await readStorage()).toBe(old);
  }
  await page.evaluate(storageKey => sessionStorage.removeItem(storageKey), key);
  const dialog = await open();
  const choose = async (label: RegExp) => {
    await dialog.getByRole('combobox', { name: 'Restart point' }).press("ArrowDown");
    await page.locator(".ant-select-item-option").filter({ hasText: label }).click();
  };
  await choose(/Build scope/);
  await expect(page.locator('.ant-select-dropdown:visible')).toHaveCount(0);
  await capture('deliberate-confirmation');
  expect(posts).toHaveLength(0);
  expect(await readStorage()).toBeNull();
  await dialog.getByRole('button', { name: 'Restart', exact: true }).click();
  await expect(dialog.getByText('Restart failed', { exact: true })).toBeVisible();
  expect(posts).toHaveLength(1);
  expect(JSON.parse(posts[0])).toEqual({scope_id: 'build', intent: 'independent', request_id: expect.any(String)});
  const saved = await readStorage();
  expect(JSON.stringify(JSON.parse(saved!).request)).toBe(posts[0]);
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(dialog).toBeHidden();
  await open();
  await expect(dialog.getByText(/Original submission · Chapter 0/)).toBeVisible();
  expect(await readStorage()).toBe(saved);
  expect(posts).toHaveLength(1);
  await expect(dialog.getByRole('button', { name: 'Retry saved request' })).toBeEnabled();
  await capture('valid-saved-retry');
  await dialog.getByRole('button', { name: 'Retry saved request' }).click();
  await expect(page).toHaveURL(/\/jobs\/restarted(?:[?#]|$)/);
  expect(posts).toEqual([posts[0], posts[0]]);
  expect(await readStorage()).toBeNull();
});
