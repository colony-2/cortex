import { expect, type Page, type Locator } from '@playwright/test';
import { openCompose, originalRequest } from './helpers/inbox';
import { createFixtureProject, fixtureProjectTest as test, registerCell } from './helpers/cells';

async function openSentJob(page: Page, composer: Locator, tenant: string, jobId: string) {
 const inbox = `/project/${tenant}/jobs`;
 const story = `/project/${tenant}/jobs/${jobId}`;
 await expect(composer).toBeHidden();
 await expect(page).toHaveURL(inbox);
 await page.getByRole('list', { name: 'Jobs', exact: true }).getByRole('link').and(page.locator(`a[href="${story}"]`)).click();
 await expect(page).toHaveURL(story);
}

test('ATT-018 ATT-020 ATT-035 composes a job with persisted file bytes', async ({ page, request, context, baseURL, fixtureProjectApiURL }) => {
 const tenant = await createFixtureProject(request, fixtureProjectApiURL, 'attachments');
 const cell = await registerCell(request, tenant);
 const goalRequests: string[] = [];
 page.on('request', request => {
   const url = new URL(request.url());
   if (url.pathname.startsWith('/api/') && (/\/goals(?:\/|$)/.test(url.pathname) || url.searchParams.has('goal'))) goalRequests.push(url.pathname);
 });
 await context.addCookies([{ name: 'colony2:user:email', value: 'browser@example.com', url: baseURL! }]);
 await page.goto(`/project/${tenant}/jobs`);
 const dialog = await openCompose(page);
 await dialog.getByLabel('Message', { exact: true }).fill('Use the attached requirements');
 await dialog.getByRole('combobox', { name: 'Recipient cell', exact: true }).click();
 await page.getByRole('option', { name: cell.name, exact: true }).click();
 const picker = dialog.getByRole('button', { name: 'Attach files' });
 const chooserEvent = page.waitForEvent('filechooser');
 await picker.press('Enter');
 const chooser = await chooserEvent;
 await chooser.setFiles({ name: 'requirements.bin', mimeType: 'application/octet-stream', buffer: Buffer.from([0, 255, 1, 2]) });
 const remove = dialog.getByRole('button', { name: 'Remove requirements.bin' });
 await remove.press('Enter');
 await expect(remove).toHaveCount(0);
 const uploads = [
  { name: 'requirements.bin', mimeType: 'application/octet-stream', buffer: Buffer.from([0, 255, 1, 2]) },
  { name: 'a"b.txt', mimeType: 'text/plain', buffer: Buffer.from('quoted') },
  { name: 'a%22b.txt', mimeType: 'text/plain', buffer: Buffer.from('literal percent') },
 ];
 await dialog.locator('input[type=file]').setInputFiles(uploads);
 await expect(remove).toBeVisible();
 const resultEvent = page.waitForResponse(response => response.url().endsWith(`/api/projects/${tenant}/jobs`) && response.request().method() === 'POST');
 await dialog.getByRole('button', { name: 'Send', exact: true }).click();
 const result = await resultEvent;
 expect(result.status(), await result.text()).toBe(201);
 const job = await result.json();
 expect(job).not.toHaveProperty('goal_id');
 await openSentJob(page, dialog, tenant, job.job_id);
 for (const upload of uploads) {
 const artifact = await request.get(`/api/projects/${tenant}/jobs/${job.job_id}/tasks/0/artifacts/${encodeURIComponent(upload.name)}`);
 expect(artifact.status(), await artifact.text()).toBe(200);
 expect(await artifact.body()).toEqual(upload.buffer);
 }
 expect(goalRequests).toEqual([]);
});

for (const width of [1440, 390]) test(`pasted PNG persists exact bytes and renders from owning input artifacts at ${width}px`, async ({ page, request, context, baseURL, fixtureProjectApiURL }, testInfo) => {
 const tenant = await createFixtureProject(request, fixtureProjectApiURL, 'pasted');
 const cell = await registerCell(request, tenant);
 await context.addCookies([{ name: 'colony2:user:email', value: 'browser@example.com', url: baseURL! }]);
 await page.setViewportSize({ width, height: 900 });
 await page.goto(`/project/${tenant}/jobs`);
 const dialog = await openCompose(page);
 const prompt = dialog.getByRole('textbox', { name: 'Message', exact: true });
 await dialog.getByRole('combobox', { name: 'Recipient cell', exact: true }).click();
 await page.getByRole('option', { name: cell.name, exact: true }).click();
 await prompt.fill('Build the release dashboard'); await prompt.press('End'); await prompt.press('Enter');
 const bytes = Buffer.from(await prompt.evaluate(element => {
   const canvas = document.createElement('canvas'); canvas.width = 240; canvas.height = 100;
   const ctx = canvas.getContext('2d')!; ctx.fillStyle = '#e6f4ff'; ctx.fillRect(0, 0, 240, 100);
   ctx.fillStyle = '#1677ff'; ctx.font = '18px sans-serif'; ctx.fillText('Release → Review', 25, 55);
   const bytes = Uint8Array.from(atob(canvas.toDataURL().split(',')[1]), c => c.charCodeAt(0));
   const transfer = new DataTransfer(); transfer.items.add(new File([bytes], 'flow.png', { type: 'image/png' }));
   element.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: transfer }));
   return Array.from(bytes);
 }));
 await dialog.getByRole('button', { name: 'Formatting options', exact: true }).click();
 await dialog.getByRole('button', { name: 'Preview', exact: true }).click();
 await expect(dialog.getByRole('region', { name: 'Message preview' }).getByRole('img', { name: 'flow.png' })).toBeVisible();
 const responseEvent = page.waitForResponse(response => response.url().endsWith(`/api/projects/${tenant}/jobs`) && response.request().method() === 'POST');
 await dialog.getByRole('button', { name: 'Send', exact: true }).click();
 const response = await responseEvent; expect(response.status(), await response.text()).toBe(201);
 const job = await response.json();
 const detail = await request.get(`/api/projects/${tenant}/jobs/${job.job_id}`);
 const storedPrompt = (await detail.json()).prompt;
 expect(storedPrompt).toMatch(/!\[flow\.png\]\(pasted-[a-f\d-]+\.png\)/);
 const filename = storedPrompt.match(/\(pasted-[a-f\d-]+\.png\)/)[0].slice(1, -1);
 const inventory = await request.get(`/api/projects/${tenant}/jobs/${job.job_id}/input-artifacts`);
 expect((await inventory.json()).artifacts.filter((a: { name: string }) => a.name === filename)).toHaveLength(1);
 const download = await request.get(`/api/projects/${tenant}/jobs/${job.job_id}/tasks/0/artifacts/${filename}`);
 expect(download.status()).toBe(200); expect(await download.body()).toEqual(bytes);
 expect(job).not.toHaveProperty('goal_id');
 await openSentJob(page, dialog, tenant, job.job_id);
 await originalRequest(page);
 await expect(page.getByRole('region', { name: 'Job prompt' }).locator('img[alt="flow.png"]')).toBeVisible();
 await page.screenshot({ path: testInfo.outputPath(`story-bound-image-${width}.png`), animations: 'disabled' });
});
