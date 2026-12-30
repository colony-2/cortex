import { expect } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { createFixtureProject, fixtureProjectTest as test, registerCell } from './helpers/cells';

for (const width of [390, 1440]) {
 test(`admin manages tenant settings and cell hook inheritance at ${width}px`, async ({ page, request, context, baseURL, fixtureProjectApiURL }, testInfo) => {
  const tenant = await createFixtureProject(request, fixtureProjectApiURL, 'admin');
  const cell = await registerCell(request, tenant);
  await page.route(/\/api\/projects\/[^/]+\/admin(?:\/hooks(?:\?|$)|\?.*panel=hooks)/, route => route.continue({
   headers: { ...route.request().headers(), Authorization: 'Bearer cortex-hook-fixture' },
  }));
  const capture = async (name: string) => {
   const directory = process.env.CORTEX_ADMIN_REVIEW_IMAGES;
   if (!directory) return;
   const dialog = page.getByRole('dialog');
   const modal = await dialog.isVisible();
   if (modal) {
    await expect(dialog).not.toHaveClass(/-(zoom|fade)-(appear|enter)/);
   }
   await mkdir(directory, { recursive: true });
   await page.screenshot({ path: join(directory, `hook-permissions-${width === 390 ? 'mobile' : 'desktop'}-${name}.png`), fullPage: !modal, animations: 'disabled' });
  };
  await context.addCookies([{ name: 'colony2:user:email', value: 'browser@example.com', url: baseURL! }]);
  await page.setViewportSize({ width, height: 844 });
  // LAN deployments may use plain HTTP, where randomUUID is unavailable.
  await page.addInitScript(() => Object.defineProperty(window.crypto, 'randomUUID', { value: undefined, configurable: true }));
  await page.goto(`/project/${tenant}/cells`);
  await page.getByRole('link', { name: 'Settings', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Admin', exact: true })).toBeVisible();
  await page.getByRole('tab', { name: 'Configs', exact: true }).click();
  await page.getByRole('button', { name: 'Add config', exact: true }).click();
  await page.getByLabel('Name', { exact: true }).fill('model');
  await page.getByLabel('Value (JSON)', { exact: true }).fill('"initial"');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('dialog')).not.toBeVisible();
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  await page.getByLabel('Value (JSON)', { exact: true }).fill('"updated"');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('dialog')).not.toBeVisible();
  await expect(page.getByText('"updated"', { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('tab', { name: 'Configs', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByText('"updated"', { exact: true })).toBeVisible();
  await page.getByRole('tab', { name: 'Hook permissions' }).click();
  await page.getByRole('button', { name: 'Add hook policy' }).click();
  await page.getByLabel('Hook path', { exact: true }).fill('.c2/hooks/build.yaml');
  await expect(page.getByLabel('Value (JSON)')).toHaveCount(0);
  await page.getByRole('button', { name: 'Add secret access' }).click();
  await page.getByLabel('Secret 1 name', { exact: true }).fill('token');
  await page.getByLabel('Secret 1 — commit SHA', { exact: true }).fill('a'.repeat(40));
  const tenantNotice = /can affect live grants for a valid hook when a worker later reads the updated policy and no applicable legacy repository override supplies the entry/;
  const cellNotice = /does not change live worker grants while the worker switch is deferred/;
  await expect(page.getByRole('dialog').getByText(tenantNotice)).toBeVisible();
  await capture('tenant-set-notice');
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('dialog')).not.toBeVisible();
  await expect(page.getByText('.c2/hooks/build.yaml', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Remove', exact: true }).click();
  const removal = page.getByRole('dialog', { name: 'Remove setting' });
  await expect(removal.getByText(tenantNotice)).toBeVisible();
  await expect(removal.getByText(/Delete the entire tenant entry/)).toBeVisible();
  await expect(removal.getByRole('button', { name: 'Remove setting' })).toBeEnabled();
  await capture('tenant-remove-confirmation');
  await removal.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByRole('region', { name: 'Tenant default' })).toContainText('token');
  await page.getByRole('button', { name: 'Clear permissions' }).click();
  const clearDefault = page.getByRole('dialog', { name: 'Clear hook permissions' });
  await expect(clearDefault.getByText(tenantNotice)).toBeVisible();
  const before = await (await request.get(`/api/projects/${tenant}/admin?panel=hooks`)).json();
  const saved = await request.post(`/api/projects/${tenant}/admin/hooks`, {
   data: { name: 'concurrent.yaml', operation: 'clear', revision: before.revision },
  });
  expect(saved.status(), await saved.text()).toBe(200);
  await clearDefault.getByRole('button', { name: 'Confirm' }).click();
  await expect(page.getByText('Nothing was saved. Reload and review the current policy.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Add hook policy' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Refresh settings' }).click();
  await expect(page.getByText('concurrent.yaml', { exact: true })).toBeVisible();
  await expect(page.getByText(/token — Only commit/)).toBeVisible();
  await page.goto(`/project/${tenant}/cells/${cell.id}?tab=hooks`);
  const hookCard = page.getByRole('region', { name: '.c2/hooks/build.yaml' });
  const override = hookCard.getByRole('region', { name: 'Cell override' });
  const preview = hookCard.getByRole('region', { name: 'Editor preview — not live worker authority' });
  await expect(override).toHaveText(/Not set/);
  await hookCard.getByRole('button', { name: 'Clear permissions' }).click();
  await expect(page.getByRole('dialog').getByText(cellNotice)).toBeVisible();
  await capture('cell-clear-notice');
  await page.getByRole('button', { name: 'Confirm', exact: true }).click();
  await expect(preview).toContainText('From cell override');
  await expect(preview).not.toContainText('token');
  await expect(hookCard.getByRole('region', { name: 'Tenant default' })).toContainText('token');
  await capture('cell-cleared-preview');
  await page.getByRole('button', { name: 'Inherit', exact: true }).click();
  await expect(page.getByRole('dialog').getByText(cellNotice)).toBeVisible();
  await page.getByRole('button', { name: 'Confirm', exact: true }).click();
  await expect(override).toHaveText(/Not set/);
  await expect(preview).toContainText('From tenant default');
  await expect(preview).toContainText('token');
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
  await page.getByRole('tab', { name: 'Config', exact: true }).click();
  await expect(page.getByText('configuration access forbidden', { exact: true })).toBeVisible();
  await page.getByRole('tab', { name: 'Hook permissions', exact: true }).click();
  const cellSecrets = page.getByRole('tab', { name: 'Secrets', exact: true });
  await cellSecrets.click();
  await expect(cellSecrets).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('tabpanel', { name: 'Secrets', exact: true })).toContainText('You do not have permission to list cell secret overrides.');
  await capture('cell-secrets-nav');
  await page.goto(`/project/${tenant}/admin?tab=git`);
  await page.getByRole('tab', { name: 'Git', exact: true }).click();
  await page.getByRole('button', { name: 'Add Git profile' }).click();
  await page.getByLabel('Name', { exact: true }).fill('read');
  await expect(page.getByLabel('Value (JSON)')).toHaveCount(0);
  await page.getByLabel('Destination 1 URL', { exact: true }).fill('https://github.com/acme/');
  await page.getByLabel('Destination 1 — rewrite from', { exact: true }).fill('git@github.com:acme/');
  await page.getByLabel('Destination 1 — username', { exact: true }).fill('git');
  await page.getByLabel('Destination 1 — credential secret name', { exact: true }).fill('git_token');
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('dialog')).not.toBeVisible();
  await expect(page.getByText('read', { exact: true })).toBeVisible();
  await expect(page.locator('pre')).toHaveCount(0);
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  await expect(page.getByLabel('Destination 1 — rewrite from', { exact: true })).toHaveValue('git@github.com:acme/');
  await page.getByLabel('Destination 1 — username', { exact: true }).fill('git-user');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('dialog')).not.toBeVisible();
  await page.getByRole('tab', { name: 'Secrets', exact: true }).click();
  await expect(page.getByText('git_token', { exact: true })).toBeVisible();
  await expect(page.getByText('token', { exact: true })).toBeVisible();
  await expect(page.getByText('Could not list stored tenant secrets', { exact: true })).toBeVisible();
  await expect(page.getByText(/A reference is not proof that a secret exists\./)).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
  const snap = await (await request.get(`/api/projects/${tenant}/admin`)).json();
  expect(snap.configs).toEqual([{ name: 'model', value: 'updated', source: 'tenant' }]);
  expect(snap.secretReferences).toEqual(['git_token', 'token']);
  const other = await createFixtureProject(request, fixtureProjectApiURL, 'other-admin');
  expect((await (await request.get(`/api/projects/${other}/admin`)).json()).configs).toEqual([]);

  await page.goto(`/project/${tenant}/admin?tab=hooks`);
  const sibling = page.getByRole('region', { name: 'concurrent.yaml', exact: true });
  await sibling.getByRole('button', { name: 'Remove', exact: true }).click();
  await removal.getByRole('button', { name: 'Remove setting' }).click();
  await expect(sibling).toHaveCount(0);
  const remaining = page.getByRole('region', { name: '.c2/hooks/build.yaml', exact: true });
  await remaining.getByRole('button', { name: 'Remove', exact: true }).click();
  await expect(removal.getByText(tenantNotice)).toBeVisible();
  await removal.getByRole('button', { name: 'Remove setting' }).click();
  await expect(page.getByText('No settings configured')).toBeVisible();
  await expect(remaining).toHaveCount(0);
  await capture('tenant-removed-last');
  const afterRemoval = await (await request.get(`/api/projects/${tenant}/admin`)).json();
  expect(afterRemoval.configs).toEqual(snap.configs);
  expect(afterRemoval.secretReferences).toEqual(['git_token']);

  if (testInfo.project.name === 'production') {
   expect(new URL(fixtureProjectApiURL).hostname).toBe('127.0.0.1');
   const seed = await request.post(new URL('/v1/tenants/' + tenant + '/configuration/set', fixtureProjectApiURL).href, {
    headers: { Authorization: 'Bearer cortex-hook-fixture', 'If-Match': JSON.stringify(afterRemoval.revision) },
    data: {
     name: '_c2j_hook_policy_tenant',
     value: { version: 1, hooks: { 'check.yaml': {
      perms: { jobdb: { jobs: { submit: true } } },
      source_trust: { 'jobdb.jobs.submit': { mode: 'commit', Commit: 'a'.repeat(40) } },
     } } },
    },
   });
   expect(seed.ok(), await seed.text()).toBe(true);
   await page.reload();
   const invalidPolicy = page.getByText('stored hook policy is invalid', { exact: true });
   await expect(invalidPolicy).toBeVisible();
   await expect(page.getByRole('region', { name: 'check.yaml', exact: true })).toHaveCount(0);
   await expect(page.getByRole('button', { name: 'Add hook policy' })).toHaveCount(0);
   await capture('tenant-invalid-hook-policy');
   await page.getByRole('tab', { name: 'Configs', exact: true }).click();
   await expect(page.getByText('"updated"', { exact: true })).toBeVisible();
   await page.getByRole('tab', { name: 'Git', exact: true }).click();
   await expect(page.getByText('read', { exact: true })).toBeVisible();
   await page.getByRole('tab', { name: 'Secrets', exact: true }).click();
   await expect(page.getByText('git_token', { exact: true })).toBeVisible();
   await expect(page.getByText('Could not list stored tenant secrets', { exact: true })).toBeVisible();
   await expect(invalidPolicy).toHaveCount(0);
   await capture('tenant-secrets-with-invalid-hook-policy');
  }
 });
}
