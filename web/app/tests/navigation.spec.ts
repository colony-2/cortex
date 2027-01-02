import { expect } from '@playwright/test';
import { test, setNativeZoom, captureNativeZoom } from './helpers/nativeZoom';
import { mkdirSync } from 'node:fs';
const captures = process.env.NAV_EVIDENCE_DIR || '/tmp/cortex-navigation-captures';
mkdirSync(captures, { recursive: true });
import { cellFixture } from './helpers/cells';
import { switchProject } from './helpers/inbox';
test.beforeEach(async ({ context, baseURL }) => {
  // Modified links open new tabs; shell fixtures and streams must cover those too.
  await context.addCookies([{ name: 'colony2:user:email', value: 'nav@example.com', url: baseURL! }]);
  await context.addInitScript(() => { if (!(window as any).navStreams) (window as any).EventSource = class { close() {} addEventListener() {} removeEventListener() {} }; });
  await context.route(/\/api\/projects\/[^/?]+$/, route => {
    const id = new URL(route.request().url()).pathname.split('/').pop();
    return route.fulfill({ json: { id, name: id } });
  });
  await context.route(/\/api\/projects\/[^/]+\/admin$/, route => route.fulfill({ json: { revision: "r1", hooks: [], configs: [], git: [], secretReferences: [] } }));
  await context.route(/\/api\/projects\/[^/]+\/cells(?:\?.*)?$/, route => {
    const tenant = decodeURIComponent(new URL(route.request().url()).pathname.split('/')[3]);
    return route.fulfill({ json: { cells: [cellFixture('platform', tenant)] } });
  });
  await context.route(/\/user-inputs\/pending$/, route => route.fulfill({ json: [] }));
  await context.route(/\/api\/projects\/[^/]+\/jobs(?:\?.*)?$/, route => route.fulfill({ json: { jobs: [] } }));
});

const destinations = [
  ['All', '/jobs'], ['platform', '/jobs?inbox=cell&cellId=cell-platform'], ['Archive', '/jobs?inbox=archive'],
] as const;
const desktop = (page: import('@playwright/test').Page) => page.locator('.desktop-navigation');
const inboxes = (page: import('@playwright/test').Page) => desktop(page).getByRole('navigation', { name: 'Inboxes' });

test('NAV desktop geometry retains page state and uses a route-local navigation choice', async ({ page }) => {
  await page.goto('/project/navigation/jobs');
  await expect(desktop(page)).toHaveCSS('width', '256px');
  const search = page.getByRole('searchbox', { name: 'Search threads' });
  await search.fill('Retain this');
  await search.evaluate(element => { (element as any).__navigationMount = 'original'; });
  const before = (await page.locator('.app-content').boundingBox())!;
  await page.getByRole('button', { name: 'Collapse navigation', exact: true }).click();
  await expect(desktop(page)).toHaveCSS('width', '76px');
  await expect(search).toHaveValue('Retain this');
  expect(await search.evaluate(element => (element as any).__navigationMount)).toBe('original');
  expect((await page.locator('.app-content').boundingBox())!.width - before.width).toBe(180);
  await expect(page.getByRole('button', { name: 'Expand navigation' })).toHaveAttribute('aria-expanded', 'false');
  await page.screenshot({ animations: 'disabled', path: `${captures}/collapsed.png` });
  await page.reload();
  await expect(desktop(page)).toHaveCSS('width', '256px');
  await expect(search).toHaveValue('Retain this');
  await page.getByRole('button', { name: 'Collapse navigation' }).focus();
  await page.keyboard.press('Enter');
  await expect(desktop(page)).toHaveCSS('width', '76px');
  await page.getByRole('button', { name: 'Expand navigation' }).click();
  await expect(desktop(page)).toHaveCSS('width', '256px');
  await page.screenshot({ animations: 'disabled', path: `${captures}/expanded.png` });
});

test('NAV collapsed links, tooltips, selection and responsive return', async ({ page }) => {
  await page.goto('/project/navigation/jobs');
  await page.getByRole('button', { name: 'Collapse navigation' }).click();
  for (const [name, route] of destinations) {
    const link = inboxes(page).getByRole('link', { name, exact: true });
    await link.hover();
    await expect(page.getByRole('tooltip', { name, exact: true })).toBeVisible();
    await link.click();
    await expect(page).toHaveURL(`/project/navigation${route}`);
    await expect(link).toHaveAttribute('aria-current', 'page');
  }
  await page.setViewportSize({ width: 767, height: 800 });
  await page.getByRole('button', { name: 'Open navigation' }).click();
  await page.getByRole('dialog').getByRole('link', { name: 'All', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Open navigation' })).toBeFocused();
  await page.setViewportSize({ width: 768, height: 400 });
  await expect(desktop(page)).toHaveCSS('width', '76px');
  await expect(page.getByRole('button', { name: 'Expand navigation' })).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('NAV Settings tooltip does not widen the document when closing across breakpoints', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/project/navigation/jobs');
  const settings = page.getByRole('link', { name: 'Settings', exact: true });
  const tooltip = page.getByRole('tooltip', { name: 'Settings', exact: true });
  const popup = page.locator('.ant-tooltip').filter({ hasText: /^Settings$/ });
  await settings.hover();
  await expect(tooltip).toBeInViewport();
  await expect(popup).toHaveCSS('opacity', '1');
  await page.screenshot({ path: testInfo.outputPath('desktop-settings-tooltip.png') });

  await popup.evaluate(element => { element.style.animationPlayState = 'paused'; });
  await page.mouse.move(0, 0);
  await expect(popup).toHaveCSS('pointer-events', 'none');
  await expect(popup).toBeInViewport();
  await page.setViewportSize({ width: 320, height: 844 });
  const closingLayout = await popup.evaluate(element => ({
    paused: element.getAnimations().some(animation => animation.playState === 'paused'),
    width: document.documentElement.scrollWidth,
  }));
  expect(closingLayout.paused, 'Settings tooltip exit is still paused at measurement').toBe(true);
  expect(closingLayout.width, 'Document width while the Settings tooltip closes').toBeLessThanOrEqual(320);
  await page.screenshot({ path: testInfo.outputPath('phone-after-settings-tooltip.png') });

  await page.setViewportSize({ width: 1440, height: 900 });
  await popup.evaluate(element => { element.style.removeProperty('animation-play-state'); });
  await page.getByRole('link', { name: 'Runners', exact: true }).focus();
  await page.keyboard.press('Tab');
  await expect(settings).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL('/project/navigation/admin');
});

test('compact drawer stays open on browser history between non-review pages', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/project/navigation/jobs');
  const opener = page.getByRole('button', { name: 'Open navigation' });
  const drawer = page.getByRole('dialog', { name: 'Navigation' });

  await opener.click();
  await drawer.getByRole('link', { name: 'Archive', exact: true }).click();
  await expect(page).toHaveURL(/\/project\/navigation\/jobs\?inbox=archive$/);
  await expect(drawer).toBeHidden();
  await opener.click();
  await expect(drawer).toBeVisible();

  await page.goBack();
  await expect(page).toHaveURL(/\/project\/navigation\/jobs$/);
  await expect(drawer.getByRole('link', { name: 'All', exact: true })).toHaveAttribute('aria-current', 'page');
  await expect(opener).toHaveAttribute('aria-expanded', 'true');
  await expect(drawer).toBeVisible();

  await page.goForward();
  await expect(page).toHaveURL(/\/project\/navigation\/jobs\?inbox=archive$/);
  await expect(drawer.getByRole('link', { name: 'Archive', exact: true })).toHaveAttribute('aria-current', 'page');
  await expect(opener).toHaveAttribute('aria-expanded', 'true');
  await expect(drawer).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('compact-drawer-after-forward.png'), animations: 'disabled' });

  await page.keyboard.press('Escape');
  await expect(drawer).toBeHidden();
  await expect(opener).toBeFocused();
});

for (const collapsed of [false, true]) test(`NAV all destinations retain mouse, keyboard and modified links (${collapsed})`, async ({ page, context }) => {
  await page.goto('/project/navigation/jobs');
  if (collapsed) await page.getByRole('button', { name: 'Collapse navigation' }).click();
  for (const [name, route] of destinations) {
    const link = inboxes(page).getByRole('link', { name, exact: true });
    await link.focus();
    if (collapsed) await expect(page.getByRole('tooltip', { name, exact: true })).toBeVisible();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(`/project/navigation${route}`);
    await expect(link).toHaveAttribute('aria-current', 'page');
    await link.click();
    await expect(page).toHaveURL(`/project/navigation${route}`);
    const popupPromise = context.waitForEvent('page');
    await link.click({ modifiers: ['ControlOrMeta'] });
    const popup = await popupPromise;
    await expect(popup).toHaveURL(`/project/navigation${route}`);
    await popup.close();
  }
  // Native links participate in normal Tab navigation.
  await inboxes(page).getByRole('link', { name: 'platform', exact: true }).focus();
  await page.keyboard.press('Tab');
  await expect(inboxes(page).getByRole('link', { name: 'All', exact: true })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(inboxes(page).getByRole('link', { name: 'Archive', exact: true })).toBeFocused();
  expect(await inboxes(page).locator('a').evaluateAll(links => links.every(link => link.tabIndex === 0))).toBe(true);
  await expect(page.getByRole('link', { name: 'Settings', exact: true })).toHaveAttribute('href', '/project/navigation/admin');
});

test('NAV Space toggles once and tenant and retired-link routes keep current destinations', async ({ page }) => {
  await page.goto('/?tenantId=navigation');
  await expect(page).toHaveURL('/project/c2/jobs?inbox=reviews');
  await expect(page.getByRole('heading', { name: 'Inbox', exact: true })).toBeVisible();
  const toggle = page.locator('.app-header .inbox-navigation-toggle');
  await expect(toggle).toHaveText('');
  await expect(toggle.locator('[aria-label="menu-fold"]')).toHaveCount(1);
  await toggle.focus(); await page.keyboard.press('Space');
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(toggle.locator('[aria-label="menu-unfold"]')).toHaveCount(1);
  await switchProject(page, 'second');
  await expect(page).toHaveURL('/project/second/jobs?inbox=reviews');
  await expect(page.getByRole('heading', { name: 'Inbox', exact: true })).toBeVisible();
  await expect(desktop(page)).toHaveCSS('width', '256px');
  const all = inboxes(page).getByRole('link', { name: 'All', exact: true });
  await expect(all).toHaveAttribute('href', '/project/second/jobs');
  await all.click();
  await expect(page.getByRole('heading', { name: 'All', exact: true })).toBeVisible();
  await page.getByRole('link', { name: 'Cortex Inbox' }).press('Enter');
  await expect(page).toHaveURL('/project/second/jobs?inbox=reviews');
  await expect(page.getByRole('heading', { name: 'Inbox', exact: true })).toBeVisible();
  await expect(inboxes(page).getByRole('link', { name: 'Inbox', exact: true })).toHaveAttribute('aria-current', 'page');
  await page.reload();
  await expect(desktop(page)).toHaveCSS('width', '256px');
  await page.goto('/project/second/goals/a');
  await expect(page.getByText('Goal links have been retired', { exact: true })).toBeVisible();
  await page.getByRole('link', { name: 'Open All jobs' }).click();
  await expect(inboxes(page).getByRole('link', { name: 'All', exact: true })).toHaveAttribute('aria-current', 'page');
});

test('NAV denied reads and writes keep navigation usable in memory', async ({ page }) => {
  await page.addInitScript(() => {
    Storage.prototype.getItem = () => { throw new Error('read denied'); };
    Storage.prototype.setItem = () => { throw new Error('write denied'); };
  });
  await page.goto('/project/navigation/jobs');
  await expect(desktop(page)).toHaveCSS('width', '256px');
  await page.getByRole('button', { name: 'Collapse navigation' }).click();
  await expect(desktop(page)).toHaveCSS('width', '76px');
  await page.getByRole('button', { name: 'Expand navigation' }).click();
  await expect(desktop(page)).toHaveCSS('width', '256px');
  await page.reload();
  await expect(desktop(page)).toHaveCSS('width', '256px');
});
test('NAV badges update through activity events in both widths', async ({ page }) => {
  const cells = ['platform', 'api'].map(name => cellFixture(name, 'navigation'));
  await page.route(/\/api\/projects\/navigation\/cells(?:\?.*)?$/, route => route.fulfill({ json: { cells } }));
  let successfulJobs = 0;
  await page.route('**/api/projects/navigation/job-inbox-counts', route => route.fulfill({
    json: { active: 0, waiting: 0, failed: 0, successful: successfulJobs },
  }));

  await page.addInitScript(() => {
    (window as any).navStreams = [];
    (window as any).EventSource = class {
      readyState = 1;
      listeners: Record<string, (event: any) => void> = {};
      constructor() { (window as any).navStreams.push(this); }
      close() {} removeEventListener() {}
      addEventListener(name: string, callback: (event: any) => void) { this.listeners[name] = callback; }
    };
  });
  await page.goto('/project/navigation/goals');
  await expect.poll(() => page.evaluate(() => (window as any).navStreams.length)).toBeGreaterThan(0);
  const navigation = page.locator('.desktop-navigation').getByRole('navigation', { name: 'Inboxes' });
  const reviews = navigation.getByRole('link', { name: 'Inbox', exact: true });
  const successful = navigation.getByRole('link', { name: 'Successful', exact: true });
  const cell = navigation.getByRole('link', { name: 'platform', exact: true });
  for (const collapsed of [false, true]) {
    if (collapsed) await page.getByRole('button', { name: 'Collapse navigation' }).click();
    for (const [platformPending, apiPending, successes] of [[0, 0, 0], [7, 2, 14], [120, 11, 125], [3, 1, 8]]) {
      successfulJobs = successes;
      const inputs = cells.flatMap((entry, index) => Array.from({ length: index === 0 ? platformPending : apiPending }, (_, jobIndex) => ({
        id: `${entry.id}-${jobIndex}`, client_payload_revision: 1, tenant_id: 'navigation', cell_id: entry.id, cell_name: entry.name,
        cell_alias: entry.name, cell_version: 1, repo: entry.repo, ref: 'main',
      })));
      await page.evaluate(inputs => {
        (window as any).navStreams.at(-1).listeners.inputs_changed({ data: JSON.stringify({ inputs }) });
      }, inputs);
      await expect(navigation.getByRole('link', { name: 'Archive', exact: true }).locator('.inbox-badge')).toHaveCount(0);
      await expect(desktop(page)).toHaveCSS('width', collapsed ? '76px' : '256px');
      for (const [link, count, noun] of [
        [reviews, platformPending + apiPending, 'jobs'],
        [successful, successes, 'jobs'],
        [cell, platformPending, 'pending responses'],
      ] as const) {
        const badge = link.locator('.inbox-badge');
        await expect(badge).toHaveCount(count ? 1 : 0);
        if (!count) continue;
        const label = `${count} ${noun}`;
        await expect(badge).toHaveAttribute('aria-label', label);
        await expect(link).toHaveAccessibleDescription(label);
        await expect(badge).toHaveText(String(count));
        const box = (await badge.boundingBox())!, rail = (await desktop(page).boundingBox())!;
        expect(box.x).toBeGreaterThanOrEqual(rail.x);
        expect(box.x + box.width).toBeLessThanOrEqual(rail.x + rail.width);
        // Badge counts appear in the DOM before Ant Design's scale-in animation finishes.
        await expect.poll(() => badge.evaluate(el => { const r = el.getBoundingClientRect(); return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)); })).toBe(true);
      }
    }
    await page.evaluate(() => scrollTo(0, 0));
    await page.screenshot({ animations: 'disabled', path: `${captures}/${collapsed ? 'collapsed' : 'expanded'}-badge.png` });
  }
});


for (const collapsed of [false, true]) test(`NAV scroll, short desktop and drawer dismissal (${collapsed})`, async ({ page }) => {
  await page.goto('/project/navigation/jobs');
  if (collapsed) await page.getByRole('button', { name: 'Collapse navigation' }).click();
  const trigger = page.getByRole('button', { name: collapsed ? 'Expand navigation' : 'Collapse navigation' });
  await page.locator('.app-content').evaluate(el => (el as HTMLElement).style.minHeight = '2000px');
  await page.evaluate(() => scrollTo(0, 1000));
  await expect(trigger).toBeInViewport({ ratio: 1 });
  for (const [width, height] of [[768, 260], [1280, 300], [767, 800], [390, 844]]) {
    await page.setViewportSize({ width, height });
    await page.evaluate(() => scrollTo(0, 0));
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    if (width >= 768) {
      await expect(trigger).toBeInViewport({ ratio: 1 });
      for (const [name] of destinations) {
        const link = inboxes(page).getByRole('link', { name, exact: true });
        await link.evaluate(element => element.scrollIntoView({ block: 'nearest' }));
        await expect(link).toBeInViewport({ ratio: 0.95 });
        const bounds = (await link.boundingBox())!;
        expect(bounds.y).toBeGreaterThanOrEqual(-1);
        expect(bounds.y + bounds.height).toBeLessThanOrEqual(height + 1);
        expect(await link.evaluate(el => { const r = el.getBoundingClientRect(); return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)); }), `${name} at ${width} × ${height}`).toBe(true);
        if (name === 'platform' && width === 768) await page.screenshot({ animations: 'disabled', path: `${captures}/short-cell-${collapsed ? 'rail' : 'expanded'}.png` });
      }
      continue;
    }
    const opener = page.getByRole('button', { name: 'Open navigation' });
    await opener.click();
    const dialog = page.getByRole('dialog');
    for (const [name] of destinations) await expect(dialog.getByRole('link', { name, exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).not.toBeVisible();
    await expect(opener).toBeFocused();
    await opener.click();
    await page.setViewportSize({ width: 768, height: 400 });
    await expect(dialog).not.toBeVisible();
    await expect(desktop(page)).toHaveCSS('width', collapsed ? '76px' : '256px');
  }
});

test.describe('touch', () => {
  test.use({ hasTouch: true });
  test('NAV all desktop icons accept touch', async ({ page }) => {
    await page.goto('/project/navigation/jobs');
    for (const collapsed of [false, true]) {
      if (collapsed) await page.getByRole('button', { name: 'Collapse navigation' }).tap();
      for (const [name, route] of destinations) {
        await inboxes(page).getByRole('link', { name, exact: true }).tap();
        await expect(page).toHaveURL(`/project/navigation${route}`);
      }
    }
  });
});

test.describe('native zoom navigation', () => {
  test.use({ nativeZoom: true });
  test('NAV 200 percent uses full drawer then restores route choice', async ({ page }) => {
    await page.goto('/project/navigation/jobs');
    await page.getByRole('button', { name: 'Collapse navigation' }).click();
    await setNativeZoom(page, 2);
    await page.getByRole('button', { name: 'Open navigation' }).click();
    await expect(page.getByRole('dialog').getByRole('link', { name: 'All', exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    await captureNativeZoom(page, `${captures}/zoom-200.png`);
    await page.getByRole('dialog').getByRole('link', { name: 'platform', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Open navigation' })).toBeFocused();
    await setNativeZoom(page, 1);
    await expect(desktop(page)).toHaveCSS('width', '76px');
  });
});

for (const collapsed of [false, true]) test(`NAV login and tenant switching remain usable (${collapsed})`, async ({ page, context }) => {
  await page.goto('/project/navigation/jobs');
  if (collapsed) await page.getByRole('button', { name: 'Collapse navigation' }).click();
  await context.clearCookies();
  await page.reload();
  await page.getByPlaceholder('Email address').fill('returning@example.com');
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await expect(desktop(page)).toHaveCSS('width', '256px');
  await switchProject(page, 'tenant-two');
  await expect(page).toHaveURL('/project/tenant-two/jobs?inbox=reviews');
  await expect(inboxes(page).getByRole('link', { name: 'All', exact: true })).toHaveAttribute('href', '/project/tenant-two/jobs');
  await expect(page.getByRole('link', { name: 'Settings', exact: true })).toHaveAttribute('href', '/project/tenant-two/admin');
  await expect(desktop(page)).toHaveCSS('width', '256px');
});
