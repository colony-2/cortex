import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { cellFixture, mockCells } from './helpers/cells';
import { authorizeV2, reviewV2BrowserFixture } from './helpers/reviewV2';

async function capture(page: Page, name: string) {
  const directory = process.env.CORTEX_SETTINGS_SCREENSHOTS;
  if (directory) {
    mkdirSync(directory, { recursive: true });
    await page.screenshot({ path: join(directory, `${name}.png`), animations: 'disabled' });
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual((page.viewportSize()?.width ?? 0) + 1);
}

for (const [device, width] of [['mobile', 390], ['desktop', 1440]] as const) test.describe(device, () => {
  test.beforeEach(async ({ page, baseURL }) => {
    await page.setViewportSize({ width, height: 920 });
    await authorizeV2(page, baseURL!);
    await reviewV2BrowserFixture(page);
    await mockCells(page, ['platform', 'docs']);
  });

  test(`cell configuration and Git default settings on ${device}`, async ({ page }) => {
    const cell = cellFixture('platform', 'v2');
    const tenantProfile = { version: 1, entries: [{ url: 'https://github.com/acme/', username: 'git', secret_ref: 'repo-reader' }] };
    let override: unknown = 'canary';
    let revision = 'local-1';
    let disabled = false;
    const base = '**/api/projects/v2/admin';
    await page.route(`${base}?*`, route => {
      const params = new URL(route.request().url()).searchParams;
      expect(params.get('cellId')).toBe(cell.id);
      return route.fulfill({ json: {
        revision, tenantRevision: 'tenant-1', hooks: [], secretReferences: [], secretWrites: false,
        configs: params.get('panel') === 'configs' ? [{ name: 'release.channel', tenant: 'stable', local: override, value: override ?? 'stable', source: override === undefined ? 'tenant' : 'cell' }] : [],
        git: params.get('panel') === 'git' ? [
          { name: 'git-profile-ro', selector: true, tenant: 'read', ...(disabled ? { local: null, value: null, source: 'cell' } : { value: 'read', source: 'tenant' }) },
          { name: 'read', tenant: tenantProfile, value: tenantProfile, source: 'tenant' },
        ] : [],
      } });
    });
    await page.route(`${base}/configs?*`, route => {
      expect(route.request().postDataJSON()).toEqual({ name: 'release.channel', operation: 'remove', revision });
      override = undefined;
      revision = 'local-2';
      return route.fulfill({ json: { revision } });
    });
    await page.route(`${base}/git?*`, route => {
      expect(route.request().postDataJSON()).toEqual({ name: 'git-profile-ro', selector: true, operation: 'set', value: null, revision });
      disabled = true;
      revision = 'local-3';
      return route.fulfill({ json: { revision } });
    });
    await page.goto(`/project/v2/cells/${cell.id}?tab=configs`);
    await expect(page.getByText('"canary"', { exact: true })).toHaveCount(2);
    await capture(page, `cell-config-${device}`);
    await page.getByRole('button', { name: 'Use tenant default' }).click();
    await page.getByRole('button', { name: 'Confirm' }).click();
    await expect(page.getByText('"stable"', { exact: true })).toHaveCount(2);
    await page.getByRole('tab', { name: 'Git profiles' }).click();
    await page.getByRole('button', { name: 'Change default' }).first().click();
    await page.getByRole('checkbox', { name: 'Disable default' }).check();
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByText('Disabled', { exact: true })).toHaveCount(2);
    await capture(page, `cell-git-default-${device}`);
  });

  test(`New Message settings isolate recipients and survive retry on ${device}`, async ({ page }) => {
    const cell = cellFixture('platform', 'v2');
    const submissions: unknown[] = [];
    await page.route('**/api/projects/v2/jobs?*', route => route.fulfill({ json: { jobs: [] } }));
    await page.route('**/api/projects/v2/job-inbox-counts*', route => route.fulfill({ json: { active: 0, waiting: 0, failed: 0, successful: 0 } }));
    await page.route('**/api/projects/v2/jobs', async route => {
      if (route.request().method() !== 'POST') return route.fallback();
      const body = route.request().postData()!;
      expect(body).toContain('draft-notes.txt');
      submissions.push(JSON.parse(body.match(/name="submission"\r\n\r\n([^\r]*)/)![1]));
      return route.fulfill(submissions.length === 1 ? { status: 403, json: { error: 'Submission was denied' } } : {
        status: 201, json: { tenant_id: 'v2', job_id: 'submitted', cell_id: cell.id, cell_name: cell.name, repo: cell.repo },
      });
    });
    await page.goto('/project/v2/jobs');
    if (device === 'mobile') {
      await page.getByRole('button', { name: 'Open navigation' }).click();
      const navigation = page.getByRole('dialog', { name: 'Navigation', exact: true, includeHidden: true });
      await navigation.getByRole('button', { name: 'New message', exact: true }).click();
      await expect(navigation).toBeHidden();
    } else {
      await page.getByRole('button', { name: 'New message', exact: true }).click();
    }
    const composer = page.getByRole('region', { name: 'New message', exact: true });
    const recipient = composer.getByRole('combobox', { name: 'Recipient cell' });
    const choose = async (name: string) => {
      await recipient.press('ArrowDown');
      await expect(recipient).toHaveAttribute('aria-expanded', 'true');
      await page.getByRole('option', { name, exact: true }).click();
      await expect(composer.getByLabel('Subject', { exact: true })).toBeFocused();
    };
    await choose('platform');
    await composer.getByLabel('Message', { exact: true }).fill('Verify this release.');
    await composer.getByLabel('Job attachments').setInputFiles({ name: 'draft-notes.txt', mimeType: 'text/plain', buffer: Buffer.from('release') });
    const gear = composer.getByRole('button', { name: 'Job settings', exact: true });
    await gear.focus();
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog', { name: 'Job settings' });
    await dialog.getByRole('button', { name: 'Add setting' }).click();
    await dialog.getByLabel('Setting name 1').fill('release.channel');
    await dialog.getByLabel('Setting value 1').fill('"canary"');
    await capture(page, `new-message-job-settings-${device}`);
    await dialog.getByRole('button', { name: 'Apply', exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect(gear).toHaveText('1');
    await choose('docs');
    await expect(gear).toHaveText('');
    await choose('platform');
    await expect(gear).toHaveText('1');
    await gear.click();
    await dialog.getByLabel('Setting value 1').fill('"cancelled"');
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(dialog).toBeHidden();
    await composer.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(composer.getByText('request failed', { exact: true })).toBeVisible();
    await composer.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(composer).not.toBeVisible();
    expect(submissions).toHaveLength(2);
    expect(submissions[0]).toMatchObject({ cell: 'platform', config: { 'release.channel': 'canary' } });
    expect(submissions[1]).toEqual(submissions[0]);
  });

  test(`Trace2 shows only the selected attempt's recorded evidence on ${device}`, async ({ page }) => {
    const attempts = [
      { id: 'verify-1', invocation_id: 'verify', title: 'Verify release (first attempt)', task_ordinal: 7, attempt: 1, job_attempt: 1, status: 'failed', configuration: { revision: 'base-a4d9', values: { 'release.channel': 'canary', 'cache.policy': null }, missing: ['cache.mode'] } },
      { id: 'verify-2', invocation_id: 'verify', title: 'Verify release (second attempt)', task_ordinal: 7, attempt: 2, job_attempt: 1, status: 'succeeded' },
    ];
    const unexpected: string[] = [];
    page.on('request', request => {
      if (/\/api\/.+(?:replay|\/admin|\/configuration)/.test(request.url())) unexpected.push(request.url());
    });
    await page.route('**/api/projects/v2/jobs/one/recorded-trace', route => route.fulfill({ json: { tasks: attempts, terminal: true } }));
    await page.goto('/project/v2/jobs/one/story?tab=trace2');
    await page.getByRole('tab', { name: 'Recorded configuration' }).click();
    const recorded = page.getByRole('region', { name: 'Recorded configuration' });
    await expect(recorded.getByText('This attempt failed. The recorded evidence may be partial.')).toBeVisible();
    await expect(recorded.getByText('"canary"', { exact: true })).toBeVisible();
    await expect(recorded.getByText('Not configured')).toBeVisible();
    await recorded.scrollIntoViewIfNeeded();
    await capture(page, `trace-recorded-configuration-${device}`);
    await page.getByRole('button', { name: /Verify release \(second attempt\)/ }).click();
    await page.getByRole('tab', { name: 'Recorded configuration' }).click();
    await expect(page.getByText('No configuration was recorded for this attempt')).toBeVisible();
    await expect(recorded).toHaveCount(0);
    expect(unexpected).toEqual([]);
  });
});
