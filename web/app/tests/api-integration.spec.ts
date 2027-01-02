import { storyAction, originalRequest, inboxFolder, openCompose } from './helpers/inbox';
import { expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, copyFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { jobIdentity, createFixtureProject, fixtureProjectTest as test, registerCell } from './helpers/cells';
import { fixtureGitTransport } from './helpers/gitTransport';

for (const width of [1440, 390]) {
test(`confirms cancellation and active archive, immediately archives cancelled jobs at ${width}px`, async ({ page, request, context, baseURL, fixtureProjectApiURL }, info) => {
  // This scenario covers cancellation, bulk archiving, navigation and retained messages.
  test.setTimeout(90_000);
  page.on('pageerror', error => console.error('Browser error:', error));
  await page.setViewportSize({ width, height: 844 });
  const tenant = await createFixtureProject(request, fixtureProjectApiURL, 'actions');
  await registerCell(request, tenant);
  const base = `/api/projects/${tenant}/jobs`;
  for (const job_id of ['detail-job', 'bulk-one', 'bulk-two', 'untouched']) {
    const response = await request.post(base, { data: { cell: 'platform', repo: 'github.com/cortex-test/platform', job_id, recipe: 'smoke' } });
    expect(response.status(), await response.text()).toBe(201);
  }
  await context.addCookies([{ name: 'colony2:user:email', value: 'browser@example.com', url: baseURL! }]);
  const mutations: string[] = [];
  page.on('request', request => {
    if (['POST', 'DELETE'].includes(request.method())) mutations.push(new URL(request.url()).pathname);
  });
  await page.goto(`/project/${tenant}/jobs/detail-job`);
  await expect(page.getByRole('link', { name: 'Back to inbox' })).toHaveAttribute('href', `/project/${tenant}/jobs`);
  await (await storyAction(page, 'Cancel job')).click();
  let dialog = page.getByRole('dialog');
  await expect(dialog.getByText('detail-job', { exact: true })).toBeVisible();
  expect(mutations).toEqual([]);
  await dialog.getByRole('button', { name: 'Close composer' }).click();
  expect(mutations).toEqual([]);
  await (await storyAction(page, 'Cancel job')).click();
  const customReason = 'Operator 雪🧪\n<script>window.cancelTextExecuted = true</script>\n' +
    'I am cancelling because the deployment window moved. Preserve the investigation and logs for the next attempt.\n'.repeat(65);
  const editor = dialog.getByLabel('Cancellation message (optional)');
  await expect(editor).toHaveAttribute('contenteditable', 'true');
  await dialog.getByRole('button', { name: 'Formatting options' }).click();
  await dialog.getByRole('button', { name: 'Markdown source' }).click();
  // Quotes cross the encoded body budget with a smaller paste and fewer
  // auto-sized rows, keeping this byte-validation journey fast in development.
  const oversized = 'This explanation needs editing before it can be sent.\n' + '"'.repeat(32768);
  expect(Buffer.byteLength(JSON.stringify({reason:oversized}), 'utf8')).toBeGreaterThan(65536);
  await editor.fill(oversized);
  await expect(editor).toHaveValue(oversized);
  await expect(editor).toBeEditable();
  await expect(dialog.getByText(/exceeds 64 KiB, including JSON encoding/)).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Send', exact: true })).toBeDisabled();
  expect(mutations).toEqual([]);
  expect((await (await request.get(`${base}/detail-job`)).json()).status).toBe('READY');
  await page.screenshot({path:info.outputPath(`cancellation-oversized-${width}.png`)});
  await dialog.getByLabel('Cancellation message (optional)').fill(`  ${customReason}  `);
  await expect(dialog.getByText(/exceeds 64 KiB/)).toHaveCount(0);
  await expect(dialog.getByRole('button', {name: 'Send',exact:true})).toBeEnabled();
  await editor.evaluate((node:HTMLTextAreaElement)=>{node.setSelectionRange(0,0);node.scrollTop=0;});
  await page.screenshot({path:info.outputPath(`cancellation-long-${width}.png`),animations:'disabled'});
  await dialog.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(dialog).not.toBeVisible();
  expect((await (await request.get(`${base}/detail-job`)).json())).toMatchObject({status:'CANCELLED', completion_detail:customReason.trim()});
  await page.reload();
  expect((await (await request.get(`${base}/detail-job`)).json()).completion_detail).toBe(customReason.trim());
  expect(await page.evaluate(() => (window as unknown as Record<string, unknown>).cancelTextExecuted)).toBeUndefined();
  await page.getByRole('link', { name: 'Back to inbox', exact: true }).click();
  await page.getByRole('checkbox', { name: 'Select job bulk-one', exact: true }).check();
  await page.getByRole('checkbox', { name: 'Select job bulk-two', exact: true }).check();
  await page.getByRole('button', { name: 'Cancel selected' }).click();
  dialog = page.getByRole('dialog');
  expect(mutations).toEqual([`${base}/detail-job/cancel`]);
  await expect(dialog.getByLabel('Cancellation message (optional)')).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(dialog).not.toBeVisible();
  for (const id of ['bulk-one', 'bulk-two']) {
    expect((await (await request.get(`${base}/${id}`)).json())).toMatchObject({status:'CANCELLED',completion_detail:'Cancelled from Cortex'});
    await expect(page.getByRole('checkbox', { name: `Select job ${id}`, exact: true }).locator('xpath=ancestor::li')).toContainText('Cancelled');
    await page.getByRole('checkbox', { name: `Select job ${id}`, exact: true }).check();
  }
  // A Ready member still requires confirmation for the entire selection.
  await page.getByRole('checkbox', { name: 'Select job untouched', exact: true }).check();
  await page.getByRole('button', { name: 'Archive selected' }).click();
  await expect(dialog.getByText(/History and artifacts remain available/)).toBeVisible();
  await dialog.getByRole('button', { name: 'Close composer' }).click();
  expect((await (await request.get(`${base}?status=all`)).json()).jobs).toHaveLength(4);
  expect(mutations).toHaveLength(3); // Keeping jobs must not send any DELETE.
  await page.getByRole('checkbox', { name: 'Select job untouched', exact: true }).uncheck();
  // All remaining selections are now cancelled: no second confirmation click.
  await page.getByRole('button', { name: 'Archive selected' }).click();
  await expect(dialog).toHaveCount(0);
  // Wait for the refreshed inbox, rather than matching the compact link label
  // (which includes status and therefore never equals the bare job ID).
  await expect(page.getByRole('checkbox', { name: 'Select job bulk-one', exact: true })).toHaveCount(0);
  await expect(page.getByRole('checkbox', { name: 'Select job bulk-two', exact: true })).toHaveCount(0);
  const remaining = (await (await request.get(`${base}?status=all`)).json()).jobs;
  expect(remaining.map((job: { job_id: string }) => job.job_id).sort()).toEqual(['detail-job', 'untouched']);
  expect(remaining.find((job: { job_id: string }) => job.job_id === 'untouched').status).toBe('READY');
  expect(mutations).toHaveLength(5);
  expect(mutations.slice(3).sort()).toEqual([`${base}/bulk-one`, `${base}/bulk-two`]);
  await inboxFolder(page, 'Archive');
  await expect(page).toHaveURL(/inbox=archive/);
  for (const id of ['bulk-one','bulk-two']) await expect(page.getByRole('checkbox', { name: `Select job ${id}`, exact: true })).toBeVisible();
  await page.reload();
  await page.locator('.inbox-job-link[href*="/jobs/bulk-one"]').click();
  await expect(page).toHaveURL(/bulk-one(?:[?#]|$)/);
  await page.getByRole('link', { name: 'Back to inbox' }).click();
  await expect(page).toHaveURL(/inbox=archive/);
  await page.getByRole('checkbox', { name: 'Select job bulk-one', exact: true }).check();
  await inboxFolder(page, 'All');
  for (const id of ['bulk-one','bulk-two']) await expect(page.getByRole('checkbox', { name: `Select job ${id}`, exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Archive selected' })).toHaveCount(0);
  await page.goBack();
  await expect(page).toHaveURL(/inbox=archive/);
  await expect(page.getByRole('checkbox', { name: 'Select job bulk-one', exact: true })).not.toBeChecked();
  expect(mutations).toHaveLength(5);
  // A single queued archive captures its reason and retains it in All jobs.
  await inboxFolder(page, 'All');
  await page.getByRole('checkbox', { name:'Select job untouched', exact:true }).check();
  await page.getByRole('button', { name:'Archive selected' }).click();
  const archiveReason = 'Archive 雪🧪\n' + 'The replacement run will use a fresh environment. Keep this run’s history available for reference.\n'.repeat(65);
  await dialog.getByRole('button', { name: 'Formatting options' }).click();
  await dialog.getByRole('button', { name: 'Markdown source' }).click();
  await dialog.getByLabel('Cancellation message (optional)').fill(oversized);
  await expect(dialog.getByRole('button', {name: 'Send',exact:true})).toBeDisabled();
  await expect(dialog.getByLabel('Cancellation message (optional)')).toHaveValue(oversized);
  await dialog.getByLabel('Cancellation message (optional)').fill(`  ${archiveReason}  `);
  await expect(dialog.getByRole('button', {name: 'Send',exact:true})).toBeEnabled();
  await page.screenshot({path:info.outputPath(`archive-long-${width}.png`),animations:'disabled'});
  await dialog.getByRole('button', { name: 'Send', exact:true }).click();
  await expect(dialog).not.toBeVisible();
  await expect(page.getByRole('checkbox', { name:'Select job untouched', exact:true })).toHaveCount(0);
  await page.reload();
  const saved = await (await request.get(`${base}/untouched`)).json();
  expect(saved).toMatchObject({ status:'CANCELLED', completion_detail:archiveReason.trim() });
  await inboxFolder(page, 'Archive');
  await expect(page.getByRole('checkbox', { name:'Select job untouched', exact:true })).toBeVisible();
  await page.locator('.inbox-job-link[href*="/jobs/untouched"]').click();
  await expect(page.getByRole('tabpanel', { name: 'Thread', exact: true })).toBeVisible();
  const completion = page.getByRole('region', { name: 'Job completion' });
  await expect(completion.getByText('Cancelled', { exact: true })).toBeVisible();
  await expect(completion.getByText(archiveReason.trim(), { exact: true })).toBeVisible();
  await context.addCookies([{ name: 'colony2:user:email', value: 'viewer@example.com', url: baseURL! }]);
  await page.reload();
  await expect(completion).toContainText('browser@example.com');
  await expect(completion.getByText(archiveReason.trim(), { exact: true })).toBeVisible();
  expect((await (await request.get(`${base}/untouched`)).json()).completion_detail).toBe(saved.completion_detail);
});

test(`confirms cancellation messages for leased archive and terminal race at ${width}px`, async ({ page, request, context, baseURL, fixtureProjectApiURL }, testInfo) => {
  test.skip(testInfo.project.name !== 'production', 'Requires the production SQLite HTTP runtime');
  await page.setViewportSize({width,height:844});
  const tenant = await createFixtureProject(request, fixtureProjectApiURL, 'leased-actions');
  await registerCell(request,tenant);
  const base = `/api/projects/${tenant}/jobs`;
  const leases = new Map<string, {path:string; headers:Record<string,string>}>();
  const jobs = ['leased', 'blank', 'race', 'operator-race'];
  for (const id of jobs) {
    const submitted = await request.post(base,{data:{cell:'platform',repo:'github.com/cortex-test/platform',job_id:id,recipe:'smoke'}});
    expect(submitted.status(),await submitted.text()).toBe(201);
    if (id === 'operator-race') continue;
    const backend = `http://127.0.0.1:18082/v1/tenants/${tenant}/jobs/${id}`;
    const acquired = await request.post(`${backend}/lease`,{data:{workerId:'held-browser-fixture',routes:[{jobType:'recipe'}],leaseDuration:'5m'}});
    expect(acquired.ok(),await acquired.text()).toBeTruthy();
    const {lease} = await acquired.json(); expect(lease).toBeTruthy();
    leases.set(id,{path:`${backend}/leases/${lease.leaseId}`,headers:{'X-JobDB-Lease-Token':lease.leaseToken}});
  }
  await context.addCookies([{name:'colony2:user:email',value:'browser@example.com',url:baseURL!}]);
  const deletes: { path: string; reason: string }[] = [];
  page.on('request', outgoing => {
    if (outgoing.method() === 'DELETE') deletes.push({ path: new URL(outgoing.url()).pathname, reason: outgoing.postDataJSON().reason });
  });
  await page.goto(`/project/${tenant}/jobs`);
  for (const id of jobs) {
    await page.getByRole('checkbox',{name:`Select job ${id}`,exact:true}).check();
    await page.getByRole('button',{name:'Archive selected'}).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByLabel('Cancellation message (optional)')).toBeVisible();
    const reason = id === 'blank' ? '' : `Archive ${id} 雪🧪\noperator message`;
    await dialog.getByLabel('Cancellation message (optional)').fill(reason);
    if (id === 'race') {
      const lease = leases.get(id)!;
      const complete = await request.post(`${lease.path}/complete`,{headers:lease.headers,data:{status:'success',detail:'completed while confirming',chapter:{ordinal:1,taskType:'recipe',createdAt:new Date().toISOString(),body:{kind:'jobAttemptOutcome',outcome:{kind:'success',output:{ok:true}}},artifacts:[]}}});
      expect(complete.status(),await complete.text()).toBe(204);
    } else if (id === 'operator-race') {
      const response = await request.post(`${base}/${id}/cancel`, { data: { reason: 'The first operator note' }, headers: { Cookie: 'colony2:user:email=first@example.com' } });
      expect(response.status(), await response.text()).toBe(204);
    }
    await dialog.getByRole('button',{name: 'Send',exact:true}).click();
    await expect(dialog).not.toBeVisible();
    await expect(page.getByText('Archived 1 job', { exact: true })).toBeVisible();
    expect(deletes.filter(operation => operation.path === `${base}/${id}`)).toEqual([{ path: `${base}/${id}`, reason: reason || 'Cancelled from Cortex' }]);
    await expect(page.getByRole('checkbox',{name:`Select job ${id}`,exact:true})).toHaveCount(0);
    await page.reload();
    const saved = await (await request.get(`${base}/${id}`)).json();
    expect(saved.completion_detail).toBe(id === 'race' ? 'completed while confirming' : id === 'operator-race' ? 'The first operator note' : reason || 'Cancelled from Cortex');
    expect(saved.completion_status).toBe(id === 'race' ? 'success' : 'cancelled');
    if (id === 'operator-race') expect(saved.cancelled_by).toBe('first@example.com');
  }
  await inboxFolder(page, 'Archive');
  for (const id of jobs) await expect(page.getByRole('checkbox',{name:`Select job ${id}`,exact:true})).toBeVisible();
});

}

// Run against both the test API and the production binary with remote JobDB.
// No route interception or EventSource replacement: HTTP and SSE cross the API.
test('Compose submits a prompt-only job and retains inbox context through reload and history', async ({ page, context, baseURL, request, fixtureProjectApiURL }) => {
  const tenant = await createFixtureProject(request, fixtureProjectApiURL, 'compose');
  await context.addCookies([{ name: 'colony2:user:email', value: 'browser@example.com', url: baseURL! }]);
  const cell = await registerCell(request, tenant);
  await page.goto(`/project/${tenant}/jobs`);
  await inboxFolder(page, 'platform');
  await expect(page).toHaveURL(url => url.searchParams.get('cellId') === cell.id);
  const search = page.getByRole('searchbox', { name: 'Search threads' });
  await search.fill('word84');
  await expect(page).toHaveURL(url => url.searchParams.get('cellId') === cell.id && url.searchParams.get('q') === 'word84');
  const inboxURL = page.url();
  const composer = await openCompose(page, 'platform');
  await expect(composer.getByLabel('Recipe')).toHaveCount(0);
  await expect(composer.getByLabel('Job ID')).toHaveCount(0);
  const prompt = Array.from({ length: 85 }, (_, i) => `word${i}`).join(' ');
  const editor = composer.getByRole('textbox', { name: 'Message', exact: true });
  await editor.click();
  await page.keyboard.insertText(prompt);
  await expect(editor).toHaveText(prompt);
  const submitted = page.waitForResponse(r => r.url().endsWith(`/projects/${tenant}/jobs`) && r.request().method() === 'POST');
  await composer.getByRole('button', { name: 'Send', exact: true }).click();
  const response = await submitted;
  expect(response.status(), await response.text()).toBe(201);
  const job = await response.json();
  expect(job).toMatchObject({ prompt, recipe: 'build', tenant_id: tenant, status: 'READY', cell_id: cell.id, cell_name: 'platform' });
  expect(job).not.toHaveProperty('goal_id');
  expect(job.job_id).toBeTruthy();
  const payload = response.request().postDataJSON();
  expect(payload).toMatchObject({ cell: 'platform', inputs: { prompt, type: 'build' } });
  expect(payload).not.toHaveProperty('job_id');
  expect(payload).not.toHaveProperty('goal');
  await expect(composer).toHaveCount(0);
  await expect(page).toHaveURL(inboxURL);
  await expect(search).toHaveValue('word84');
  const storyURL = new URL(inboxURL);
  storyURL.pathname = `/project/${encodeURIComponent(tenant)}/jobs/${encodeURIComponent(job.job_id)}`;
  const row = page.locator(`.inbox-job-link[href="${storyURL.pathname}${storyURL.search}"]`);
  await row.click();
  await expect(page).toHaveURL(storyURL.href);
  await expect(await originalRequest(page)).toHaveText(prompt);
  await page.goBack(); await expect(page).toHaveURL(inboxURL);
  await expect(search).toHaveValue('word84');
  await page.goForward(); await expect(page).toHaveURL(storyURL.href);
  await expect(await originalRequest(page)).toHaveText(prompt);
  await page.reload(); await expect(page).toHaveURL(storyURL.href);
  await expect(await originalRequest(page)).toHaveText(prompt);
  await page.getByRole('link', { name: 'Back to inbox' }).click();
  await expect(page).toHaveURL(inboxURL);
  await expect(search).toHaveValue('word84');
  const listed = await request.get(`/api/projects/${tenant}/jobs?status=all`);
  expect(listed.ok(), await listed.text()).toBeTruthy();
  const { jobs } = await listed.json();
  expect(jobs).toHaveLength(1);
  expect(jobs[0]).toMatchObject({ job_id: job.job_id });
  expect(jobs[0]).not.toHaveProperty('goal_id');
});

test('keeps deep-linked tenant, navigation, and live input activity in sync', async ({ page, context, baseURL, request, fixtureProjectApiURL }) => {
  const tenant = await createFixtureProject(request, fixtureProjectApiURL, 'browser-deep-link');
  const otherProject = await createFixtureProject(request, fixtureProjectApiURL, 'browser-other');
  const projectName = async (id: string) => {
    const response = await request.get(`/api/projects/${id}`);
    expect(response.ok(), await response.text()).toBeTruthy();
    return (await response.json()).name as string;
  };
  const name = await projectName(tenant);
  const otherName = await projectName(otherProject);
  for (const name of ['platform','api']) await request.post(`/api/projects/${tenant}/cells`, { data: { name, repo: `github.com/cortex-test/${name}` } });
  await context.addCookies([{ name: 'colony2:user:email', value: 'browser@example.com', url: baseURL! }]);
  await page.addInitScript(() => localStorage.setItem('cortex:tenantId', 'wrong-tenant'));
  const streamResponse = page.waitForResponse(response => response.url().endsWith(`/projects/${tenant}/user-inputs/stream`));
  const pendingResponse = page.waitForResponse(response => response.url().endsWith(`/projects/${tenant}/user-inputs/pending`));
  await page.goto(`/project/${tenant}/cells`);
  expect((await streamResponse).status()).toBe(200);
  expect((await pendingResponse).status()).toBe(200);
  await expect(page.getByText(name, { exact: true })).toBeVisible();
  await expect(page).toHaveTitle(`cortex: ${name}`);
  const rows = page.locator('.ant-table-tbody > tr[data-row-key]');
  await expect(rows).toHaveCount(2);
  await page.getByPlaceholder('Exact name or alias').fill('platform');
  await page.getByPlaceholder('Exact name or alias').press('Enter');
  await expect(rows).toHaveCount(1);
  await page.goto(`/project/${tenant}/reviews`);
  await expect(page).toHaveURL(`/project/${tenant}/jobs?inbox=reviews`);
  await expect(page.getByText('No jobs in this inbox')).toBeVisible();

  await page.getByRole('link', { name: 'Switch project' }).click();
  const otherLink = page.getByRole('link', { name: `Open ${otherName}`, exact: true });
  const loadMore = page.getByRole('button', { name: 'Load more projects' });
  for (;;) {
    await expect(otherLink.or(loadMore).first()).toBeVisible();
    if (await otherLink.isVisible()) break;
    await loadMore.click();
  }
  await otherLink.click();
  await expect(page).toHaveURL(`/project/${otherProject}/jobs?inbox=reviews`);
  await expect(page).toHaveTitle(`cortex: ${otherName}`);
  const jobs = await request.get(`/api/projects/${otherProject}/jobs`);
  expect(jobs.ok()).toBeTruthy();
  expect((await jobs.json()).jobs).toEqual([]);
});

test('opens the fixed default project without a URL override', async ({ page, context, baseURL }) => {
  const tenant = 'c2';
  await context.addCookies([{ name: 'colony2:user:email', value: 'browser@example.com', url: baseURL! }]);
  // A previous Cortex instance may have left a different tenant in storage.
  await page.addInitScript(() => localStorage.setItem('cortex:tenantId', 'stale-tenant'));
  const pending = page.waitForResponse(r => new URL(r.url()).pathname === `/api/projects/${tenant}/user-inputs/pending`);
  const stream = page.waitForResponse(r => r.url().endsWith(`/api/projects/${tenant}/user-inputs/stream`));
  await page.goto('/');
  expect((await pending).status()).toBe(200);
  expect((await stream).status()).toBe(200);
  await expect(page).toHaveURL(`/project/${tenant}/jobs?inbox=reviews`);
  await expect(page.getByRole('heading', { name: 'Inbox', exact: true })).toBeVisible();
  await page.goto(`/project/${tenant}/reviews`);
  await expect(page.getByText('No jobs in this inbox')).toBeVisible();
});

test('Trace2 projects native recipe status from recorded history', async ({ page, request, context, baseURL, fixtureProjectApiURL }, testInfo) => {
  test.skip(testInfo.project.name !== 'production', 'Requires the production SQLite JobDB fixture');
  const tenant = await createFixtureProject(request, fixtureProjectApiURL, 'native-status');
  await registerCell(request, tenant);
  const jobId = 'chapter-10-status';
  const jobAPI = `/api/projects/${tenant}/jobs/${jobId}`;
  const submitted = await request.post(`/api/projects/${tenant}/jobs`, {
    data: { cell: 'platform', repo: 'github.com/cortex-test/platform', job_id: jobId, recipe: 'smoke' },
  });
  expect(submitted.status(), await submitted.text()).toBe(201);

  const { native_record: checkpoint, chapter_ordinal: chapter10 } = JSON.parse(
    readFileSync(new URL('./fixtures/trace2-status-projection.json', import.meta.url), 'utf8'),
  );
  const firstText = checkpoint.output.data.status;
  const changedText = 'verifying candidate';
  const checkpointOp = 'c2j-recipe-status';
  const backend = `${fixtureProjectApiURL}/v1/tenants/${tenant}/jobs/${jobId}`;
  let leasePath: string;
  let headers: Record<string, string>;
  let ordinal = 1;
  let seconds = 0;
  const time = () => new Date(Date.UTC(2026, 11, 16, 6, 0, seconds)).toISOString();
  async function claim() {
    const response = await request.post(`${backend}/lease`, {
      data: { workerId: 'native-status-browser-test', routes: [{ jobType: 'recipe' }], leaseDuration: '2m' },
    });
    expect(response.ok(), await response.text()).toBeTruthy();
    const { lease } = await response.json();
    expect(lease).toBeTruthy();
    leasePath = `${backend}/leases/${lease.leaseId}`;
    headers = { 'X-JobDB-Lease-Token': lease.leaseToken };
  }
  async function putExecution(record: object) {
    const response = await request.post(`${leasePath}/add_chapter`, {
      headers, data: { chapter: {
        ordinal: ordinal++, taskType: '__execution__', createdAt: time(), artifacts: [],
        body: { kind: 'execution', record: { version: 4, at: time(), ...record } },
      } },
    });
    expect(response.status(), await response.text()).toBe(204);
  }
  async function putTask(id: string, op: string, output: object, duration = 1) {
    await putExecution({ id: id.slice(0, id.lastIndexOf('/attempt:')), kind: 'task', descriptor: { call: { task_type: op } } });
    await putExecution({ id, kind: 'attempt', attempt: 1 });
    seconds += duration;
    const resultOrdinal = ordinal;
    await putExecution({ id, kind: 'result', output });
    return resultOrdinal;
  }
  const nativeId = (name: string) => `/task:"status:${name}"#1/attempt:1`;
  const putCheckpoint = (name: string, status: string | null) => putTask(nativeId(name), checkpointOp, { data: { ...checkpoint.output.data, status } });

  await claim();
  await putExecution({ kind: 'header', versions: { execution_pattern_version: 4, jobdb_version: 'test' } });
  let scopeId = '';
  const scopes = checkpoint.id.match(/\/scope:[^/]+\/attempt:1/g) ?? [];
  for (const scope of scopes.slice(0, -1)) {
    await putExecution({ kind: 'scope', id: scopeId + scope.slice(0, -'/attempt:1'.length), descriptor: {} });
    scopeId += scope;
  }
  expect(await putTask(checkpoint.id, checkpointOp, checkpoint.output)).toBe(chapter10);
  await putCheckpoint('repeat', ` ${firstText} `);
  await putTask('/task:review/attempt:1', 'review:codex', { data: { status: 'ready' } }, 12);
  await putTask('/task:short/attempt:1', 'short-payload-op', { data: { status: 'still inspectable' } });
  await putCheckpoint('repeat-after-payload', firstText);
  await putCheckpoint('change', changedText);
  await putCheckpoint('return', firstText);
  await putCheckpoint('clear', null);
  await putCheckpoint('return-after-clear', firstText);
  const failed = await request.post(`${leasePath!}/add_chapter`, {
    headers: headers!, data: { chapter: { ordinal: ordinal++, taskType: 'recipe', createdAt: time(), artifacts: [],
      body: { kind: 'jobAttemptOutcome', outcome: { kind: 'appError', error: { message: 'Retry the fixture' } } },
    } },
  });
  expect(failed.status(), await failed.text()).toBe(204);
  const rescheduled = await request.post(`${leasePath!}/reschedule`, { headers: headers!, data: { nextRoute: { jobType: 'recipe' } } });
  expect(rescheduled.status(), await rescheduled.text()).toBe(204);
  await claim();
  await putCheckpoint('new-attempt', firstText);
  const complete = await request.post(`${leasePath!}/complete`, {
    headers: headers!, data: { status: 'success', chapter: { ordinal, attempt: 2, taskType: 'recipe', createdAt: time(), artifacts: [],
      body: { kind: 'jobAttemptOutcome', outcome: { kind: 'success', output: {} } },
    } },
  });
  expect(complete.status(), await complete.text()).toBe(204);

  await context.addCookies([{ name: 'colony2:user:email', value: 'browser@example.com', url: baseURL! }]);
  const traceResponse = page.waitForResponse(response => new URL(response.url()).pathname === `${jobAPI}/recorded-trace`);
  await page.goto(`/project/${tenant}/jobs/${jobId}?tab=trace2`);
  const response = await traceResponse;
  expect(response.ok(), await response.text()).toBeTruthy();
  const { tasks } = await response.json();
  const chapter10Row = tasks.find((row: { id: string }) => row.id === checkpoint.id);
  expect(chapter10Row).toMatchObject({ task_ordinal: chapter10, status: 'succeeded' });
  expect(chapter10Row.output).toEqual({});
  expect(tasks.find((row: { id: string }) => row.id === nativeId('new-attempt'))).toMatchObject({ job_attempt: 2 });

  const filter = page.getByRole('switch');
  const table = page.getByRole('table', { name: 'Recorded tasks' });
  const buttons = table.getByRole('button');
  const spans = (index: number) => buttons.nth(index).locator(':scope > span');
  const assertSelected = async (index: number, jobAttempt: number, id: string) => {
    await buttons.nth(index).click();
    await expect.poll(() => new URL(page.url()).searchParams.get('recordedTask')).toBe(
      JSON.stringify([jobAttempt, id.slice(0, id.lastIndexOf('/attempt:')), 1]),
    );
  };
  async function expectDefault() {
    await expect(filter).not.toBeChecked();
    await expect(spans(0)).toHaveText([firstText, checkpointOp]);
    await expect(spans(0).first()).toHaveClass('recorded-task-output-status');
    await expect(buttons.first().locator('xpath=ancestor::tr').getByRole('cell').last()).toHaveText('1s');
    await expect(buttons).toHaveCount(6);
    await expect(spans(1)).toHaveText(['ready', 'review:codex']);
    await expect(spans(2)).toHaveText([changedText, checkpointOp]);
    for (const index of [3, 4, 5]) await expect(spans(index)).toHaveText([firstText, checkpointOp]);
  }
  await expectDefault();
  await assertSelected(0, 1, checkpoint.id);
  await assertSelected(2, 1, nativeId('change'));
  await assertSelected(3, 1, nativeId('return'));
  await assertSelected(4, 1, nativeId('return-after-clear'));
  await assertSelected(5, 2, nativeId('new-attempt'));
  await assertSelected(0, 1, checkpoint.id);
  const card = page.locator('.story-tree-panel').filter({ has: table });
  await card.screenshot({ path: testInfo.outputPath('trace2-checkpoint-status-desktop.png'), animations: 'disabled' });

  await filter.click();
  await expect(filter).toBeChecked();
  await expect(buttons).toHaveCount(10);
  await expect(spans(1)).toHaveText([firstText, checkpointOp]);
  await assertSelected(1, 1, nativeId('repeat'));
  await expect(spans(3)).toHaveText(['still inspectable', 'short-payload-op']);
  await expect(spans(4)).toHaveText([firstText, checkpointOp]);
  await assertSelected(4, 1, nativeId('repeat-after-payload'));
  await expect(spans(7)).toHaveText([checkpointOp]);
  await assertSelected(7, 1, nativeId('clear'));

  await page.setViewportSize({ width: 390, height: 844 });
  await filter.click();
  await expectDefault();
  await assertSelected(0, 1, checkpoint.id);
  await page.screenshot({ path: testInfo.outputPath('trace2-checkpoint-status-mobile.png'), animations: 'disabled' });
});

// The export API remains available after removal of its Story page action.
// Production additionally crosses HTTP JobDB and SQLite.
test('exports persisted job chapters through the retained API without changing the story route', async ({ page, request, context, baseURL, fixtureProjectApiURL }, testInfo) => {
  const tenant = await createFixtureProject(request, fixtureProjectApiURL, 'chapters');
  await registerCell(request, tenant);
  const jobId = 'chapter-export';
  const route = `/project/${tenant}/jobs/${jobId}`;
  const submitted = await request.post(`/api/projects/${tenant}/jobs`, {
    data: { cell: 'platform', repo: 'github.com/cortex-test/platform', job_id: jobId, recipe: 'smoke', inputs: { message: '雪' } },
  });
  expect(submitted.status(), await submitted.text()).toBe(201);
  let expectedCount = 1;
  const output = { result: '雪', binary: 'application JSON remains opaque' };
  const artifactContent = Buffer.from('artifact body excluded from chapter export');
  if (testInfo.project.name === 'production') {
    const backend = `http://127.0.0.1:18082/v1/tenants/${tenant}/jobs/${jobId}`;
    const leaseResponse = await request.post(`${backend}/lease`, {
      data: { workerId: 'chapter-download-browser-test', routes: [{ jobType: 'recipe' }], leaseDuration: '1m' },
    });
    expect(leaseResponse.ok(), await leaseResponse.text()).toBeTruthy();
    const { lease } = await leaseResponse.json();
    expect(lease).toBeTruthy();
    const leasePath = `${backend}/leases/${lease.leaseId}`;
    const headers = { 'X-JobDB-Lease-Token': lease.leaseToken };
    for (const [index, record] of [
      { version: 4, kind: 'header', versions: { execution_pattern_version: 4, jobdb_version: 'test' } },
      { version: 4, kind: 'restart', id: 'retained-attempt', source: { tenantId: tenant, jobId }, descriptor: [{ version: 4, kind: 'scope', id: 'past-scope', descriptor: { restart: true } }] },
    ].entries()) {
      const response = await request.post(`${leasePath}/add_chapter`, {
        headers,
        data: { chapter: { ordinal: index + 1, taskType: '__execution__', createdAt: new Date().toISOString(), body: { kind: 'execution', record }, artifacts: [] } },
      });
      expect(response.status(), await response.text()).toBe(204);
    }
    const complete = await request.post(`${leasePath}/complete`, {
      headers,
      data: {
        status: 'success',
        chapter: {
          ordinal: 3, taskType: 'recipe', createdAt: new Date().toISOString(), metadata: { fields: { attempt: { kind: 'int', intValue: 2 }, title: { kind: 'string', stringValue: '雪' } } },
          body: { kind: 'jobAttemptOutcome', outcome: { kind: 'success', output } }, artifacts: [],
        },
        artifactUploads: [{ name: 'result.txt', size: artifactContent.length, contentBase64: artifactContent.toString('base64') }],
      },
    });
    expect(complete.status(), await complete.text()).toBe(204);
    expectedCount = 4;
  }
  await context.addCookies([{ name: 'colony2:user:email', value: 'browser@example.com', url: baseURL! }]);
  await page.goto(route);
  await expect(page.getByRole('button', { name: 'Download chapters', exact: true })).toHaveCount(0);
  const download = await request.get(`/api/projects/${tenant}/jobs/${jobId}/chapters/download`);
  expect(download.status(), await download.text()).toBe(200);
  expect(download.headers()['content-disposition']).toContain(`job-${jobId}-chapters.json`);
  expect(download.headers()['content-type']).toContain('application/json');
  const text = await download.text();
  const exported = JSON.parse(text);
  expect(text).toContain('\n  "format_version": 1,');
  expect(exported).toMatchObject({ format_version: 1, project_id: tenant, job_id: jobId });
  expect(exported.chapters.map((chapter: { ordinal: number }) => chapter.ordinal)).toEqual(Array.from({ length: expectedCount }, (_, index) => index));
  expect(exported.chapters[0].body.kind).toBe('job_start');
  expect(exported.chapters[0].body.input.encoding).toBe('base64');
  const input = JSON.parse(Buffer.from(exported.chapters[0].body.input.data, 'base64').toString('utf8'));
  expect(JSON.stringify(input)).toContain('"message":"雪"');
  if (expectedCount === 4) {
    expect(exported.chapters[2].body.record.descriptor[0].id).toBe('past-scope');
    expect(exported.chapters[3].body.kind).toBe('job_attempt_outcome');
    expect(exported.chapters[3].body.outcome.kind).toBe('application_output');
    expect(exported.chapters[3].body.outcome.output.encoding).toBe('base64');
    expect(JSON.parse(Buffer.from(exported.chapters[3].body.outcome.output.data, 'base64').toString('utf8'))).toEqual(output);
    // JobDB retains supplied metadata inside its typed chapter metadata envelope.
    expect(exported.chapters[3].metadata.metadata).toMatchObject({ kind: 'map', value: { attempt: { kind: 'int', value: 2 }, title: { kind: 'string', value: '雪' } } });
    expect(exported.chapters[3].artifacts).toEqual([{ name: 'result.txt', size: artifactContent.length, digest: expect.any(String) }]);
    expect(text).not.toContain(artifactContent.toString());
  }
  await expect(page).toHaveURL(new RegExp(`${route}$`));
  await expect(page.getByRole('button', { name: 'Download chapters', exact: true })).toHaveCount(0);
});


test('wraps long job story context without overflowing its header', async ({ page, context, baseURL }) => {
  await context.addCookies([{ name: 'colony2:user:email', value: 'browser@example.com', url: baseURL! }]);
  const title = 'LongTitle'.repeat(65);
  const prompt = 'LongPrompt'.repeat(100) + '\nSecond prompt line';
  const detail = 'LongDiagnostic'.repeat(100) + '\nSecond diagnostic line';
  const job = {
    ...jobIdentity, tenant_id: 'layout', job_id: 'layout-job', status: 'COMPLETED', store: 'ARCHIVED',
    title, prompt, completion_status: 'failed_app', completion_detail: detail,
  };
  await page.route(url => url.pathname === '/api/projects/layout/jobs/layout-job', route => route.fulfill({ json: job }));
  await page.route(url => url.pathname === '/api/projects/layout/jobs/layout-job/conversation', route => route.fulfill({ json: {
    tenant_id: 'layout', job_id: 'layout-job', entries: [], snapshot_token: 'layout', completeness: 'complete',
    activity: { availability: 'available', value: job },
    final_documents: { availability: 'available', value: { job_id: 'layout-job', state: 'empty' } },
  } }));
  await page.goto('/project/layout/jobs/layout-job');
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    const heading = page.getByRole('heading', { level: 3, name: title });
    const promptRegion = page.getByRole('region', { name: 'Job prompt' });
    const completion = page.getByRole('region', { name: 'Job completion' });
    const failure = completion.getByRole('alert');
    await expect(heading).toBeVisible();
    await originalRequest(page);
    await expect(promptRegion.locator('.job-prompt-markdown')).toHaveText(prompt);
    await expect(completion.getByText('Job failed', { exact: true })).toBeVisible();
    await expect(failure).toContainText(detail);
    const header = page.getByTestId('job-story-header');
    for (const element of [header, promptRegion, failure]) {
      const box = await element.boundingBox();
      expect(box!.x + box!.width).toBeLessThanOrEqual(width);
      expect(await element.evaluate(node => node.scrollWidth - node.clientWidth), await element.getAttribute('class') || 'context').toBeLessThanOrEqual(1);
    }
    const headingBox = await header.boundingBox();
    const promptBox = await promptRegion.boundingBox();
    const failureBox = await failure.boundingBox();
    expect(promptBox!.y).toBeGreaterThanOrEqual(headingBox!.y + headingBox!.height);
    expect(failureBox!.y).toBeGreaterThanOrEqual(promptBox!.y + promptBox!.height);
    await expect(await storyAction(page, 'Refresh')).toBeVisible();
  }
});

// This crosses real Git recipe resolution, worker completion, HTTP JobDB,
// Cortex's detail projection, and the UI embedded in the production executable.
test('shows persisted prompt and failure on the production story through direct and list navigation', async ({ page, request, context, baseURL, fixtureProjectApiURL }, testInfo) => {
  test.skip(testInfo.project.name !== 'production', 'Requires the production JobDB and pinned worker harness');
  test.setTimeout(90_000);
  const tenant = await createFixtureProject(request, fixtureProjectApiURL, 'story');
  await registerCell(request, tenant);
  const jobID = `story-${randomUUID()}`;
  const repo = mkdtempSync(join(tmpdir(), 'cortex-story-'));
  const prompt = 'Story prompt **saved** 雪\nSecond prompt line';
  const renderedPrompt = 'Story prompt saved 雪\nSecond prompt line';
  const marker = 'Story context diagnostic <literal> 雪\nSecond diagnostic line';
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  let worker: ReturnType<typeof spawn> | undefined;
  let workerLog = '';
  try {
    mkdirSync(join(repo, '.c2/recipes'), { recursive: true });
    copyFileSync(resolve('tests/fixtures/recipes/browser-story-failure.yaml'), join(repo, '.c2/recipes/failure.yaml'));
    const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { stdio: 'pipe' });
    git('init', '-b', 'main');
    git('add', '.');
    git('-c', 'user.name=Cortex Browser Test', '-c', 'user.email=browser@example.com', '-c', 'commit.gpgsign=false', 'commit', '-m', 'Story failure fixture');
    const recipe = `git+${pathToFileURL(repo).href}//.c2/recipes/failure.yaml@main`;
    const base = `/api/projects/${tenant}/jobs`;
    const submitted = await request.post(base, { data: { cell: 'platform', repo: 'github.com/cortex-test/platform', job_id: jobID, recipe, inputs: { prompt } } });
    expect(submitted.status(), await submitted.text()).toBe(201);
    worker = spawn(resolve('../../build/c2j-test-worker'), [
      'run', 'one', '--job-id', jobID, '--input-mode', 'ops', '--jobdb', `http://127.0.0.1:18082/${tenant}`, '--health-port', '0',
    ], { cwd: repo, env: fixtureGitTransport(repo), stdio: ['ignore', 'pipe', 'pipe'] });
    worker.stdout!.on('data', data => { workerLog += data.toString(); });
    worker.stderr!.on('data', data => { workerLog += data.toString(); });
    worker.on('error', error => { workerLog += error.message; });
    await expect.poll(async () => {
      const response = await request.get(`${base}/${jobID}`);
      expect(response.status()).toBe(200);
      return (await response.json()).completion_status;
    }, { timeout: 45_000, message: 'Worker must persist a terminal failure' }).toBe('failed_app');
    const stored = await (await request.get(`${base}/${jobID}`)).json();
    expect(stored.prompt).toBe(prompt);
    expect(stored.completion_detail).toContain(marker);
    await context.addCookies([{ name: 'colony2:user:email', value: 'browser@example.com', url: baseURL! }]);
    const assertContext = async () => {
      const region = await originalRequest(page);
      await expect(region.locator('.job-prompt-markdown')).toHaveText(renderedPrompt);
      await expect(region.locator('.job-prompt-markdown strong')).toHaveText('saved');
      const completion = page.getByRole('region', { name: 'Job completion' });
      await expect(completion.getByText('Job failed', { exact: true })).toBeVisible();
      const failure = completion.getByRole('alert');
      await expect(failure).toContainText(stored.completion_detail);
      expect(await region.evaluate(node => node.textContent)).toBe(renderedPrompt);
      await expect(page.getByText('Job details unavailable', { exact: true })).toHaveCount(0);
    };
    await page.goto(`/project/${tenant}/jobs/${jobID}`);
    await assertContext();
    await page.goto(`/project/${tenant}/jobs`);
    await page.locator(`.inbox-job-link[href*="/jobs/${jobID}"]`).click();
    await assertContext();
    expect(errors).toEqual([]);
  } finally {
    if (worker?.pid && worker.exitCode === null && worker.signalCode === null) {
      const stopped = new Promise<void>(done => worker!.once('close', () => done()));
      worker.kill('SIGTERM');
      const timer = setTimeout(() => worker?.kill('SIGKILL'), 5000);
      await stopped;
      clearTimeout(timer);
    }
    await testInfo.attach('story-worker.log', { body: workerLog, contentType: 'text/plain' });
    rmSync(repo, { recursive: true, force: true });
  }
});

test('registers an ordinary cell named root and composes its job on a phone', async ({ page, request, context, baseURL, fixtureProjectApiURL }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const tenant = await createFixtureProject(request, fixtureProjectApiURL, 'phone');
  await context.addCookies([{ name: 'colony2:user:email', value: 'browser@example.com', url: baseURL! }]);
  await page.goto(`/project/${tenant}/cells`);
  await page.getByRole('button', {name:'Create cell',exact:true}).first().click();
  const dialog=page.getByRole('dialog',{name:'Create cell'});
  await dialog.getByLabel('Repository', {exact:true}).fill('github.com/colony-2/cortex');
  await dialog.getByLabel('Name', {exact:true}).fill('root');
  const mutations:string[]=[];
  page.on('request',req=>{if(req.method()==='POST')mutations.push(new URL(req.url()).pathname);});
  await dialog.getByRole('button',{name:'Create cell',exact:true}).click();
  await expect(dialog).toHaveCount(0);
  const cellsURL = page.url();
  const composer=await openCompose(page,'root');
  await composer.getByLabel('Message',{exact:true}).fill('Build a phone-friendly dashboard');
  const result=page.waitForResponse(r=>r.request().method()==='POST'&&r.url().endsWith(`/projects/${tenant}/jobs`));
  await composer.getByRole('button',{name:'Send',exact:true}).click();
  const response=await result;
  expect(response.status(),await response.text()).toBe(201);
  const payload = response.request().postDataJSON();
  expect(payload).toMatchObject({ cell: 'root', inputs: { prompt: 'Build a phone-friendly dashboard', type: 'build' } });
  expect(payload).not.toHaveProperty('job_id');
  expect(payload).not.toHaveProperty('goal');
  expect(mutations).toEqual([`/api/projects/${tenant}/cells`,`/api/projects/${tenant}/jobs`]);
  const job=await response.json();
  expect(job).toMatchObject({ job_id: expect.any(String), cell_name: 'root' });
  const stored=await (await request.get(`/api/projects/${tenant}/jobs/${job.job_id}`)).json();
  expect(stored.repo.replace(/\.git$/,'')).toContain('github.com/colony-2/cortex');
  expect(stored.tenant_id).toBe(tenant);
  await expect(composer).toHaveCount(0);
  await expect(page).toHaveURL(cellsURL);
  await inboxFolder(page, 'root');
  await page.locator(`.inbox-job-link[href*="/jobs/${job.job_id}"]`).click();
  await expect(page).toHaveURL(url => url.pathname === `/project/${tenant}/jobs/${job.job_id}`);
  await expect(await originalRequest(page)).toContainText('Build a phone-friendly dashboard');
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});

for (const width of [1440, 390]) {
  test(`creates a cell without jobs and links to jobs filtered by its stable ID at ${width}px`, async ({ page, request, context, baseURL, fixtureProjectApiURL }) => {
    const tenant = await createFixtureProject(request, fixtureProjectApiURL, 'cells');
    await page.setViewportSize({ width, height: 900 });
    await context.addCookies([{ name: 'colony2:user:email', value: 'browser@example.com', url: baseURL! }]);
    await page.goto(`/project/${tenant}/cells`);
    await page.getByRole('button', { name: 'Create cell', exact: true }).first().click();
    const dialog = page.getByRole('dialog', { name: 'Create cell' });
    await dialog.getByLabel('Name', { exact: true }).fill('payments');
    await dialog.getByLabel('Repository', { exact: true }).fill('https://github.com/acme/payments.git');
    await dialog.getByLabel('Description').fill('Payments work');
    await dialog.getByLabel('Metadata (optional JSON object)').fill('{"team":{"members":["one",null]}}');
    const creation = page.waitForResponse(response => new URL(response.url()).pathname === `/api/projects/${tenant}/cells` && response.request().method() === 'POST');
    await dialog.getByRole('button', { name: 'Create cell', exact: true }).click();
    const response = await creation;
    expect(response.status(), await response.text()).toBe(201);
    const cell = await response.json();
    await expect(page).toHaveURL(new RegExp(`/cells/${cell.id}$`));
    await expect(page.getByText('github.com/acme/payments', { exact: true })).toBeVisible();
    if (width < 768) await page.getByRole('button', {name:'Open navigation',exact:true}).click();
    await expect(page.getByRole('navigation', {name:'Inboxes'}).getByRole('link', {name:'payments',exact:true})).toBeVisible();
    if (width < 768) await page.keyboard.press('Escape');
    if (process.env.CORTEX_INBOX_REPAIR_CAPTURE) await page.screenshot({path:join(process.env.CORTEX_INBOX_REPAIR_CAPTURE, `cell-inbox-${width}.png`),fullPage:true,animations:'disabled'});
    const emptyJobs = await request.get(`/api/projects/${tenant}/jobs?status=all`);
    expect(emptyJobs.status(), await emptyJobs.text()).toBe(200);
    expect((await emptyJobs.json()).jobs).toEqual([]);
    const base = `/api/projects/${tenant}/jobs`;
    for (const [name, prompt] of [['payments', 'Payments goal'], ['other', 'Other goal']]) {
      if (name === 'other') await registerCell(request, tenant, name, `github.com/acme/${name}`);
      const submitted = await request.post(base, { data: { cell: name, repo: `github.com/acme/${name}`, recipe: 'smoke', inputs: { prompt } } });
      expect(submitted.status(), await submitted.text()).toBe(201);
    }
    await page.getByRole('link', { name: 'Jobs for this cell', exact: true }).click();
    expect(new URL(page.url()).searchParams.getAll('cellId')).toEqual([cell.id]);
    // Jobs were created through a separate API client after the shell snapshot.
    await page.getByRole('button', {name:'Refresh inbox',exact:true}).click();
    await expect(page.getByRole('link', { name: 'payments: Payments goal', exact: true })).toBeVisible();
    await expect(page.getByRole('link', { name: 'other: Other goal', exact: true })).toHaveCount(0);
    await page.reload();
    await expect(page.getByRole('link', { name: 'payments: Payments goal', exact: true })).toBeVisible();
    expect(new URL(page.url()).searchParams.get('inbox')).toBe('cell');
    const composer = await openCompose(page, 'payments');
    await expect(composer.locator('.ant-select-selection-item')).toHaveText('payments');
  });
}
