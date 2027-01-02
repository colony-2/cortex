import { test, expect, type Locator } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { openCompose, storyAction } from './helpers/inbox';

// CV-025 uses controlled retained publication output and native artifact bytes.
const job = '/api/projects/history-browser/jobs/reviews';

for (const { width, height } of [{ width: 1280, height: 1024 }, { width: 390, height: 844 }]) {
  test(`direct human request retains the full recorded subject at ${width}px`, async ({ page, request, context, baseURL }, testInfo) => {
    const sender = 'browser@example.com';
    const subject = 'Check import trace [43a805367f694150a997885b8c6a0a83]';
    const prompt = 'Look up the import trace identified in the subject.';
    const jobsAPI = '/api/projects/history-browser/jobs';
    await context.addCookies([{ name: 'colony2:user:email', value: sender, url: baseURL! }]);
    await page.setViewportSize({ width, height });
    await page.goto('/project/history-browser/jobs');
    const composer = await openCompose(page, 'history-fixture');
    await composer.getByLabel('Subject', { exact: true }).fill(subject);
    await composer.getByLabel('Message', { exact: true }).fill(prompt);
    const submitted = page.waitForResponse(response => response.url().endsWith(jobsAPI) && response.request().method() === 'POST');
    await composer.getByRole('button', { name: 'Send', exact: true }).click();
    const response = await submitted;
    expect(response.status(), await response.text()).toBe(201);
    const { job_id: jobId } = await response.json();
    const detail = await request.get(`${jobsAPI}/${jobId}`);
    expect(detail.status()).toBe(200);
    const record = await detail.json();
    expect(record).toMatchObject({ title: subject, metadata: { cortex_submitted_by: sender } });
    expect(record.parent?.job_id).toBeFalsy();

    for (const source of ['activity', 'detail']) {
      if (source === 'detail') {
        await page.route(`**${jobsAPI}/${jobId}/conversation?*`, async route => {
          const response = await route.fetch();
          const history = await response.json();
          delete history.current_input;
          delete history.activity;
          await route.fulfill({ response, json: history });
        });
      }
      const path = `${jobsAPI}/${jobId}${source === 'activity' ? '/conversation' : ''}`;
      const loaded = page.waitForResponse(response => new URL(response.url()).pathname === path);
      await page.goto(`/project/history-browser/jobs/${jobId}/story`);
      const metadata = await (await loaded).json();
      const observed = source === 'activity' ? metadata.activity.value : metadata;
      expect(observed).toMatchObject({ title: subject, metadata: { cortex_submitted_by: sender } });
      expect(observed.parent?.job_id).toBeFalsy();
      const original = page.locator('.inbox-original');
      const summary = original.locator(':scope > summary');
      const body = original.getByText(prompt, { exact: true });
      await expect(summary.locator('.thread-message-subject')).toHaveText(subject);
      for (const open of [false, true]) {
        if (await original.evaluate(element => (element as HTMLDetailsElement).open) !== open) await summary.click();
        await expect(original).toHaveJSProperty('open', open);
        await expect(summary.locator('.thread-message-subject')).toHaveText(subject);
        await expect(summary.locator('.thread-message-sender')).toHaveText(sender);
        await expect(page.getByRole('heading', { name: subject, exact: true })).toBeVisible();
        if (open) await expect(body).toBeVisible();
        else await expect(body).toBeHidden();
        if (source === 'activity') {
          await original.screenshot({ path: testInfo.outputPath(`direct-subject-${width}-${open ? 'expanded' : 'collapsed'}.png`), animations: 'disabled' });
        }
      }
    }
  });

  test(`native parent evidence controls subject cleanup at ${width}px`, async ({ page, context, baseURL }, testInfo) => {
    await context.addCookies([{ name: 'colony2:user:email', value: 'browser@example.com', url: baseURL! }]);
    await page.setViewportSize({ width, height });
    const recordedTitle = 'Check import trace [43a805367f694150a997885b8c6a0a83]';
    for (const confirmed of [false, true]) {
      const jobId = confirmed ? 'confirmed-parent' : 'conflicting-parent';
      const endpoint = `/api/projects/history-browser/jobs/${jobId}`;
      const subject = confirmed ? 'Check import trace' : recordedTitle;
      for (const source of ['activity', 'detail']) {
        const unified = source === 'activity';
        if (!unified) {
          await page.route(`**${endpoint}/conversation?*`, async route => {
            const response = await route.fetch();
            const history = await response.json();
            delete history.current_input;
            delete history.activity;
            await route.fulfill({ response, json: history });
          });
        }
        const loaded = page.waitForResponse(response => new URL(response.url()).pathname === `${endpoint}${unified ? '/conversation' : ''}`);
        await page.goto(`/project/history-browser/jobs/${jobId}/story`);
        const response = await loaded;
        expect(response.ok()).toBeTruthy();
        const payload = await response.json();
        const record = unified ? payload.activity.value : payload;
        expect(record).toMatchObject({ title: recordedTitle, parent: { job_id: confirmed ? 'actual-parent' : 'metadata-parent' } });
        const original = page.locator('.inbox-original');
        const summary = original.locator(':scope > summary');
        const body = original.getByText('Look up the trace named in this subject.', { exact: true });
        await expect(summary.locator('.thread-message-subject')).toHaveText(subject);
        for (const expanded of [false, true]) {
          if (await original.evaluate(element => (element as HTMLDetailsElement).open) !== expanded) await summary.click();
          await expect(original).toHaveJSProperty('open', expanded);
          await expect(summary.locator('.thread-message-subject')).toHaveText(subject);
          await expect(page.getByRole('heading', { name: subject, exact: true })).toBeVisible();
          await expect(summary.locator('.thread-message-sender')).toHaveText(confirmed ? 'From History-fixture' : 'Parent job');
          if (expanded) await expect(body).toBeVisible();
          else await expect(body).toBeHidden();
          if (!confirmed && unified && expanded) {
            await original.screenshot({ path: testInfo.outputPath(`conflicting-parent-${width}-expanded.png`), animations: 'disabled' });
          }
        }
        expect(record.native_parent_confirmed).toBe(confirmed ? true : undefined);
      }
    }
  });
}

test('CC-022 CT-014,015,028–031 real SQLite reviews survive restart, archive and hiding in the browser', async ({ page, context, request, baseURL }, info) => {
  await context.addCookies([{ name: 'colony2:user:email', value: 'retained@example.test', url: baseURL! }]);
  const list = async () => {
    const response = await request.get(`${job}/conversation`);
    expect(response.ok(), await response.text()).toBeTruthy();
    return response.json();
  };
  const control = async (action: string) => {
    const response = await request.post(`/api/__test/history/${action}`);
    expect(response.status(), await response.text()).toBe(204);
  };
  const accept = async (requestID: string, decision: string) => {
    const response = await request.post('/api/projects/history-browser/reviews/reviews/respond', {
      headers: { Cookie: 'colony2:user:email=retained%40example.test' },
      data: { request_id: requestID, submission_id: `accepted-${requestID}`, fields: { decision } },
    });
    expect(response.ok(), await response.text()).toBeTruthy();
    await control('advance');
  };
  const initial = await list();
  expect(initial.entries).toHaveLength(1);
  const firstID = initial.entries[0].entry_id;
  const reads: string[] = [];
  page.on('request', req => {
    const url = new URL(req.url());
    if ([job, job + '/conversation', job + '/conversation/entry', '/api/projects/history-browser/user-inputs/reviews'].includes(url.pathname)) {
      reads.push(url.pathname + (url.searchParams.has('thread') ? '?thread=' + url.searchParams.get('thread') : ''));
    }
  });
  await page.goto('/project/history-browser/jobs/reviews');
  await expect(page.locator(`[data-occurrence="${firstID}"]`).first()).toBeVisible();
  const current = page.locator(`.inbox-history-message[data-occurrence="${firstID}"]`);
  const subject = current.locator(':scope > summary .thread-message-subject');
  const body = current.locator(':scope > .thread-message-body');
  const reader = body.getByRole('article', { name: 'Rendered document', exact: true });
  await expect(current).toHaveAttribute('open', '');
  await expect(subject).toBeVisible();
  await expect(subject).toHaveText('first-review');
  await expect(reader).toBeVisible();
  await expect(reader).toHaveText('Original first review document, retained in SQLite.');
  await expect(page.getByRole('region', { name: 'Job completion' })).toHaveCount(0);
  expect(reads).toEqual([job + '/conversation?thread=true']);
  const idleResponse = page.waitForResponse(response => {
    const url = new URL(response.url());
    return url.pathname === job + '/conversation' && url.searchParams.has('since_snapshot');
  });
  const measure = async () => ({
    message: await current.boundingBox(),
    body: await body.boundingBox(),
    subject: await subject.boundingBox(),
    reader: await reader.boundingBox(),
    bodyPadding: await body.evaluate(element => getComputedStyle(element).paddingBlockStart),
  });
  await page.evaluate(async () => { await document.fonts.ready; });
  const before = await measure();
  const idle = await idleResponse;
  expect(idle.status()).toBe(204);
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  await expect(current).toHaveAttribute('open', '');
  await expect(subject).toBeVisible();
  await expect(subject).toHaveText('first-review');
  await expect(reader).toBeVisible();
  await expect(reader).toHaveText('Original first review document, retained in SQLite.');
  const after = await measure();
  await info.attach('idle-refresh-layout', { body: JSON.stringify({ before, after }, null, 2), contentType: 'application/json' });
  expect(after).toEqual(before);
  await accept('first-review', 'Approved first original');
  const second = await list();
  expect(second.entries).toHaveLength(2);
  expect(second.entries[0].accepted_response.present).toBe(true);
  expect(second.entries[1].request_id).toBe('second-review');

  // Closing the page also closes its SSE stream before the SQLite connection
  // and history-service instance are replaced over the same retained file.
  await page.close();
  await control('reopen');
  const reopened = await context.newPage();
  await reopened.goto(`/project/history-browser/jobs/reviews?occurrenceId=${encodeURIComponent(firstID)}`);
  const original = reopened.getByRole('region', { name: 'Recorded request', exact: true }).filter({has:reopened.getByRole('button',{name:'Back to thread'})});
  await expect(original.getByLabel('Recorded answers')).toContainText('Approved first original');
  await expect(original.getByLabel('Rendered document')).toContainText('Original first review document, retained in SQLite.');
  await expect(original.getByRole('button', { name: /Submit/ })).toHaveCount(0);
  await expect(reopened.locator(`.inbox-history-message[data-occurrence="${second.entries[1].entry_id}"]`).first()).toBeAttached();
  const downloadLink = original.getByRole('link', { name: 'Download',exact:true });
  await expect(downloadLink).toHaveAttribute('href', '/api/projects/history-browser/jobs/original-producer/stored-document?ordinal=0&name=original.md');
  await expect(reopened.getByRole('button',{name:'Cancel job',exact:true})).toHaveCount(0);
  const [download] = await Promise.all([reopened.waitForEvent('download'), downloadLink.click()]);
  expect(await readFile((await download.path())!, 'utf8')).toBe('Original first review document, retained in SQLite.\n');

  await original.screenshot({path:info.outputPath('native-retained-review.png')});

  const stale = await request.post('/api/projects/history-browser/reviews/reviews/respond', {
    headers: { Cookie: 'colony2:user:email=retained%40example.test' },
    data: { request_id: 'first-review', submission_id: 'stale', fields: { decision: 'Stale' } },
  });
  expect(stale.status()).toBe(409);
  await accept('second-review', 'Approved later review');
  // Metadata completion refresh remains independent of execution inspection:
  // the controlled fixture does not supply a compiled execution-tree recipe.
  await expect(reopened.getByRole('region', { name: 'Job completion' })).toContainText('Succeeded');
  await expect(reopened.getByRole('region', { name: 'Job completion' })).not.toContainText('Merge status');
  await expect(original.getByLabel('Recorded answers')).toContainText('Approved first original');
  expect(new URL(reopened.url()).searchParams.get('occurrenceId')).toBe(firstID);
  // CV-025: real SQLite records, Cortex adapters and authorized byte reads.
  const publication = reopened.locator('summary').filter({
    has: reopened.locator('.thread-message-sender').getByText('Publication', { exact: true }),
  });
  const earlier = reopened.locator('.inbox-history-middle:not([open])').filter({ has: publication });
  if (await earlier.count()) await earlier.locator(':scope > summary').click();
  if (!(await publication.evaluate(node => (node.parentElement as HTMLDetailsElement).open))) await publication.click();
  await expect(reopened.getByLabel('Verified publication')).toContainText('Commit message not recorded');
  await reopened.screenshot({path:info.outputPath('native-subjectless-publication.png'),animations:'disabled',fullPage:true});
  const finalList = reopened.getByLabel('Attachments',{exact:true});
  await expect(finalList.getByRole('link',{name:'report.md',exact:true})).toBeVisible();
  await finalList.getByRole('link',{name:'report.md',exact:true}).click();
  const viewer = reopened.getByRole('dialog',{name:'Attachment viewer'});
  await expect(viewer.getByRole('heading',{name:'Final retained report',exact:true})).toBeVisible();
  await viewer.screenshot({path:info.outputPath('native-final-document-viewer.png'),animations:'disabled'});
  await viewer.getByRole('link',{name:'Original notes',exact:true}).click();
  await expect(viewer.getByLabel('Rendered document')).toContainText('Original first review document, retained in SQLite.');
  await viewer.getByRole('button',{name:'Close',exact:true}).click();
  await expect(finalList.getByRole('link',{name:'report.md',exact:true})).toBeFocused();
  await control('hide');
  const visible = await request.get('/api/projects/history-browser/jobs?status=all');
  expect((await visible.json()).jobs.some((entry: { job_id: string }) => entry.job_id === 'reviews')).toBe(false);
  await reopened.reload();
  await expect(original.getByLabel('Recorded answers')).toContainText('Approved first original');
  const detail = await request.get(`${job}/conversation/entry?entry_id=${encodeURIComponent(firstID)}`);
  expect(detail.ok(), await detail.text()).toBeTruthy();
  const manifest = await detail.json();
  const documentURL = `${job}/conversation/artifact?entry_id=${encodeURIComponent(firstID)}&artifact_id=${encodeURIComponent(manifest.request_manifest[0].artifact_id)}`;
  const retained = await request.get(documentURL);
  expect(await retained.text()).toBe('Original first review document, retained in SQLite.\n');
  const denied = await request.get(documentURL.replace('/history-browser/', '/foreign/'));
  expect(denied.status()).toBe(404);
});

test('a cancelled parent keeps its child launch when manual refresh supersedes enrichment', async ({page, context, request, baseURL}) => {
  await context.addCookies([{name: 'colony2:user:email', value: 'release-coordinator@example.test', url: baseURL!}]);
  const key = 'release-cancelled';
  const control = async (action: string) => {
    const response = await request.post(`/api/__test/release/${action}?case=cancelled`);
    expect(response.status(), await response.text()).toBe(204);
  };
  await control('seed');
  const api = `/api/projects/history-browser/jobs/${key}`;
  const threadResponse = (address: string) => {
    const url = new URL(address);
    return url.pathname === `${api}/conversation` && url.searchParams.get('thread_format') === 'ndjson';
  };
  await page.goto(`/project/history-browser/jobs/${key}`);
  const thread = page.getByRole('region', {name:'Thread messages'});
  const bundle = thread.locator('.thread-message').filter({has:page.getByRole('link', {name:'Build release bundle', exact:true})});
  const revealEarlier = async () => {
    const group = thread.locator('.inbox-history-middle:not([open]) > summary');
    if (await group.count()) await group.click();
  };
  await expect(thread.locator('.thread-child-heading').first()).toBeVisible();
  await revealEarlier();
  await expect(bundle).toHaveCount(1);
  await expect(bundle).toContainText('Awaiting Child Job: Build release bundle');
  await expect(bundle).toContainText('Awaiting result');
  const href = `/project/history-browser/jobs/${key}-bundle`;
  await expect(bundle.getByRole('link')).toHaveAttribute('href', href);
  await control('hold');
  try {
    const automatic = page.waitForResponse(response => threadResponse(response.url()) && response.status() === 200);
    const cancelled = await request.post(`${api}/cancel`, {data:{reason:'Deployment window moved.'}});
    expect(cancelled.status(), await cancelled.text()).toBe(204);
    const cursor = new URL((await automatic).url()).searchParams.get('since_snapshot');
    expect(cursor).toBeTruthy();
    await expect(thread.getByText('Deployment window moved.', {exact:true})).toBeVisible();
    await expect(thread.locator('.thread-child-heading')).toHaveCount(0);
    await expect(thread.getByRole('link', {name:'Build release bundle', exact:true})).toHaveCount(0);
    await expect(thread).not.toContainText('Smoke tests passed');

    const manual = page.waitForResponse(response => threadResponse(response.url()) && response.status() === 200);
    await (await storyAction(page, 'Refresh')).click();
    expect(new URL((await manual).url()).searchParams.get('since_snapshot')).toBe(cursor);
    await control('flush');
    await expect(thread.locator('.thread-child-heading').first()).toBeVisible();
    await revealEarlier();
    await expect(bundle).toHaveCount(1);
    expect(await bundle.getByRole('link').getAttribute('href')).toBe(href);
    await expect(bundle).toContainText('Started Child Job: Build release bundle');
    await expect(bundle).toContainText('Wait outcome not recorded');
    await expect(bundle).not.toContainText('Wait completed');
  } finally {
    await control('flush');
  }
});

test('conditional Refresh hides child details until the SQLite access check completes', async ({page, context, request, baseURL}) => {
  await context.addCookies([{name: 'colony2:user:email', value: 'release-coordinator@example.test', url: baseURL!}]);
  const key = 'release-reauthorize';
  const control = async (action: string, publicOnly = false) => {
    const query = new URLSearchParams({case:'reauthorize', ...(publicOnly ? {child_access:'public-only'} : {})});
    const response = await request.post(`/api/__test/release/${action}?${query}`);
    expect(response.status(), await response.text()).toBe(204);
  };
  const batchCount = async () => (await request.get('/api/__test/release/count?case=reauthorize')).json();
  const conversationPath = `/api/projects/history-browser/jobs/${key}/conversation`;
  const isThread = (address: string) => {
    const url = new URL(address);
    return url.pathname === conversationPath && url.searchParams.get('thread_format') === 'ndjson';
  };
  const thread = page.getByRole('region', {name:'Thread messages'});
  const parent = thread.locator('.inbox-original > summary').getByText('Coordinate production release', {exact:true});
  const title = 'Run deployment smoke tests';
  const smokeLinks = thread.locator(`a[href="/project/history-browser/jobs/${key}-smoke"]`);
  const recorded = thread.locator('.thread-message').filter({hasText:`Reviewed Child Job Result: ${title}`});
  const otherChild = thread.getByRole('link', {name:'Publish release notes', exact:true});
  const showRecorded = async () => {
    const collapsed = thread.locator('.inbox-history-middle:not([open]) > summary');
    if (await collapsed.count()) await collapsed.click();
    await expect(smokeLinks).toHaveCount(2);
    await expect(recorded).toContainText('Status: passed');
    await expect(recorded.locator('.thread-completion-text')).toBeVisible();
    expect(await recorded.locator('.thread-completion-text').textContent()).toBe('  Smoke tests passed.\nAll deployment regions responded.  \n');
  };
  const expectWithheld = async () => {
    await expect(parent).toBeVisible();
    await expect(thread).not.toContainText(title, {timeout: 3000});
    await expect(smokeLinks).toHaveCount(0);
    await expect(thread).not.toContainText('Status: passed');
    await expect(thread).not.toContainText('Smoke tests passed');
  };

  await control('seed');
  const start = new Date('2026-12-21T00:00:00Z');
  await page.clock.install({time:start});
  await page.clock.pauseAt(new Date(start.getTime() + 1000));
  await page.goto(`/project/history-browser/jobs/${key}`);
  await expect(otherChild).toBeVisible();
  await showRecorded();
  expect(await batchCount()).toBe(1);

  const beginRefresh = async (publicOnly: boolean, expectedBatchCount: number) => {
    await control('hold', publicOnly);
    const pending = page.waitForRequest(observed => isThread(observed.url()));
    await (await storyAction(page, 'Refresh')).click();
    const cursor = new URL((await pending).url()).searchParams.get('since_snapshot');
    expect(cursor).toBeTruthy();
    await expect.poll(batchCount).toBe(expectedBatchCount);
    await expectWithheld();
    await expect(otherChild).toHaveCount(0);
    if (!publicOnly) {
      await checkOriginalStates(thread);
      await expectWithheld();
      expect(await batchCount()).toBe(expectedBatchCount);
    }
    const response = page.waitForResponse(observed => isThread(observed.url()));
    await control('flush');
    return {response:await response, cursor};
  };
  try {
    const unchanged = await beginRefresh(false, 2);
    expect(unchanged.response.status()).toBe(204);
    await expect(otherChild).toBeVisible();
    await showRecorded();

    type CapturedRefresh = Window & { conditionalRefreshBody?: Promise<string> };
    await page.evaluate(path => {
      const originalFetch = window.fetch;
      window.fetch = async (...args) => {
        const response = await originalFetch(...args);
        const url = new URL(response.url);
        if (url.pathname === path && url.searchParams.has('since_snapshot') && response.status === 200) {
          (window as CapturedRefresh).conditionalRefreshBody = response.clone().text();
        }
        return response;
      };
    }, conversationPath);
    const revoked = await beginRefresh(true, 3);
    expect(revoked.cursor).toBe(unchanged.cursor);
    expect(revoked.response.status()).toBe(200);
    await expect(otherChild).toBeVisible();
    const body = await page.evaluate(() => (window as CapturedRefresh).conditionalRefreshBody);
    expect(body).toBeDefined();
    const frames = body!.trim().split('\n').map(line => JSON.parse(line));
    expect(frames.map(frame => frame.phase)).toEqual(['complete']);
    await expectWithheld();
  } finally {
    await control('flush');
  }
});

for (const [device, width] of [['desktop', 1280], ['mobile', 390]] as const) {
  test(`production release thread renders before the SQLite child batch at ${width}px`, async ({page, context, request, baseURL}, info) => {
    test.setTimeout(75_000);
    await page.setViewportSize({width, height: device === 'desktop' ? 1050 : 900});
    await context.addCookies([{name: 'colony2:user:email', value: 'release-coordinator@example.test', url: baseURL!}]);
    const control = async (action: string) => {
      const response = await request.post(`/api/__test/release/${action}?case=${device}`);
      expect(response.status(), await response.text()).toBe(204);
    };
    const batchCount = async () => (await request.get(`/api/__test/release/count?case=${device}`)).json();
    const path = `/project/history-browser/jobs/release-${device}`;
    const loads: string[] = [];
    const childReads: string[] = [];
    const isThread = (address: string) => {
      const url = new URL(address);
      return url.pathname.endsWith(`/release-${device}/conversation`) && url.searchParams.get('thread') === 'true';
    };
    page.on('request', observed => {
      if (isThread(observed.url())) loads.push(observed.url());
      const url = new URL(observed.url());
      if (url.pathname.includes(`/jobs/release-${device}-`) || /\/(children|tree-children)$/.test(url.pathname)) childReads.push(observed.url());
    });
    const thread = page.getByRole('region', {name:'Thread messages'});
    const original = thread.locator('.inbox-original > summary').getByText('Coordinate production release', {exact:true});
    const childHeadings = thread.locator('.thread-child-heading');
    const bundle = thread.locator('.thread-message').filter({has:page.getByRole('link', {name:'Build release bundle', exact:true})});
    const revealEarlier = async () => {
      const group = thread.locator('.inbox-history-middle:not([open]) > summary');
      if (await group.count()) await group.click();
    };
    await control('seed');
    await control('hold');
    try {
      await page.goto(path);
      await expect.poll(batchCount).toBe(1);
      await expect(original).toBeVisible();
      await expect(thread.getByText('Release coordinator', {exact:true})).toBeVisible();
      await expect(childHeadings).toHaveCount(0);
      await expect(thread).not.toContainText(`release-${device}-`);
      await expect(thread).not.toContainText('Smoke tests passed');
      expect(loads).toHaveLength(1);
      expect(new URL(loads[0]).searchParams.get('thread_format')).toBe('ndjson');
      await checkOriginalStates(thread);
      await expect(childHeadings).toHaveCount(0);
      expect(loads).toHaveLength(1);
      expect(await batchCount()).toBe(1);
      if (device === 'desktop') await page.screenshot({path:info.outputPath('desktop-thread-before-child-details.png'), fullPage:true, animations:'disabled'});
      await control('flush');
      await expect(childHeadings.first()).toBeVisible();
      await revealEarlier();
      await expect(childHeadings.getByText('Started Child Job:', {exact:false}).first()).toBeVisible();
      await expect(bundle).toContainText('Awaiting Child Job: Build release bundle');
      await expect(bundle).toContainText('Awaiting result');
      await expect(bundle.getByRole('link')).toHaveAttribute('href', `${path}-bundle`);
      const signatures = thread.locator('.thread-message').filter({has:page.getByRole('link', {name:'Check release signatures', exact:true})});
      await expect(signatures).toHaveCount(1);
      await expect(signatures).toContainText('Started Child Job: Check release signatures');
      await expect(signatures.getByText('Wait completed', {exact:true})).toBeVisible();
      const reviewed = thread.locator('.thread-message').filter({hasText:'Reviewed Child Job Result: Run deployment smoke tests'});
      await expect(reviewed).toContainText('Status: passed');
      expect(await reviewed.locator('.thread-completion-text').textContent()).toBe('  Smoke tests passed.\nAll deployment regions responded.  \n');
      await expect(thread.locator('.thread-message').filter({hasText:'Reviewed Child Job Result: Check rollback readiness'})).toContainText('Child completion');
      await page.screenshot({path:info.outputPath(`${device}-production-release-child-states.png`), fullPage:true, animations:'disabled'});
      expect(childReads).toEqual([]);

      const unchanged = page.waitForResponse(response => isThread(response.url()));
      const unchangedResponse = await unchanged;
      expect(unchangedResponse.status()).toBe(204);
      expect(new URL(unchangedResponse.url()).searchParams.get('since_snapshot')).toBeTruthy();
      expect(await batchCount()).toBe(2);

      await control('hold');
      await control('satisfy');
      await expect(thread.getByText('Approve the deployment window', {exact:true}).first()).toBeVisible();
      await expect.poll(batchCount).toBe(3);
      await expect(childHeadings).toHaveCount(0);
      expect(loads).toHaveLength(3);
      await control('flush');
      await expect(childHeadings.first()).toBeVisible();
      await revealEarlier();
      await expect(bundle).toHaveCount(1);
      await expect(bundle).toContainText('Started Child Job: Build release bundle');
      await expect(bundle.getByText('Wait completed', {exact:true})).toBeVisible();
      if (device === 'mobile') await page.screenshot({path:info.outputPath('mobile-release-bundle-wait-completed.png'), fullPage:true, animations:'disabled'});

      await control('fail');
      await expect(thread.getByText('Child activity coverage is incomplete.', {exact:false})).toBeVisible();
      await expect(original).toBeVisible();
      await expect(childHeadings).toHaveCount(0);
      expect(await batchCount()).toBe(4);
      await control('restore');
      await expect(childHeadings.first()).toBeVisible();
      expect(await batchCount()).toBe(5);

      await control('deny');
      await expect(thread.getByText('History unavailable', {exact:true})).toBeVisible();
      await expect(original).toHaveCount(0);
      await expect(childHeadings).toHaveCount(0);
      await expect(thread.getByText('Approve the deployment window', {exact:true})).toHaveCount(0);
      expect(await batchCount()).toBe(5);
      const reopened = page.waitForResponse(response => isThread(response.url()));
      await page.reload();
      const denied = await reopened;
      expect(denied.status()).toBe(403);
      expect(new URL(denied.url()).searchParams.has('since_snapshot')).toBe(false);
      await expect(original).toHaveCount(0);
      expect(await batchCount()).toBe(5);
      await control('allow');
      await expect(original).toBeVisible();
      await expect(childHeadings.first()).toBeVisible();
      expect(await batchCount()).toBe(6);
      expect(childReads).toEqual([]);
    } finally {
      await control('allow');
      await control('flush');
      await control('restore');
    }
  });
}

async function checkOriginalStates(thread: Locator) {
  const request = thread.locator('.inbox-original');
  const summary = request.locator('summary');
  const subject = summary.getByText('Coordinate production release', {exact:true});
  const prompt = request.locator('.thread-message-body').getByText('Prepare the production rollout with the release team.', {exact:true});
  const startedOpen = (await request.getAttribute('open')) !== null;
  await expect(subject).toBeVisible();
  if (startedOpen) await summary.click();
  await expect(subject).toBeVisible();
  await expect(prompt).toBeHidden();
  await summary.click();
  await expect(subject).toBeVisible();
  await expect(prompt).toBeVisible();
  if (!startedOpen) {
    await summary.click();
    await expect(subject).toBeVisible();
    await expect(prompt).toBeHidden();
  }
}
