import { expect, test } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

const upstream = 'http://127.0.0.1:18086';
const story = (job: string, tenant = 'c2') => `/project/${tenant}/jobs/${job}/story`;
const selected = 'restarted-review';
const source = 'immediate-source';
const linkName = 'Restart source';
const exactUpstream = `/v1/tenants/c2/jobs/${source}`;

for (const width of [1440, 390]) {
  test(`native immediate restart source at ${width}px`, async ({ page, request, context, baseURL }) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 960 });
    await context.addCookies([{ name: 'colony2:user:email', value: 'reviewer@example.com', url: baseURL! }]);
    expect((await request.put(`${upstream}/fixture/restart-source/authorized`)).status()).toBe(204);
    const browserReads: string[] = [];
    page.on('request', req => browserReads.push(new URL(req.url()).pathname));
    const link = page.getByRole('link', { name: linkName, exact: true });
    const header = page.getByTestId('job-story-header');
    const screenshot = async (name: string) => {
      const dir = process.env.CORTEX_RESTART_SOURCE_SCREENSHOTS;
      if (!dir) return;
      mkdirSync(dir, { recursive: true });
      await page.screenshot({ path: join(dir, `restart-source-${width === 390 ? 'mobile' : 'desktop'}-${name}.png`), animations: 'disabled' });
    };

    await page.goto(story(selected));
    await expect(link).toHaveAttribute('href', story(source));
    await expect(header.getByRole('heading')).toHaveText('Original release review');
    await expect(header.getByLabel('Job status')).toHaveText('Succeeded');
    await screenshot('linked');
    await link.hover();
    await link.focus();
    await expect(link).toBeFocused();
    expect(browserReads.filter(path => path.includes(`/jobs/${source}`))).toEqual([]);
    const before = await (await request.get(`${upstream}/fixture/restart-source/reads`)).json();
    expect(Object.keys(before).filter(path => path === exactUpstream || path.startsWith(`${exactUpstream}/`))).toEqual([]);
    const detail = page.waitForResponse(response => new URL(response.url()).pathname === `/api/projects/c2/jobs/${source}/conversation`);
    await link.press('Enter');
    await expect(page).toHaveURL(story(source));
    expect(await (await detail).json()).toMatchObject({ activity: { value: { job_id: source, restart_source: { tenantId: 'c2', jobId: 'original' } } } });
    await expect(header.getByRole('heading')).toHaveText('Original release review');
    await expect(header.getByLabel('Job status')).toHaveText('Cancelled');
    await expect(link).toHaveAttribute('href', story('original'));
    const after = await (await request.get(`${upstream}/fixture/restart-source/reads`)).json();
    expect(after[exactUpstream]).toBeGreaterThan(0);
    expect(browserReads.filter(path => path.includes('/jobs/replacement'))).toEqual([]);
    await page.goBack();
    await expect(page).toHaveURL(story(selected));
    await expect(link).toHaveAttribute('href', story(source));

    for (const [mode, id, status] of [
      ['withheld', selected, 'Succeeded'],
      ['older-server', selected, 'Succeeded'],
      ['authorized', 'original', 'Failed (application)'],
    ]) {
      expect((await request.put(`${upstream}/fixture/restart-source/${mode}`)).status()).toBe(204);
      await page.goto(story(id));
      await expect(header.getByLabel('Job status')).toHaveText(status);
      await expect(link).toHaveCount(0);
      if (mode === 'withheld') await screenshot('unlinked');
    }
  });
}

test('a cross-tenant reference uses both exact coordinates (wire fixture)', async ({ page, request, context, baseURL }) => {
  await context.addCookies([{ name: 'colony2:user:email', value: 'reviewer@example.com', url: baseURL! }]);
  expect((await request.put(`${upstream}/fixture/restart-source/cross-tenant`)).status()).toBe(204);
  const details: string[] = [];
  page.on('request', req => details.push(new URL(req.url()).pathname));
  await page.goto(story(selected));
  const link = page.getByRole('link', { name: linkName, exact: true });
  await expect(link).toHaveAttribute('href', story(source, '1'));
  expect(details.filter(path => path.includes(`/jobs/${source}`))).toEqual([]);
  await link.click();
  await expect(page).toHaveURL(story(source, '1'));
  await expect(page.getByTestId('job-story-header').getByRole('heading')).toHaveText('Other tenant release review');
  expect(details).toContain(`/api/projects/1/jobs/${source}/conversation`);
  expect(details).not.toContain(`/api/projects/c2/jobs/${source}/conversation`);
});
