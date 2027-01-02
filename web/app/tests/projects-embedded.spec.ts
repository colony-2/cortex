import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';

const jobdbAddr = '127.0.0.1:19084';
const jobdbOrigin = `http://${jobdbAddr}`;
const jobdbBinary = fileURLToPath(new URL('../../../build/jobdb-project-test', import.meta.url));

test('lists, switches, and persists a project in embedded JobDB', async ({ page, request, context, baseURL }) => {
  for (const suffix of ['', '?tenantId=1']) {
    const redirect = await request.get(`/${suffix}`, { maxRedirects: 0 });
    expect(redirect.status()).toBe(302);
    expect(redirect.headers().location).toBe('/project/c2/');
  }

  const fixture = await mkdtemp(path.join(tmpdir(), 'cortex-projects-'));
  const db = 'catalog.db';
  const commandOptions = { cwd: fixture, env: { ...process.env, JOBDB_SQLITE_DSN: '' } };
  let runtime: { child: ReturnType<typeof spawn>; closed: Promise<Error | null> } | undefined;

  const start = async () => {
    const child = spawn(jobdbBinary, ['sqlite', '--listen', jobdbAddr, '--db', db], { ...commandOptions, stdio: ['ignore', 'inherit', 'pipe'] });
    let listening = false;
    createInterface({ input: child.stderr }).on('line', line => {
      process.stderr.write(`${line}\n`);
      if (line.endsWith(`serving runtime API on ${jobdbOrigin}`)) listening = true;
    });
    const closed = new Promise<Error | null>(resolve => {
      child.once('error', resolve);
      child.once('close', (code, signal) => resolve(code === 0 ? null : new Error(`JobDB exited (${code ?? signal})`)));
    });
    runtime = { child, closed };
    await Promise.race([
      expect.poll(async () => {
        if (!listening) return null;
        const response = await fetch(`${jobdbOrigin}/healthz`, { signal: AbortSignal.timeout(500) }).catch(() => null);
        return response && await response.text();
      }, { timeout: 10_000, message: 'embedded JobDB health check' }).toBe('ok\n'),
      closed.then(error => { throw error ?? new Error('JobDB stopped before the health check'); }),
    ]);
  };
  const stop = async () => {
    if (!runtime) return;
    const { child, closed } = runtime;
    runtime = undefined;
    child.kill('SIGTERM');
    const failure = await closed;
    if (failure) throw failure;
  };

  const captures = process.env.CORTEX_PROJECT_SCREENSHOTS;
  const shot = async (name: string) => {
    if (!captures) return;
    await mkdir(captures, { recursive: true });
    await page.screenshot({ path: path.join(captures, `${name}.png`), animations: 'disabled' });
  };

  try {
    await start();
    await stop();
    const participants = '[]\n';
    await writeFile(path.join(fixture, 'participants.json'), participants);
    const digest = createHash('sha256').update(participants).digest('hex');
    const installerOptions = { ...commandOptions, timeout: 10_000 };
    const inventory = execFileSync(jobdbBinary, ['project', 'installation', 'inspect', '--database', db, '--participants-sha256', digest], installerOptions);
    await writeFile(path.join(fixture, 'inventory.json'), inventory);
    execFileSync(jobdbBinary, ['project', 'installation', 'install', '--database', db, '--inventory', 'inventory.json', '--seed', 'c2'], installerOptions);
    await start();

    const seed = async (name: string) => {
      const response = await request.post(`${jobdbOrigin}/v1/projects`, { data: { name, requestId: `seed-${name}` } });
      expect(response.status(), await response.text()).toBe(201);
      return (await response.json()) as { id: string; name: string };
    };
    const platform = await seed('platform-ops');

    await context.addCookies([{ name: 'colony2:user:email', value: 'projects@example.com', url: baseURL! }]);
    await page.goto('/');
    await expect(page).toHaveURL('/project/c2/jobs?inbox=reviews');
    const switcher = page.getByRole('link', { name: 'Switch project' });
    await expect(switcher).toBeVisible();
    await switcher.press('Enter');
    await expect(page).toHaveURL('/projects');
    await expect(page.getByRole('heading', { name: 'Projects' })).toBeFocused();
    const catalog = page.getByRole('list', { name: 'Project catalog' });
    await expect(catalog.getByRole('listitem')).toHaveCount(2);
    await expect(catalog.getByRole('listitem').filter({ has: page.getByRole('link', { name: 'Open c2', exact: true }) })).toContainText('Current project');
    await shot('project-list');
    await catalog.getByRole('link', { name: 'Open platform-ops' }).click();
    await expect(page).toHaveURL(`/project/${platform.id}/jobs?inbox=reviews`);
    await expect(page.getByText('platform-ops', { exact: true })).toBeVisible();
    const logo = page.getByRole('link', { name: 'Cortex Inbox' });
    await logo.hover();
    await expect(logo).toHaveCSS('color', 'rgb(35, 60, 87)');
    await expect(logo).toHaveCSS('text-decoration-line', 'underline');
    await shot('project-header');
    await page.reload();
    await expect(page.getByRole('link', { name: 'All', exact: true })).toHaveAttribute('href', `/project/${platform.id}/jobs`);

    await page.getByRole('link', { name: 'Settings', exact: true }).hover();
    const settingsTooltip = page.getByRole('tooltip', { name: 'Settings', exact: true });
    await expect(settingsTooltip).toBeInViewport();
    const tooltipPopup = page.locator('.ant-tooltip').filter({ has: settingsTooltip });
    await expect(tooltipPopup).toHaveCSS('position', 'fixed');
    await expect(tooltipPopup).toHaveCSS('opacity', '1');
    await shot('project-header-tooltip');
    await page.setViewportSize({ width: 320, height: 780 });
    await expect(page.getByRole('button', { name: 'Open navigation', exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
    await expect(switcher).toBeInViewport();
    await page.mouse.move(0, 0);
    await expect(settingsTooltip).toBeHidden();

    await page.setViewportSize({ width: 390, height: 780 });
    await expect(page.getByText('platform-ops', { exact: true })).toBeVisible();
    await expect(switcher).toBeVisible();
    await logo.hover();
    await expect(logo).toHaveCSS('color', 'rgb(35, 60, 87)');
    await expect(logo).toHaveCSS('text-decoration-line', 'underline');
    await shot('project-narrow');
    await switcher.click();
    await page.getByRole('button', { name: 'Create project' }).click();
    const dialog = page.getByRole('dialog', { name: 'Create project' });
    const name = dialog.getByRole('textbox', { name: 'Project name' });
    await expect(name).toBeFocused();
    await page.setViewportSize({ width: 1280, height: 720 });
    await name.fill('release-ops');
    await shot('project-create');
    const [creation] = await Promise.all([
      page.waitForResponse(response => new URL(response.url()).pathname === '/api/projects' && response.request().method() === 'POST'),
      dialog.getByRole('button', { name: 'Create project' }).click(),
    ]);
    expect(creation.status(), await creation.text()).toBe(201);
    const project = (await creation.json()) as { id: string; name: string };
    expect(project.id).toMatch(/^[a-zA-Z0-9]{27}$/);
    expect(project.id).not.toBe(platform.id);
    await expect(page).toHaveURL(`/project/${project.id}/jobs?inbox=reviews`);
    await expect(page.getByText('release-ops', { exact: true })).toBeVisible();

    await stop();
    await start();
    const persisted = await request.get(`${jobdbOrigin}/v1/projects/${project.id}`);
    await expect(persisted).toBeOK();
    expect(await persisted.json()).toMatchObject({ id: project.id, name: 'release-ops' });
    for (let index = 0; index < 48; index++) await seed(`fixture-${index}`);
    await switcher.click();
    await expect(catalog.getByRole('listitem')).toHaveCount(50);
    const more = page.getByRole('button', { name: 'Load more projects' });
    await more.click();
    await expect(catalog.getByRole('listitem')).toHaveCount(51);
    await expect(more).toHaveCount(0);
    await catalog.getByRole('link', { name: 'Open release-ops' }).click();
    await expect(page).toHaveURL(`/project/${project.id}/jobs?inbox=reviews`);
    await page.reload();
    await expect(page.getByText('release-ops', { exact: true })).toBeVisible();
    await expect(page.getByRole('link', { name: 'All', exact: true })).toHaveAttribute('href', `/project/${project.id}/jobs`);
    await shot('project-created');
  } finally {
    try { await stop(); } finally { await rm(fixture, { recursive: true, force: true }); }
  }
});
