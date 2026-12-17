import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { registerCell } from '../tests/helpers/cells';

for (const [device, width] of [['mobile', 390], ['desktop', 1440]] as const) {
  test(`cell Config opens, saves and restores inheritance on ${device}`, async ({ page, request, context, baseURL }, testInfo) => {
    const name = `platform-${device}-${testInfo.retry}`;
    const cell = await registerCell(request, 'c2', name, `github.com/cortex-test/${name}`);
    await context.addCookies([{ name: 'colony2:user:email', value: 'editor@example.com', url: baseURL! }]);
    await page.setViewportSize({ width, height: 920 });
    const requests: { method: string; auth?: string; lease?: string }[] = [];
    page.on('request', browserRequest => {
      const url = new URL(browserRequest.url());
      if (url.pathname.startsWith('/api/projects/c2/admin') && url.searchParams.get('cellId') === cell.id) {
        const headers = browserRequest.headers();
        requests.push({ method: browserRequest.method(), auth: headers.authorization, lease: headers['x-jobdb-lease-token'] });
      }
    });
    await page.goto(`/project/c2/cells/${cell.id}`);
    await page.getByRole('tab', { name: 'Config', exact: true }).click();
    const entry = page.getByRole('tabpanel', { name: 'Config', exact: true });
    await expect(entry.getByText('release.channel', { exact: true })).toBeVisible();
    await expect(entry.getByText('"stable"', { exact: true })).toHaveCount(2);
    await entry.getByRole('button', { name: 'Set override' }).click();
    const editor = page.getByRole('dialog');
    await editor.getByLabel('Value (JSON)', { exact: true }).fill('"canary"');
    await editor.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(editor).toBeHidden();
    await page.reload();
    await expect(entry.getByText('"canary"', { exact: true })).toHaveCount(2);
    await expect(entry.getByText('"stable"', { exact: true })).toHaveCount(1);
    const directory = process.env.CORTEX_CELL_CONFIG_REVIEW_IMAGES;
    if (directory) {
      await mkdir(directory, { recursive: true });
      await entry.getByRole('button', { name: 'Use tenant default' }).scrollIntoViewIfNeeded();
      await page.screenshot({ path: join(directory, `cell-config-override-${device}.png`), animations: 'disabled' });
    }
    await entry.getByRole('button', { name: 'Use tenant default' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Confirm' }).click();
    await expect(entry.getByText('"canary"', { exact: true })).toHaveCount(0);
    await expect(entry.getByText('"stable"', { exact: true })).toHaveCount(2);
    await page.reload();
    await expect(entry.getByRole('button', { name: 'Set override' })).toBeVisible();
    const tenant = await request.get('/api/projects/c2/admin');
    expect(tenant.ok()).toBe(true);
    expect((await tenant.json()).configs).toEqual([{ name: 'release.channel', value: 'stable', source: 'tenant' }]);
    expect(requests.filter(({ method }) => method === 'POST')).toHaveLength(2);
    expect(requests.some(({ auth, lease }) => auth !== undefined || lease !== undefined)).toBe(false);
  });
}
