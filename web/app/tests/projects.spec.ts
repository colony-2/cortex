import { mkdir } from 'node:fs/promises';
import { test, expect } from '@playwright/test';

const platform = { id: '37afsHQN2r4Xk8wJ5z6BxM3vKLP', name: 'platform-ops' };
const docs = { id: '37afsHQN2r4Xk8wJ5z6BxM3vKLQ', name: 'documentation' };
const generated = '37afsHQN2r4Xk8wJ5z6BxM3vKLR';
const token = 'next/+=';

test.beforeEach(async ({ page, context, baseURL }) => {
  await context.addCookies([{ name: 'colony2:user:email', value: 'projects@example.com', url: baseURL! }]);
  await page.route(/\/api\/projects\/[^/]+\/jobs(?:\?.*)?$/, route => route.fulfill({ json: { jobs: [] } }));
  await page.route(/\/api\/projects\/[^/]+\/cells(?:\?.*)?$/, route => route.fulfill({ json: { cells: [] } }));
  await page.route(/\/api\/projects\/[^/]+\/user-inputs\/(pending|stream)$/, route => route.fulfill({ json: [] }));
  await page.route(/\/api\/projects\/[^/?]+$/, route => {
    const id = new URL(route.request().url()).pathname.split('/').pop();
    const project = [platform, docs, { id: generated, name: 'release-ops' }].find(project => project.id === id);
    return project ? route.fulfill({ json: project }) : route.fulfill({ status: 503, json: { code: 'project_unavailable' } });
  });
});

test('project chooser pages, switches by ID, and safely retries creation', async ({ page, request, baseURL }) => {
  for (const suffix of ['', '?tenantId=1']) {
    const redirect = await request.get(`${baseURL}/${suffix}`, { maxRedirects: 0 });
    expect(redirect.status()).toBe(302);
    expect(redirect.headers().location).toBe('/project/c2/');
  }
  const submissions: { name: string; requestId: string }[] = [];
  await page.route(/\/api\/projects(?:\?.*)?$/, async route => {
    if (route.request().method() === 'POST') {
      submissions.push(route.request().postDataJSON());
      if (submissions.length === 1) return route.fulfill({ status: 409, json: { code: 'project_conflict' } });
      if (submissions.length === 2) return route.fulfill({ status: 503, json: { code: 'project_unavailable' } });
      return route.fulfill({ status: 201, json: { id: generated, name: submissions.at(-1)!.name } });
    }
    const pageToken = new URL(route.request().url()).searchParams.get('pageToken');
    if (pageToken) expect(pageToken).toBe(token);
    return route.fulfill({ json: pageToken ? { projects: [docs] } : { projects: [platform, { id: 'c2', name: 'c2' }], nextPageToken: token } });
  });
  const captures = process.env.CORTEX_PROJECT_SCREENSHOTS;
  if (captures) await mkdir(captures, { recursive: true });
  const shot = async (name: string) => { if (captures) await page.screenshot({ path: `${captures}/${name}.png`, animations: 'disabled' }); };

  await page.goto(`/project/${platform.id}/`);
  await expect(page.getByText(platform.name, { exact: true })).toBeVisible();
  const switcher = page.getByRole('link', { name: 'Switch project' });
  await expect(switcher).toBeVisible();
  await shot('project-header');
  await switcher.press('Enter');
  await expect(page).toHaveURL('/projects');
  await expect(page.getByRole('heading', { name: 'Projects' })).toBeFocused();
  await expect(page.getByText('Current project')).toBeVisible();
  await expect(page.getByRole('searchbox', { name: 'Search threads' })).toHaveCount(0);
  await expect(page.getByRole('navigation', { name: 'Inboxes' })).toHaveCount(0);
  await shot('project-list');
  await page.getByRole('button', { name: 'Load more projects' }).click();
  await page.getByRole('link', { name: 'Open documentation' }).click();
  await expect(page).toHaveURL(`/project/${docs.id}/jobs?inbox=reviews`);
  await expect(page.getByText(docs.name, { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('link', { name: 'All', exact: true })).toHaveAttribute('href', `/project/${docs.id}/jobs`);
  await page.goBack();
  await page.getByRole('button', { name: 'Back' }).click();
  await expect(page).toHaveURL(`/project/${platform.id}/jobs?inbox=reviews`);

  await page.setViewportSize({ width: 390, height: 780 });
  await expect(page.getByText(platform.name, { exact: true })).toBeVisible();
  await shot('project-narrow');
  await switcher.click();
  const create = page.getByRole('button', { name: 'Create project' });
  await create.click();
  const dialog = page.getByRole('dialog');
  const name = dialog.getByRole('textbox', { name: 'Project name' });
  await expect(name).toBeFocused();
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(create).toBeFocused();
  await create.click();
  await expect(name).toBeFocused();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.setViewportSize({ width: 1280, height: 720 });
  await shot('project-create');
  await name.press('Enter');
  await expect(dialog.getByRole('alert')).toHaveText('Enter a project name.');
  await name.fill('initial-name');
  await name.press('Enter');
  await expect(dialog.getByRole('alert')).toContainText('conflicts');
  await expect(name).toHaveValue('initial-name');
  await name.fill('release-ops');
  await name.press('Enter');
  await expect(dialog.getByRole('alert')).toContainText('Could not confirm creation');
  await expect(name).toHaveValue('release-ops');
  await name.press('Enter');
  await expect(page).toHaveURL(`/project/${generated}/jobs?inbox=reviews`);
  await expect(page.getByText('release-ops', { exact: true })).toBeVisible();
  expect(submissions).toHaveLength(3);
  expect(submissions[0].requestId).not.toBe(submissions[1].requestId);
  expect(submissions[1]).toEqual(submissions[2]);
});

test('catalog unavailable, denied and empty are distinct; metadata failure keeps scoped home usable', async ({ page }) => {
  let status = 503;
  await page.route('**/api/projects', route => route.fulfill({ status, json: { projects: [] } }));
  await page.goto('/?tenantId=1');
  await expect(page).toHaveURL('/project/c2/jobs?inbox=reviews');
  await expect(page.getByText('c2', { exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Inbox', exact: true })).toHaveAttribute('aria-current', 'page');
  await page.getByRole('link', { name: 'Switch project' }).click();
  await expect(page.getByText('Project catalog unavailable.')).toBeVisible();
  status = 403;
  await page.getByRole('button', { name: 'Retry' }).click();
  await expect(page.getByText('You do not have access to the project catalog.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Create project' })).toBeDisabled();
  status = 200;
  await page.getByRole('button', { name: 'Retry' }).click();
  await expect(page.getByText('No projects yet.')).toBeVisible();
});
