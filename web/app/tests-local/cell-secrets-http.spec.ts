import { expect, test } from '@playwright/test';
import { registerCell } from '../tests/helpers/cells';

test('cell Secrets scopes requests, clears drafts on navigation, and reloads conflicts without resubmitting', async ({ page, request, context, baseURL }, testInfo) => {
  const project = 'c2';
  const target = await registerCell(request, project, `secret-editor-${testInfo.retry}`, 'github.com/cortex-test/secret-editor');
  const sibling = await registerCell(request, project, `secret-sibling-${testInfo.retry}`, 'github.com/cortex-test/secret-sibling');
  const pathFor = (cellId: string) => `/project/${project}/cells/${cellId}?tab=secrets`;
  const apiPath = `/api/projects/${project}/cells/${target.id}/secret-overrides`;
  const siblingAPIPath = `/api/projects/${project}/cells/${sibling.id}/secret-overrides`;
  const editorAuth = { authorization: 'Bearer fixture-cell-editor' };
  const submitted: string[] = [];
  const canary = 'BROWSER-ONLY-SECRET-CANARY';
  const secretName = 'publisher/key';
  const panel = page.getByRole('tabpanel', { name: 'Secrets', exact: true });
  const dialog = page.getByRole('dialog');
  const valueField = dialog.getByLabel('New secret value', { exact: true });
  const openAdd = () => panel.getByRole('button', { name: 'Add override' }).click();
  const empty = 'No explicit cell secret overrides.';
  async function openTargetFromSibling() {
    await page.getByRole('link', { name: 'Back to Cells' }).click();
    await page.locator(`a[href="/project/${project}/cells/${target.id}"]`).click();
    await page.getByRole('tab', { name: 'Secrets', exact: true }).click();
  }

  await context.addCookies([{ name: 'colony2:user:email', value: 'editor@example.com', url: baseURL! }]);
  await page.goto(pathFor(sibling.id));
  await openTargetFromSibling();
  await expect(panel.getByText('You do not have permission to list cell secret overrides.')).toBeVisible();
  await expect(panel.getByText(empty)).toHaveCount(0);
  await openAdd();
  await dialog.getByLabel('Secret name').fill(secretName);
  await valueField.fill(canary);
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(dialog.getByText('You do not have permission to edit cell secret overrides.')).toBeVisible();
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).not.toBeAttached();

  let auth = editorAuth.authorization;
  await page.route('**/api/projects/*/cells/*/secret-overrides', async route => {
    const browserRequest = route.request();
    if (browserRequest.method() === 'POST') submitted.push(new URL(browserRequest.url()).pathname);
    await route.continue({ headers: { ...browserRequest.headers(), authorization: auth } });
  });
  await panel.getByRole('button', { name: 'Retry inventory' }).click();
  await expect(panel.getByText(empty)).toBeVisible();
  await openAdd();
  await expect(valueField).toHaveValue('');
  await expect(valueField).toHaveAttribute('type', 'password');
  await valueField.fill('discard-on-close');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await openAdd();
  await expect(valueField).toHaveValue('');
  await valueField.fill('discard-on-navigation');
  await page.evaluate(() => { document.documentElement.dataset.secretTestDocument = 'original'; });
  const siblingInventory = page.waitForResponse(response => new URL(response.url()).pathname === siblingAPIPath && response.request().method() === 'GET');
  await page.evaluate(() => window.history.go(-3));
  await expect(page).toHaveURL(pathFor(sibling.id));
  expect((await siblingInventory).status()).toBe(200);
  await expect(page.locator('html')).toHaveAttribute('data-secret-test-document', 'original');
  await expect(dialog).not.toBeAttached();
  await expect(panel.getByText(empty)).toBeVisible();
  await openAdd();
  await expect(valueField).toHaveValue('');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await openTargetFromSibling();

  await openAdd();
  await dialog.getByLabel('Secret name').fill(secretName);
  await valueField.fill(canary);
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(dialog).not.toBeAttached();
  const row = panel.getByRole('group', { name: secretName, exact: true });
  await expect(row).toBeVisible();
  await expect(page.getByText(canary, { exact: true })).toHaveCount(0);

  auth = 'Bearer fixture-cell-inventory';
  await row.getByRole('button', { name: 'Replace value' }).click();
  await expect(valueField).toHaveValue('');
  await valueField.fill('denied-write');
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(dialog.getByText('You do not have permission to edit cell secret overrides.')).toBeVisible();
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(row).toBeVisible();

  auth = editorAuth.authorization;
  await row.getByRole('button', { name: 'Replace value' }).click();
  const inventory = await request.get(apiPath, { headers: editorAuth });
  expect(inventory.status()).toBe(200);
  const { overrides: [{ name, revision }] } = await inventory.json();
  const otherWrite = await request.post(apiPath, { headers: editorAuth, data: { operation: 'replace', name, revision, value: 'concurrent-write' } });
  expect(otherWrite.status()).toBe(204);
  await valueField.fill('stale-write');
  const refresh = page.waitForResponse(response => new URL(response.url()).pathname === apiPath && response.request().method() === 'GET');
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  expect((await refresh).status()).toBe(200);
  await expect(panel.getByText(/check the refreshed inventory/i)).toBeVisible();
  await expect(dialog).not.toBeAttached();
  expect(submitted).toEqual([apiPath, apiPath, apiPath]);

  await row.getByRole('button', { name: 'Replace value' }).click();
  await expect(valueField).toHaveValue('');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await row.getByRole('button', { name: 'Remove override' }).click();
  await expect(dialog.getByText(/normal secret resolution/i)).toBeVisible();
  await expect(valueField).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Remove override' }).click();
  await expect(panel.getByText(empty)).toBeVisible();
  expect(submitted).toEqual([apiPath, apiPath, apiPath, apiPath]);
});

test('cell Secrets cannot save a blank Add or Replace value', async ({ page, request, context, baseURL }, testInfo) => {
  const project = 'c2';
  const cell = await registerCell(request, project, `secret-blank-${testInfo.retry}`, 'github.com/cortex-test/secret-blank');
  const apiPath = `/api/projects/${project}/cells/${cell.id}/secret-overrides`;
  const headers = { authorization: 'Bearer fixture-cell-editor' };
  const name = 'publisher/key';
  const created = await request.post(apiPath, { headers, data: { operation: 'add', name, value: 'existing-fixture-value' } });
  expect(created.status()).toBe(204);
  const before = await request.get(apiPath, { headers });
  expect(before.status()).toBe(200);

  const submitted: string[] = [];
  await context.addCookies([{ name: 'colony2:user:email', value: 'editor@example.com', url: baseURL! }]);
  await page.route(`**${apiPath}`, route => {
    const outgoing = route.request();
    if (outgoing.method() === 'POST') submitted.push(outgoing.method());
    return route.continue({ headers: { ...outgoing.headers(), ...headers } });
  });
  await page.goto(`/project/${project}/cells/${cell.id}?tab=secrets`);
  const dialog = page.getByRole('dialog');
  const value = dialog.getByLabel('New secret value');
  const save = dialog.getByRole('button', { name: 'Save', exact: true });

  await page.getByRole('group', { name, exact: true }).getByRole('button', { name: 'Replace value' }).click();
  await expect(value).toHaveValue('');
  await expect(save).toBeDisabled();
  await value.press('Enter');
  await value.fill(' ');
  await expect(save).toBeEnabled();
  await value.clear();
  await expect(save).toBeDisabled();
  await dialog.getByRole('button', { name: 'Cancel' }).click();

  await page.getByRole('button', { name: 'Add override' }).click();
  await dialog.getByLabel('Secret name').fill('another-key');
  await expect(value).toHaveValue('');
  await expect(save).toBeDisabled();
  await value.press('Enter');
  const after = await request.get(apiPath, { headers });
  expect(after.status()).toBe(200);
  expect(await after.json()).toEqual(await before.json());
  expect(submitted).toEqual([]);
});

test('cell Secrets rejects a multiline clipboard paste without storing an altered value', async ({ page, request, context, baseURL }, testInfo) => {
  const project = 'c2';
  const cell = await registerCell(request, project, `secret-paste-${testInfo.retry}`, 'github.com/cortex-test/secret-paste');
  const apiPath = `/api/projects/${project}/cells/${cell.id}/secret-overrides`;
  const authorization = 'Bearer fixture-cell-editor';
  const submissions: unknown[] = [];
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await context.addCookies([{ name: 'colony2:user:email', value: 'editor@example.com', url: baseURL! }]);
  await page.route(`**${apiPath}`, route => {
    const outgoing = route.request();
    if (outgoing.method() === 'POST') submissions.push(outgoing.postDataJSON());
    return route.continue({ headers: { ...outgoing.headers(), authorization } });
  });
  await page.goto(`/project/${project}/cells/${cell.id}?tab=secrets`);
  await page.getByRole('button', { name: 'Add override' }).click();
  const dialog = page.getByRole('dialog');
  const value = dialog.getByLabel('New secret value');
  const save = dialog.getByRole('button', { name: 'Save', exact: true });
  await dialog.getByLabel('Secret name').fill('paste-test');
  await value.fill('previous-draft');
  await value.selectText();
  await page.evaluate(() => navigator.clipboard.writeText('fixture line 1\nfixture line 2'));
  await value.press('ControlOrMeta+v');
  await expect(dialog.getByRole('alert')).toContainText('This editor accepts only single-line values');
  await expect(value).toHaveValue('previous-draft');
  await expect(value).toHaveAttribute('type', 'password');
  await expect(save).toBeDisabled();
  await value.press('Enter');
  expect(submissions).toEqual([]);
  const saved = await request.get(apiPath, { headers: { authorization } });
  expect(saved.status()).toBe(200);
  expect(await saved.json()).toEqual({ overrides: [] });

  const oneLine = ' single-line fixture ☃ ';
  await page.evaluate(text => navigator.clipboard.writeText(text), oneLine);
  await value.selectText();
  await value.press('ControlOrMeta+v');
  await expect(value).toHaveValue(oneLine);
  await expect(dialog.getByRole('alert')).toHaveCount(0);
  await expect(save).toBeEnabled();
  await save.click();
  await expect(dialog).not.toBeAttached();
  expect(submissions).toEqual([{ operation: 'add', name: 'paste-test', value: oneLine }]);
});
