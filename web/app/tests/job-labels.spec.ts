import { expect, test, type Page } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { jobIdentity, mockCells } from './helpers/cells';

const base = '/api/projects/tenant';
const label = { key: 'stage', value: 'needs-review', color: 'purple', version: '1' };
const row = (index: number) => ({
  ...jobIdentity, tenant_id: 'tenant', job_id: `thread-${index}`, title: ['Ship better reviews', 'Confirm the checklist', 'Check the integration'][index] ?? `Pending thread ${index}`,
  created_at: '2026-11-28T01:00:00Z', status: 'READY', store: 'ACTIVE', job_type: 'recipe', client_payload_revision: 1,
  ...(index < 2 ? { labels: index === 0 ? [label] : [], labels_projection: 'projected' } : {}),
});

async function fixture(page: Page, baseURL: string, size: number) {
  const rows = Array.from({ length: size }, (_, index) => row(index));
  const requests: string[] = [];
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith('/api/')) requests.push(path);
  });
  await page.context().addCookies([{name: 'colony2:user:email', value: 'review@example.com', url: baseURL}]);
  await page.addInitScript(() => {
    const receive = new Map<string, EventListener>();
    const state = { count: 0, snapshot: (inputs: unknown[]) => receive.get('inputs_changed')?.(new MessageEvent('inputs_changed', {data: JSON.stringify({ inputs })})) };
    Reflect.set(window, 'fixtureStream', state);
    window.EventSource = class {
      readyState = 1;
      constructor() { state.count++; }
      close() {}
      addEventListener(event: string, listener: EventListener) { receive.set(event, listener); }
    } as unknown as typeof EventSource;
  });
  await mockCells(page, ['platform']);
  await page.route('**/api/projects', route => route.fulfill({ json: [{ id: 'tenant', tenant_id: 'tenant', name: 'Tenant' }] }));
  await page.route(`**${base}/jobs?*`, route => {
    const query = new URL(route.request().url()).searchParams;
    const next = query.has('pageToken');
    return route.fulfill({ json: next ? {jobs: [row(90)]} : {jobs: rows, next_page_token: 'second-page'} });
  });
  const inputs = () => rows.map(job => ({ ...job, id: job.job_id, request_id: `review-${job.job_id}` }));
  await page.route(`**${base}/user-inputs/pending`, route => route.fulfill({ json: inputs() }));
  return { rows, requests, inputs };
}

async function capture(page: Page, file: string) {
  const output = process.env.CORTEX_LABEL_REVIEW_DIR;
  if (!output) return;
  await mkdir(output, {recursive: true});
  await page.screenshot({path: `${output}/${file}.png`, animations: 'disabled'});
}

for (const view of ['Threads', 'Reviews']) {
  test(`${view}: labels stay on the metadata line without changing status visibility`, async ({ page, baseURL }) => {
    const { requests } = await fixture(page, baseURL!, 3);
    await page.setViewportSize({width: 1440, height: 900});
    await page.goto(`/project/tenant/jobs${view === 'Reviews' ? '?inbox=reviews' : ''}`);
    const list = page.getByRole('list', {name: 'Jobs'});
    const item = (id: number) => list.getByRole('listitem').filter({has: page.getByRole('checkbox', {name: `Select job thread-${id}`})});
    const chip = item(0).getByText('stage=needs-review', {exact: true});
    const status = item(0).locator('.inbox-job-status > .ant-tag');
    const unavailable = item(2).getByText('Labels unavailable', {exact: true});
    await expect(list.getByRole('listitem')).toHaveCount(3);
    await expect.poll(() => requests.filter(path => path.endsWith('/pending')).length).toBe(1);
    if (view === 'Reviews') await expect(status).toHaveText('Needs review');
    await expect(chip).toBeVisible();
    await expect(item(1).getByRole('group', {name: 'Job labels'})).toHaveCount(0);
    await expect(item(1).getByText('Labels unavailable')).toHaveCount(0);
    await expect(list.getByText('No labels', {exact: true})).toHaveCount(0);
    await expect(unavailable).toBeVisible();

    for (const width of [1440, 390, 320]) {
      await page.setViewportSize({width, height: 900});
      const compactReviews = view === 'Reviews' && width < 768;
      const neighbor = compactReviews ? item(0).locator('.inbox-job-stamp time') : status;
      if (compactReviews) {
        await expect(list.getByText('Needs review', {exact: true})).toHaveCount(0);
        await expect(item(0).locator('.inbox-job-stamp').getByRole('group', {name: 'Job labels'})).toBeVisible();
        await expect(item(1).locator('.inbox-job-stamp .inbox-job-status')).toBeHidden();
      } else {
        await expect(status).toBeVisible();
      }
      await expect(chip).toHaveCSS('white-space', 'nowrap');
      await expect(chip).toHaveCSS('border-top-left-radius', '8px');
      await expect.poll(async () => {
        const [neighborBox, chipBox] = await Promise.all([neighbor.boundingBox(), chip.boundingBox()]);
        if (!neighborBox || !chipBox) return false;
        const beside = compactReviews ? chipBox.x + chipBox.width <= neighborBox.x : chipBox.x >= neighborBox.x + neighborBox.width;
        return beside && Math.abs(chipBox.y + chipBox.height / 2 - neighborBox.y - neighborBox.height / 2) < 1;
      }).toBe(true);
      const [labeled, empty] = await Promise.all([item(0).boundingBox(), item(1).boundingBox()]);
      expect(labeled!.height).toBe(empty!.height);
      expect(await page.locator('body').evaluate(body => body.scrollWidth)).toBeLessThanOrEqual(width);
      if (width !== 320) await capture(page, `inline-${view.toLowerCase()}-${width === 1440 ? 'desktop' : 'narrow'}`);
    }
  });

  test(`${view}: labels arrived inline for one and many rows`, async ({ browser, baseURL }) => {
    const observed: string[][] = [];
    for (const count of [1, 12]) {
      const context = await browser.newContext({ baseURL, viewport: {width: 1440, height: 1000} });
      try {
        const page = await context.newPage();
        const { requests, inputs } = await fixture(page, baseURL!, count);
        await page.goto(`/project/tenant/jobs${view === 'Reviews' ? '?inbox=reviews' : ''}`);
        const list = page.getByRole('list', {name: 'Jobs'});
        await expect(list.getByRole('listitem')).toHaveCount(count);
        await expect(list.getByText('stage=needs-review', {exact: true})).toHaveClass(/ant-tag-purple/);
        await expect(list.getByRole('button', {name: /add label|remove label/i})).toHaveCount(0);
        await expect.poll(() => requests.filter(path => path.endsWith('/pending')).length).toBe(1);
        const streamCount = await page.evaluate(() => Reflect.get(window, 'fixtureStream').count);
        expect(streamCount).toBe(1);
        const counted = requests.filter(path => path.startsWith(base) && /\/(jobs|user-inputs)(\/|$)/.test(path));
        expect(counted.every(path => path === `${base}/jobs` || path === `${base}/user-inputs/pending`), counted.join('\n')).toBe(true);
        observed.push(counted.slice().sort());
        if (count === 12) {
          await expect(list.getByText('No labels', {exact: true})).toHaveCount(0);
          await expect(list.getByText('Labels unavailable', {exact: true})).toHaveCount(10);
          await capture(page, view.toLowerCase());
          if (view === 'Threads') {
            await page.getByRole('button', {name: 'Load more jobs'}).click();
            await expect(list.getByRole('listitem')).toHaveCount(13);
            expect(requests.filter(path => path === `${base}/jobs`)).toHaveLength(2);
          } else {
            const updated = inputs();
            updated[0] = { ...updated[0], labels: [{...label, value: 'approved', color: 'green', version: '2'}] };
            await page.evaluate(rows => Reflect.get(window, 'fixtureStream').snapshot(rows), updated);
            await expect(list.getByText('stage=approved', {exact: true})).toHaveClass(/ant-tag-green/);
            expect(requests.filter(path => path === `${base}/user-inputs/pending`)).toHaveLength(1);
          }
        }
      } finally {
        await context.close();
      }
    }
    console.log(`${view} browser paths for 1 and 12 rows: ${JSON.stringify(observed)}; one stream subscription each`);
    expect(observed[0]).toEqual(observed[1]);
  });
}

test('thread uses recorded versions and refreshes after conflicts and receipts lost in transit', async ({ page, baseURL }) => {
  const { rows, requests } = await fixture(page, baseURL!, 1);
  const thread = { ...rows[0], can_edit_labels: true, labels: [label] };
  const mutations: unknown[] = [];
  let detailReads = 0;
  let detailUnavailable = false;
  await page.route(`**${base}/jobs/thread-0`, route => {
    detailReads++;
    if (detailUnavailable) return route.fulfill({ status: 503, json: {error: 'temporarily unavailable'} });
    return route.fulfill({json: thread});
  });
  await page.route(`**${base}/jobs/thread-0/conversation?*`, route => route.fulfill({ json: {
    tenant_id: 'tenant', job_id: 'thread-0', snapshot_token: 'fixture', snapshot_revision: 1,
    completeness: 'complete', entries: [], input_artifacts: [], current_input: null,
    activity: { availability: 'available', value: thread },
  } }));
  await page.route(`**${base}/jobs/thread-0/labels*`, async route => {
    if (route.request().method() === 'GET') return route.fulfill({json: {status: 'tombstone', version: '4'}});
    const edit = route.request().postDataJSON();
    mutations.push(edit);
    if (mutations.length === 1) {
      thread.labels = [{...label, value: 'approved-elsewhere', version: '2'}];
      return route.fulfill({status: 409, json: {code: 'job_label_conflict'}});
    }
    if (mutations.length === 2) {
      thread.labels = [];
      detailUnavailable = true;
      return route.abort('connectionreset');
    }
    thread.labels = [{key: edit.key, value: edit.value, color: edit.color, version: '5'}];
    return route.fulfill({json: {status: 'present', version: '5'}});
  });
  await page.setViewportSize({width: 1440, height: 900});
  await page.goto('/project/tenant/jobs/thread-0/story');
  const panel = page.getByRole('region', {name: 'Thread labels'});
  await expect(panel.getByText('stage=needs-review')).toBeVisible();
  await panel.getByRole('button', {name: 'Remove label stage'}).click();
  await expect(panel.getByText('stage=approved-elsewhere')).toBeVisible();
  await expect(panel.getByRole('status')).toContainText('The label changed');
  expect(mutations).toHaveLength(1);
  expect(detailReads).toBeGreaterThanOrEqual(1);
  await capture(page, 'thread-conflict');

  await panel.getByRole('button', {name: 'Remove label stage'}).click();
  await expect(panel.getByRole('status')).toContainText('Could not confirm');
  await expect(panel.getByText('Labels unavailable')).toBeVisible();
  await expect(panel.getByRole('button', {name: 'Remove label stage'})).toHaveCount(0);
  expect(mutations).toHaveLength(2);
  detailUnavailable = false;
  await panel.getByRole('button', {name: 'Refresh labels'}).click();
  await expect(panel.getByText('No labels')).toBeVisible();
  await panel.getByRole('button', {name: 'Add label'}).click();
  await panel.getByLabel('Key').fill('team');
  await panel.getByLabel('Value').fill('Cortex');
  await panel.getByLabel('Color').selectOption('blue');
  await capture(page, 'thread-editor');
  await panel.getByRole('button', {name: 'Save label'}).click();
  await expect(panel.getByText('team=Cortex')).toHaveClass(/ant-tag-blue/);
  expect(mutations).toEqual([
    {action: 'remove', key: 'stage', expected_version: '1'},
    {action: 'remove', key: 'stage', expected_version: '2'},
    {action: 'set', key: 'team', value: 'Cortex', color: 'blue', expected_version: '4'},
  ]);
  expect(requests.filter(path => path.endsWith('/labels'))).toHaveLength(4);
});
