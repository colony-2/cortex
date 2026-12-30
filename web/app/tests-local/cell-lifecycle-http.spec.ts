import { expect, test, type Page } from '@playwright/test';
import { registerCell } from '../tests/helpers/cells';

async function showArchived(page: Page) {
  await page.getByRole('combobox', { name: 'Cell state' }).press('ArrowDown');
  const dropdown = page.locator('.ant-select-dropdown:not(.ant-select-dropdown-hidden)');
  for (const label of ['Active', 'Archived', 'All states']) {
    const option = dropdown.locator('.ant-select-item-option-content').filter({ hasText: new RegExp(`^${label}$`) });
    await expect(option).toBeVisible();
    await expect.poll(() => option.evaluate(element => element.scrollWidth <= element.clientWidth), { message: `${label} should not be clipped` }).toBe(true);
  }
  await dropdown.getByText('Archived', { exact: true }).click();
}

for (const compact of [false, true]) {
  test(`cell lifecycle checks browser caller authorization in ${compact ? 'compact' : 'desktop'} layout`, async ({ browser, request, baseURL }, testInfo) => {
    const project = 'c2';
    const name = `lifecycle-${compact ? 'phone' : 'desktop'}-${testInfo.retry}`;
    const cell = await registerCell(request, project, name, `github.com/cortex-test/${name}`);
    const cellPath = `/api/projects/${project}/cells/${cell.id}`;
    const cellsPage = `/project/${project}/cells`;
    const read = async () => {
      const response = await request.get(cellPath);
      expect(response.ok()).toBe(true);
      return response.json();
    };
    const context = await browser.newContext({ baseURL, viewport: compact ? { width: 390, height: 844 } : { width: 1280, height: 900 } });
    await context.addCookies([{ name: 'colony2:user:email', value: 'display@example.com', url: baseURL! }]);
    const page = await context.newPage();
    const login = (role: 'viewer' | 'editor') => context.addCookies([{ name: 'fixture-session', value: `fixture-${role}-session`, url: baseURL!, httpOnly: true }]);
    const row = (current: Page) => current.locator(compact ? '.compact-cards .ant-card' : 'tbody tr').filter({ hasText: name });

    const expectRecipient = async (available: boolean) => {
      await page.getByRole('button', { name: 'New message' }).click();
      const picker = page.getByRole('combobox', { name: 'Recipient cell' });
      await picker.press('ArrowDown');
      await expect(picker).toHaveAttribute('aria-expanded', 'true');
      const option = page.getByRole('option', { name, exact: true });
      if (available) await expect(option).toBeVisible();
      else await expect(option).toHaveCount(0);
      await picker.press('Escape');
      await page.getByRole('button', { name: 'Discard draft' }).click();
    };
    const confirm = async (action: 'Archive' | 'Unarchive', revision: string, expectedStatus: number) => {
      const post = page.waitForResponse(response => response.request().method() === 'POST' &&
        new URL(response.url()).pathname === `${cellPath}/${action.toLowerCase()}`);
      await row(page).getByRole('button', { name: action, exact: true }).click();
      const dialog = page.getByRole('dialog', { name: `${action} ${name}?` });
      await dialog.getByRole('button', { name: action, exact: true }).click();
      const response = await post;
      expect(response.status()).toBe(expectedStatus);
      expect(response.request().headers()['if-match']).toBe(`"${revision}"`);
      expect(response.request().headers().authorization).toBeUndefined();
      await expect(page.locator('.ant-modal-wrap')).toBeHidden();
    };
    const cancel = async (action: 'Archive' | 'Unarchive', original: { revision: string }) => {
      const writes: string[] = [];
      const observe = (request: import('@playwright/test').Request) => {
        if (request.method() === 'POST' && request.url().endsWith(`${cellPath}/${action.toLowerCase()}`)) writes.push(request.url());
      };
      page.on('request', observe);
      await row(page).getByRole('button', { name: action, exact: true }).click();
      const dialog = page.getByRole('dialog', { name: `${action} ${name}?` });
      await dialog.getByRole('button', { name: 'Cancel' }).click();
      await expect(page.locator('.ant-modal-wrap')).toBeHidden();
      expect(await read()).toMatchObject({ revision: original.revision });
      expect(writes).toEqual([]);
      page.off('request', observe);
    };
    try {
      await page.goto(cellsPage);
      await confirm('Archive', cell.revision, 403);
      expect(await read()).toMatchObject({ state: 'ACTIVE', revision: cell.revision });
      await login('viewer');
      await confirm('Archive', cell.revision, 403);
      expect(await read()).toMatchObject({ state: 'ACTIVE', revision: cell.revision });
      await expect(page.getByText('You do not have permission to change this cell’s state.')).toBeVisible();
      await login('editor');
      await cancel('Archive', cell);
      await confirm('Archive', cell.revision, 200);
      await expect(row(page)).toHaveCount(0);
      const stored = await read();
      expect(stored).toMatchObject({ id: cell.id, state: 'RETIRED' });
      if (!compact) {
        await expect(page.getByRole('navigation', { name: 'Inboxes' }).getByRole('link', { name, exact: true })).toHaveCount(0);
        await expectRecipient(false);
        await page.goto(`/project/${project}/cells/${cell.id}`);
        await expect(page.getByRole('heading', { name: `${name} Archived` })).toBeVisible();
        await expect(page.getByRole('link', { name: 'Jobs for this cell' })).toHaveAttribute('href', `/project/${project}/jobs?inbox=cell&cellId=${cell.id}`);
        await page.getByRole('link', { name: 'Back to Cells' }).click();
      }
      await showArchived(page);
      await login('viewer');
      await confirm('Unarchive', stored.revision, 403);
      expect(await read()).toMatchObject({ state: 'RETIRED', revision: stored.revision });
      await login('editor');
      await cancel('Unarchive', stored);
      await confirm('Unarchive', stored.revision, 200);
      await expect(page.getByRole('link', { name: 'retained-tools', exact: true })).toBeVisible();
      await expect(row(page)).toHaveCount(0);
      expect(await read()).toMatchObject({ id: cell.id, state: 'ACTIVE' });
      if (!compact) {
        await expect(page.getByRole('navigation', { name: 'Inboxes' }).getByRole('link', { name, exact: true })).toBeVisible();
        await expectRecipient(true);
      }
    } finally {
      await context.close();
    }
  });
}

test('archived cells stay out of both sidebar modes while retained jobs and reviews open', async ({ page, request, baseURL }, testInfo) => {
  const projectPath = '/project/c2';
  const name = 'retained-tools';
  const activeName = `active-tools-${testInfo.retry}`;
  await registerCell(request, 'c2', activeName, `github.com/cortex-test/${activeName}`);
  const response = await request.get('/api/projects/c2/cells', { params: { state: 'RETIRED', name } });
  expect(response.ok()).toBe(true);
  const { cells } = await response.json();
  expect(cells).toHaveLength(1);
  const cell = cells[0];
  expect(cell).toMatchObject({ name, state: 'RETIRED' });
  const pendingResponse = await request.get('/api/projects/c2/user-inputs/pending');
  expect(pendingResponse.ok()).toBe(true);
  expect(await pendingResponse.json()).toContainEqual(expect.objectContaining({ id: 'retained-review', cell_id: cell.id }));
  await page.context().addCookies([{ name: 'colony2:user:email', value: 'display@example.com', url: baseURL! }]);
  await page.goto(`${projectPath}/cells/${cell.id}`);
  await expect(page.getByRole('heading', { name: `${name} Archived` })).toBeVisible();
  await page.getByRole('link', { name: 'Jobs for this cell' }).click();
  await expect(page).toHaveURL(`${projectPath}/jobs?inbox=cell&cellId=${cell.id}`);
  const jobs = page.getByRole('list', { name: 'Jobs' });
  const history = jobs.getByRole('link', { name: `${name}: Historical release` });
  await expect(history).toBeVisible();
  const sidebar = page.getByRole('navigation', { name: 'Inboxes' });
  const activeLink = sidebar.getByRole('link', { name: activeName, exact: true });
  await expect(activeLink).toBeVisible();
  await expect(sidebar.getByRole('link', { name, exact: true })).toHaveCount(0);
  await sidebar.getByRole('button', { name: 'Expand cells list' }).click();
  await expect(activeLink).toBeVisible();
  await expect(sidebar.getByRole('link', { name, exact: true })).toHaveCount(0);
  const search = sidebar.getByRole('textbox', { name: 'Search cells' });
  await search.fill(name);
  await expect(sidebar.getByText('No matching cells')).toBeVisible();
  await expect(sidebar.getByRole('link', { name, exact: true })).toHaveCount(0);
  await sidebar.getByRole('button', { name: 'Show fewer cells' }).click();
  await history.click();
  await expect(page).toHaveURL(new RegExp(`${projectPath}/jobs/retained-history\\?`));
  await expect(page.getByRole('heading', { name: 'Historical release', exact: true })).toBeVisible();
  await sidebar.getByRole('link', { name: 'Reviews', exact: true }).click();
  await jobs.getByRole('link', { name: `${name}: Pending release review` }).click();
  await expect(page).toHaveURL(new RegExp(`${projectPath}/jobs/retained-review\\?`));
  const thread = page.getByRole('region', { name: 'Thread messages' });
  await expect(thread.getByText('Retained approval', { exact: true })).toBeVisible();
  await expect(thread.getByText('Approve the retained release?', { exact: true })).toBeVisible();
});
