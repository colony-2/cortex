import { expectEditorFooter } from './helpers/messageEditor';
import { openCompose } from './helpers/inbox';
import { expect, type Locator, type TestInfo } from '@playwright/test';
import { writeFileSync } from 'node:fs';

async function attachJSON(info: TestInfo, name: string, value: unknown) {
  const path = info.outputPath(`${name}.json`);
  writeFileSync(path, JSON.stringify(value, null, 2));
  await info.attach(name, { path, contentType: 'application/json' });
}

import { test, setNativeZoom, captureNativeZoom } from './helpers/nativeZoom';
import { mockCells, jobIdentity } from './helpers/cells';

test.beforeEach(async ({ page, context, baseURL }) => {
  await context.addCookies([{ name: 'colony2:user:email', value: 'composer@example.com', url: baseURL! }]);
  await page.addInitScript(() => {
    (window as any).EventSource = class { close() {} addEventListener() {} removeEventListener() {} };
  });
  await page.route('**/api/projects', route => route.fulfill({ json: [{ ...jobIdentity, tenant_id: 'composer' }] }));
  await mockCells(page, ['platform']);
  await page.route('**/user-inputs/pending', route => route.fulfill({ json: [] }));
  await page.route(/\/api\/projects\/composer\/jobs(?:\?.*)?$/, route => route.fulfill({ json: { jobs: [] } }));
});

test('CX-01 CX-02 CX-03 desktop size and phone takeover preserve one draft across breakpoints', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/project/composer/jobs');
  await openCompose(page);
  const dialog = page.getByRole('region', { name: 'New message' });
  await expect(dialog).toBeVisible();
  await expect.poll(async () => (await dialog.boundingBox())?.width).toBe(440);
  await expect(dialog.getByRole('radio')).toHaveCount(0);
  const prompt = dialog.getByLabel('Message', { exact: true });
  await prompt.fill('Build a clearer release dashboard.\n\nShow the current release, recent failures, and the next action.');
  await dialog.getByRole('combobox', { name: 'Recipient cell', exact: true }).click();
  await page.getByRole('option', { name: 'platform', exact: true }).click();
  await dialog.locator('input[type=file]').setInputFiles({ name: 'requirements.md', mimeType: 'text/markdown', buffer: Buffer.from('Dashboard requirements') });
  await expect(dialog.getByRole('button', { name: 'Remove requirements.md' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Maximize composer' }).click();
  await expect.poll(() => dialog.boundingBox()).toEqual({ x: 24, y: 20, width: 1392, height: 860 });
  await expect(prompt).toContainText(/Build a clearer release dashboard/);
  await expect(dialog.getByRole('button', { name: 'Remove requirements.md' })).toBeVisible();
  await page.mouse.move(1, 1);
  await dialog.getByRole('button', { name: 'Restore composer size' }).press('Enter');
  await expect.poll(async () => (await dialog.boundingBox())?.width).toBe(440);
  await page.screenshot({ path: testInfo.outputPath('desktop-composer.png'), animations: 'disabled' });
  await dialog.getByRole('button', { name: 'Discard draft' }).hover();
  const desktopTooltip = page.getByRole('tooltip', { name: 'Discard draft' });
  await expect(desktopTooltip).toBeVisible();
  for (const width of [320, 390, 767, 768, 1440]) {
    await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 });
    await expect.poll(() => dialog.evaluate(el => { const r=el.getBoundingClientRect(); return r.x>=0 && r.right<=innerWidth && r.y>=0 && r.bottom<=innerHeight+1; })).toBe(true);
    if(width<768)await expect.poll(()=>dialog.boundingBox()).toEqual({x:0,y:0,width,height:844});
    await expect(dialog.getByRole('button', { name: 'Send', exact: true })).toBeInViewport();
    await expect(prompt).toContainText(/Build a clearer release dashboard/);
    await expect(dialog.getByRole('button', { name: 'Remove requirements.md' })).toHaveCount(1);
    await expect(dialog.locator('.ant-select-selection-item')).toContainText('platform');
    const layout = await page.evaluate(() => ({
      width: innerWidth, scrollWidth: document.documentElement.scrollWidth,
      outside: [...document.querySelectorAll('body *')].flatMap(el => {
        const r = el.getBoundingClientRect(), css = getComputedStyle(el);
        return r.width && (r.x < 0 || r.right > innerWidth) && css.visibility !== 'hidden'
          ? [{ tag: el.tagName, className: el.className, text: el.textContent?.slice(0, 100), x: r.x, y: r.y, right: r.right, width: r.width }] : [];
      }),
    }));
    if (layout.scrollWidth > layout.width) await attachJSON(testInfo, `overflow-${layout.width}`, layout);
    expect(layout.scrollWidth, `Document overflow at ${layout.width}px`).toBeLessThanOrEqual(layout.width);
    if (width < 768) {
      await expect(desktopTooltip).toBeHidden();
      await expect(dialog).toHaveCSS('border-radius', '0px');
      await expect(dialog).toHaveCSS('box-shadow', 'none');
      const recipient = dialog.getByRole('combobox', { name: 'Recipient cell', exact: true });
      const subject = dialog.getByRole('textbox', { name: 'Subject', exact: true });
      for (const field of [recipient, subject]) {
        await expect(field).toHaveCSS('font-size', '16px');
        await expect(field).not.toHaveCSS('padding-bottom', '12px');
      }
    }
    if (width === 390) await page.screenshot({ path: testInfo.outputPath('phone-composer.png'), animations: 'disabled' });
  }
  await dialog.getByRole('button', { name: 'Discard draft' }).hover();
  await expect(desktopTooltip).toBeInViewport();
  await expect(page.locator('.inbox-composer-desktop-tooltip').filter({ has: desktopTooltip })).toHaveCSS('opacity', '1');
  await page.screenshot({ path: testInfo.outputPath('desktop-composer-tooltip.png'), animations: 'disabled' });
});

test('CX-03 first phone layout fits after desktop header hover', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const dialog = await openComposer(page);
  await page.getByRole('link', { name: 'Settings', exact: true }).hover();
  const settingsTooltip = page.getByRole('tooltip', { name: 'Settings', exact: true });
  const settingsPopup = page.locator('.ant-tooltip').filter({ has: settingsTooltip });
  await expect(settingsTooltip).toBeInViewport();
  await expect(settingsPopup).toHaveCSS('position', 'fixed');
  await expect(settingsPopup).toHaveCSS('opacity', '1');
  await page.screenshot({ path: testInfo.outputPath('desktop-settings-tooltip.png'), animations: 'disabled' });

  const resize = await page.evaluateHandle(() => ({
    layout: new Promise(resolve => window.addEventListener('resize', () => {
      const width = innerWidth;
      const scrollWidth = document.documentElement.scrollWidth;
      const outside = scrollWidth > width ? [...document.querySelectorAll('body *')].flatMap(element => {
        const bounds = element.getBoundingClientRect();
        return bounds.width && bounds.right > width ? [{ className: element.getAttribute('class'), right: bounds.right }] : [];
      }) : [];
      const visibleTooltips = [...document.querySelectorAll('[role="tooltip"]')].filter(element =>
        element.getBoundingClientRect().width > 0 && getComputedStyle(element).visibility !== 'hidden'
      ).map(element => element.textContent);
      resolve({ width, scrollWidth, outside, visibleTooltips });
    }, { once: true })),
  }));
  await page.setViewportSize({ width: 320, height: 844 });
  const layout = await resize.evaluate(result => result.layout);
  await resize.dispose();
  await attachJSON(testInfo, 'first-phone-layout', layout);
  expect(layout, 'Phone takeover must fit without lingering desktop hints').toMatchObject({ width: 320, scrollWidth: 320, visibleTooltips: [] });
  await expect.poll(() => dialog.boundingBox()).toEqual({ x: 0, y: 0, width: 320, height: 844 });
  await page.screenshot({ path: testInfo.outputPath('phone-after-header-hover.png'), animations: 'disabled' });
});

test('CX-04 CX-06 long content scrolls under reachable actions and Escape restores opener focus', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 400 });
  await page.goto('/project/composer/jobs');
  await openCompose(page);
  const opener = page.getByRole('button', { name: 'Open navigation', exact: true });
  const dialog = page.getByRole('region', { name: 'New message' });
  await expect(page.locator('.ant-drawer-content-wrapper')).toBeHidden();
  await dialog.getByLabel('Message', { exact: true }).fill('A long prompt\n'.repeat(90));
  const footer = dialog.locator('footer');
  const header = dialog.locator('header');
  await expect(footer.getByRole('button', { name: 'Send', exact: true })).toBeInViewport();
  await expect(header).toBeInViewport();
  const body = dialog.locator('.inbox-compose-body');
  expect(await body.evaluate(el => el.scrollHeight > el.clientHeight)).toBe(true);
  await dialog.getByRole('button', { name: 'Attach files' }).focus();
  await expect(dialog.getByRole('button', { name: 'Attach files' })).toBeInViewport();
  await expect(footer).toBeInViewport();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(opener).toBeFocused();
});

test('simulated keyboard viewport shrink and pan retain reachable actions and the draft', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/project/composer/jobs');
  await openCompose(page);
  const dialog = page.getByRole('region', { name: 'New message' });
  await dialog.getByLabel('Message', { exact: true }).fill('Keep this draft while the keyboard is open.');
  await page.evaluate(() => {
    Object.defineProperty(visualViewport, 'height', { configurable: true, value: 400 });
    Object.defineProperty(visualViewport, 'offsetTop', { configurable: true, value: 40 });
    visualViewport!.dispatchEvent(new Event('resize'));
  });
  await expect.poll(() => dialog.boundingBox()).toEqual({ x: 0, y: 40, width: 390, height: 400 });
  await expect(dialog.getByRole('button', { name: 'Send', exact: true })).toBeInViewport();
  await expect(dialog.getByLabel('Message', { exact: true })).toContainText('Keep this draft while the keyboard is open.');
});

async function openComposer(page: import('@playwright/test').Page, formatting = false) {
  await page.goto('/project/composer/jobs');
  const composer = await openCompose(page, 'platform');
  if (formatting) await openFormatting(composer);
  return composer;
}

function formattingToggle(composer: Locator) {
  return composer.getByRole('button', { name: 'Formatting options', exact: true });
}

async function openFormatting(composer: Locator) {
  const toggle = formattingToggle(composer);
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
}

function submissionFailure(composer: Locator) {
  return composer.getByRole('status').filter({ hasText: /^request failed$/ });
}

async function pasteImage(prompt: Locator, bad = false) {
  return prompt.evaluate((element, bad) => {
    const transfer = new DataTransfer();
    const canvas = document.createElement('canvas'); canvas.width = 240; canvas.height = 100;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#e6f4ff'; ctx.fillRect(0, 0, 240, 100);
    ctx.fillStyle = '#1677ff'; ctx.font = '18px sans-serif'; ctx.fillText('Release → Review', 25, 55);
    const encoded = canvas.toDataURL().split(',')[1];
    const bytes = Uint8Array.from(atob(encoded), c => c.charCodeAt(0));
    transfer.items.add(new File([bad ? 'not a PNG' : bytes], 'diagram.png', { type: 'image/png' }));
    transfer.setData('text/plain', 'duplicate clipboard text');
    transfer.setData('text/html', '<p>duplicate HTML document content</p>');
    element.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: transfer }));
    return Array.from(bytes);
  }, bad);
}

for (const width of [1440, 390]) test(`keyboard opens and applies formatting from the footer at ${width}px`, async ({ page }, testInfo) => {
  await page.setViewportSize({ width, height: 844 });
  const dialog = await openComposer(page);
  const prompt = dialog.getByRole('textbox', { name: 'Message', exact: true });
  await prompt.fill('Format this selection');
  await page.keyboard.press('ControlOrMeta+a');
  for (const name of ['Send', 'Attach files', 'Formatting options']) {
    await page.keyboard.press('Tab');
    await expect(dialog.getByRole('button', { name, exact: true })).toBeFocused();
  }
  const toggle = formattingToggle(dialog);
  await page.keyboard.press('Enter');
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  const toolbar = dialog.getByRole('toolbar', { name: 'Text formatting' });
  await expect(toolbar.getByRole('radio', { name: 'Bold', exact: true })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(toolbar.getByRole('combobox', { name: 'Block type' })).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(toolbar.getByRole('radio', { name: 'Bold', exact: true })).toBeFocused();
  await page.keyboard.press('ArrowRight');
  const italic = toolbar.getByRole('radio', { name: 'Italic', exact: true });
  await expect(italic).toBeFocused();
  await expect(italic).toBeInViewport();
  await page.screenshot({ path: testInfo.outputPath(`keyboard-formatting-${width}.png`), animations: 'disabled' });
  await page.keyboard.press('Escape');
  await expect(toggle).toBeFocused();
  await expect(toolbar).toBeHidden();
  await page.keyboard.press('Space');
  await page.keyboard.press('ArrowRight');
  await expect(italic).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(prompt.locator('em, i')).toHaveText('Format this selection');
  await expect(await openSource(dialog)).toHaveValue('*Format this selection*');
  await expect(prompt).toBeFocused();
  if (width === 390) {
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(await openRichText(dialog)).toBeFocused();
    await expect(prompt.locator('em, i')).toHaveText('Format this selection');
  }
});

for (const width of [1440, 390]) test(`pointer formatting stays visible on a long draft at ${width}px`, async ({ page }, testInfo) => {
  await page.setViewportSize({ width, height: 844 });
  const dialog = await openComposer(page);
  const prompt = dialog.getByRole('textbox', { name: 'Message', exact: true });
  const firstLine = 'Keep this selection';
  await prompt.fill([firstLine, ...Array.from({ length: 89 }, (_, index) => `Draft line ${index + 2}`)].join('\n'));
  await prompt.evaluate((editor, length) => {
    const firstText = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT).nextNode()!;
    const range = document.createRange();
    range.setStart(firstText, 0);
    range.setEnd(firstText, length);
    document.getSelection()!.removeAllRanges();
    document.getSelection()!.addRange(range);
    editor.closest('.inbox-compose-body')!.scrollTop = 0;
  }, firstLine.length);
  const scroller = dialog.locator('.inbox-compose-body');
  expect(await scroller.evaluate(body => body.scrollHeight > body.clientHeight)).toBe(true);
  await formattingToggle(dialog).click();
  const toolbar = dialog.getByRole('toolbar', { name: 'Text formatting' });
  await expect(toolbar).toBeInViewport({ ratio: 1 });
  await expect(scroller).toHaveJSProperty('scrollTop', 0);
  expect(await page.evaluate(() => document.getSelection()?.toString())).toBe(firstLine);
  await page.screenshot({ path: testInfo.outputPath(`long-draft-formatting-${width}.png`), animations: 'disabled' });
  await toolbar.getByRole('radio', { name: 'Bold', exact: true }).click();
  await expect(prompt.locator('strong')).toHaveText(firstLine);
});

test('RC-06 RC-08 prompt errors, focus, touch sizes and simulated safe areas remain usable', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const session = await page.context().newCDPSession(page);
  await session.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 24, left: 20, right: 20, bottom: 30 } });
  const dialog = await openComposer(page);
  const prompt = dialog.getByRole('textbox', { name: 'Message', exact: true });
  await dialog.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(prompt).toHaveAttribute('aria-invalid', 'true');
  const error = dialog.getByText('Enter a message with text or an image', { exact: true });
  await expect(error).toBeVisible();
  const describedBy = (await prompt.getAttribute('aria-describedby'))!.split(/\s+/);
  expect(await error.evaluate((element, ids) => ids.some(id => document.getElementById(id)?.contains(element)), describedBy)).toBe(true);
  expect(await prompt.evaluate(el => parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(16);
  await openFormatting(dialog);
  for (const control of [dialog.getByRole('button', { name: 'Close composer', exact: true }), dialog.getByRole('button', { name: 'Send', exact: true }), dialog.getByRole('button', { name: 'Attach files', exact: true }), formattingToggle(dialog), dialog.getByRole('button', { name: 'Markdown source', exact: true })]) {
    await control.scrollIntoViewIfNeeded();
    expect((await control.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    expect((await control.boundingBox())!.width).toBeGreaterThanOrEqual(44);
    await expect(control).toBeInViewport({ ratio: 1 });
  }
  await expect(dialog.locator('header')).toHaveCSS('padding-top', '24px');
  await expect(dialog.locator('.inbox-compose-body')).toHaveCSS('padding-left', '20px');
  await expect(dialog.locator('footer')).toHaveCSS('padding-bottom', '30px');
  await prompt.fill('Retain draft across landscape');
  await dialog.getByRole('button', { name: 'Discard draft', exact: true }).focus();
  // Compose is a nonmodal inbox surface; Tab can reach the rest of the app.
  await page.keyboard.press('Tab');
  await dialog.getByRole('radio', { name: 'Bold', exact: true }).focus();
  await page.keyboard.press('Tab');
  const focused = dialog.locator(':focus-visible');
  await expect(focused).toHaveCount(1);
  expect(await focused.evaluate(el => parseFloat(getComputedStyle(el).outlineWidth))).toBeGreaterThanOrEqual(2);
  await expect(focused).toBeInViewport();
  await page.setViewportSize({ width: 844, height: 390 });
  await expect(prompt).toContainText('Retain draft across landscape');
  await expect(dialog.getByRole('button', { name: 'Send', exact: true })).toBeInViewport({ ratio: 1 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await session.detach();
});

async function editorText(prompt: Locator) {
  return prompt.evaluate(node => node instanceof HTMLTextAreaElement ? node.value : node.textContent ?? '');
}

async function openSource(dialog: Locator) {
  await dialog.getByRole('button', { name: 'Markdown source', exact: true }).click();
  return dialog.getByRole('textbox', { name: 'Message', exact: true });
}

async function openRichText(dialog: Locator) {
  await dialog.getByRole('button', { name: 'Rich text', exact: true }).click();
  return dialog.getByRole('textbox', { name: 'Message', exact: true });
}

test('rich text formatting updates the Markdown that is sent', async ({ page }) => {
  const dialog = await openComposer(page, true);
  const prompt = dialog.getByRole('textbox', { name: 'Message', exact: true });
  await prompt.fill('Marker');
  await prompt.press('ControlOrMeta+a');
  await dialog.getByRole('radio', { name: 'Bold', exact: true }).click();
  await expect(prompt.locator('strong, b')).toHaveText('Marker');
  await expect(await openSource(dialog)).toHaveValue('**Marker**');
  let submitted = '';
  await page.route('**/api/projects/composer/jobs', route => {
    if (route.request().method() !== 'POST') return route.fallback();
    submitted = route.request().postData() ?? '';
    return route.fulfill({ status: 503 });
  });
  await dialog.getByRole('button', { name: 'Send', exact: true }).click();
  await expect.poll(() => submitted).toContain('**Marker**');
});

test('unsupported underline cannot be added by toolbar, keyboard or native formatting', async ({ page }) => {
  const dialog = await openComposer(page, true);
  const prompt = dialog.getByRole('textbox', { name: 'Message', exact: true });
  await expect(dialog.getByRole('radio', { name: /Underline/i })).toHaveCount(0);
  await prompt.fill('Release note');
  await prompt.press('ControlOrMeta+a');
  await prompt.press('ControlOrMeta+u');
  expect(await prompt.evaluate(element => element.dispatchEvent(new KeyboardEvent('keydown', {
    bubbles: true, cancelable: true, key: 'U', ctrlKey: true, shiftKey: true,
  })))).toBe(true);
  expect(await prompt.evaluate(element => element.dispatchEvent(new InputEvent('beforeinput', {
    bubbles: true, cancelable: true, inputType: 'formatUnderline',
  })))).toBe(false);
  await expect(await openSource(dialog)).toHaveValue('Release note');
  let submitted = '';
  await page.route('**/api/projects/composer/jobs', route => {
    if (route.request().method() !== 'POST') return route.fallback();
    submitted = route.request().postData() ?? '';
    return route.fulfill({ status: 503 });
  });
  await dialog.getByRole('button', { name: 'Send', exact: true }).click();
  await expect.poll(() => submitted).toContain('Release note');
  expect(submitted).not.toContain('<u>');
});

test('rich text link and inline code controls produce Markdown', async ({ page }) => {
  const dialog = await openComposer(page, true);
  const prompt = dialog.getByRole('textbox', { name: 'Message', exact: true });
  await prompt.fill('Reference');
  await prompt.press('ControlOrMeta+a');
  await dialog.getByRole('button', { name: 'Create link', exact: true }).click();
  const linkDialog = page.getByRole('dialog');
  await linkDialog.getByRole('textbox', { name: '', exact: true }).fill('https://example.com/notes', { timeout: 5000 });
  await linkDialog.getByRole('button', { name: 'Set URL', exact: true }).click({ timeout: 5000 });
  await expect(prompt.locator('a')).toHaveAttribute('href', 'https://example.com/notes');
  const source = await openSource(dialog);
  await expect(source).toHaveValue('[Reference](https://example.com/notes)');
  await source.fill('Example');
  await openRichText(dialog);
  await prompt.press('ControlOrMeta+a');
  await dialog.getByLabel('Inline code format', { exact: true }).click({ timeout: 5000 });
  await expect(await openSource(dialog)).toHaveValue('`Example`');
});

test('rich text shows tables and code but does not fetch remote Markdown images', async ({ page }) => {
  const requests: string[] = [];
  await page.route('https://never-fetch.invalid/**', route => { requests.push(route.request().url()); return route.abort(); });
  const dialog = await openComposer(page, true);
  const source = await openSource(dialog);
  await source.fill('## Release\n\n| A | B |\n| - | - |\n| 1 | 2 |\n\n```\nsnippet\n```\n\n![remote](https://never-fetch.invalid/private.png)');
  const rich = await openRichText(dialog);
  await expect(rich.locator('h2')).toHaveText('Release');
  await expect(rich.locator('table')).toBeVisible();
  await expect(rich).toContainText('snippet');
  expect(requests).toEqual([]);
});

test.describe('phone rich text touch target', () => {
  test.use({ hasTouch: true });

  test('tapping the blank lower Write pane focuses the short draft without moving the footer', async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 390, height: 900 });
    const dialog = await openComposer(page);
    const prompt = dialog.getByRole('textbox', { name: 'Message', exact: true });
    const send = dialog.getByRole('button', { name: 'Send', exact: true });
    await prompt.fill('Tap below this draft');
    await dialog.getByRole('textbox', { name: 'Subject', exact: true }).click();
    await expect(prompt).not.toBeFocused();
    await expect(formattingToggle(dialog)).toHaveAttribute('aria-expanded', 'false');
    const footerPosition = await send.boundingBox();
    await page.touchscreen.tap(100, 650);
    await expect(prompt).toBeFocused();
    await page.keyboard.type(' — ready to edit');
    await expect.poll(() => editorText(prompt)).toBe('Tap below this draft — ready to edit');
    await expect(send).toBeInViewport();
    expect(await send.boundingBox()).toEqual(footerPosition);
    await page.screenshot({ path: testInfo.outputPath('phone-write-focused.png'), animations: 'disabled' });
  });
});

for (const width of [1440, 390]) test(`image-only draft keeps undo, preview and exact retry bytes at ${width}px`, async ({ page }, testInfo) => {
  await page.setViewportSize({ width, height: 900 });
  const dialog = await openComposer(page, true);
  const prompt = dialog.getByRole('textbox', { name: 'Message', exact: true });
  await prompt.focus();
  const bytes = Buffer.from(await pasteImage(prompt));
  const image = prompt.getByRole('img', { name: 'diagram.png' });
  await expect(image).toBeVisible();
  await dialog.getByRole('radio', { name: /^Undo\b/ }).click();
  await expect(image).toHaveCount(0);
  await dialog.getByRole('radio', { name: /^Redo\b/ }).click();
  await expect(image).toBeVisible();
  const source = await (await openSource(dialog)).inputValue();
  expect(source).toMatch(/^!\[diagram\.png\]\(pasted-[^)]+\)$/);
  const submissions: Buffer[] = [];
  await page.route('**/api/projects/composer/jobs', async route => {
    if (route.request().method() !== 'POST') return route.fallback();
    submissions.push(route.request().postDataBuffer()!);
    await route.fulfill({ status: 503, json: { error: 'Retry this exact draft' } });
  });
  for (const count of [1, 2]) {
    await dialog.getByRole('button', { name: 'Send', exact: true }).click();
    await expect.poll(() => submissions.length).toBe(count);
    await expect(submissionFailure(dialog)).toBeVisible();
    expect(submissions[count - 1].includes(bytes)).toBe(true);
    expect(submissions[count - 1].toString('utf8')).toContain(source);
    expect(submissions[count - 1].toString('utf8')).not.toMatch(/blob:|duplicate clipboard text/);
  }
});

test('invalid pasted reference cannot send until it is removed', async ({ page }) => {
  const dialog = await openComposer(page, true);
  const prompt = dialog.getByRole('textbox', { name: 'Message', exact: true });
  await prompt.focus(); await pasteImage(prompt, true);
  await expect(dialog.getByText(/Pasted image unavailable/, { exact: false })).toBeVisible();
  let sent = 0;
  await page.route('**/api/projects/composer/jobs', route => { sent++; return route.fulfill({ status: 503 }); });
  const send = dialog.getByRole('button', { name: 'Send', exact: true });
  await send.click();
  expect(sent).toBe(0);
  await prompt.fill('Send without the invalid image');
  await send.click();
  await expect(submissionFailure(dialog)).toBeVisible();
  expect(sent).toBe(1);
});

test('keyboard send flushes the final edit and locks editor, paste and formatting during submission', async ({ page }) => {
  const dialog = await openComposer(page, true);
  const prompt = dialog.getByRole('textbox', { name: 'Message', exact: true });
  let release = () => {};
  const wait = new Promise<void>(resolve => { release = resolve; });
  let sent = '';
  await page.route('**/api/projects/composer/jobs', async route => {
    if (route.request().method() !== 'POST') return route.fallback();
    sent = route.request().postData() ?? '';
    await wait;
    await route.fulfill({ status: 503 });
  });
  try {
    await prompt.fill('Frozen');
    await prompt.press('End');
    await page.keyboard.insertText(' final edit');
    await page.keyboard.press('ControlOrMeta+Enter');
    await expect.poll(() => sent).toContain('Frozen final edit');
    await expect(prompt).toHaveAttribute('aria-disabled', 'true');
    for (const name of ['Formatting options', 'Attach files', 'Discard draft']) {
      await expect(dialog.getByRole('button', { name, exact: true })).toBeDisabled();
    }
    await pasteImage(prompt);
    await expect.poll(() => editorText(prompt)).toBe('Frozen final edit');
  } finally { release(); }
  await expect(submissionFailure(dialog)).toBeVisible();
  await expect(prompt).not.toHaveAttribute('aria-disabled', 'true');
});

test('HTML-only clipboard is ignored, and plain text remains editable', async ({ page }) => {
  const requests: string[] = [];
  await page.route('https://never-fetch.invalid/**', route => { requests.push(route.request().url()); return route.abort(); });
  const dialog = await openComposer(page, true);
  const prompt = dialog.getByRole('textbox', { name: 'Message', exact: true });
  await prompt.focus();
  await prompt.evaluate(element => {
    const transfer = new DataTransfer(); transfer.setData('text/html', '<img src="https://never-fetch.invalid/clipboard.png">');
    element.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: transfer }));
  });
  await expect.poll(() => editorText(prompt)).toBe('');
  await prompt.evaluate(element => {
    const transfer = new DataTransfer(); transfer.setData('text/plain', 'Editable clipboard text');
    element.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: transfer }));
  });
  await page.keyboard.insertText(' and typing');
  await expect.poll(() => editorText(prompt)).toBe('Editable clipboard text and typing');
  expect(requests).toEqual([]);
});

for (const width of [1440, 390]) test(`mixed HTML clipboard pastes multiline plain text into the rich-text selection at ${width}px`, async ({ page, context }, testInfo) => {
  await page.setViewportSize({ width, height: 844 });
  const requests: string[] = [];
  await page.route('https://never-fetch.invalid/**', route => { requests.push(route.request().url()); return route.abort(); });
  const dialog = await openComposer(page);
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(page.url()).origin });
  await page.bringToFront();
  await page.evaluate(() => navigator.clipboard.write([new ClipboardItem({
    'text/plain': new Blob(['First line\r\nSecond line\r\n\r\nFourth line'], { type: 'text/plain' }),
    'text/html': new Blob(['<strong>Ignored HTML</strong><img src="https://never-fetch.invalid/clipboard.png">'], { type: 'text/html' }),
  })]));
  const prompt = dialog.getByRole('textbox', { name: 'Message', exact: true });
  await expect(prompt).toHaveAttribute('contenteditable', 'true');
  await prompt.fill('Before REPLACE after');
  for (let offset = 0; offset < ' after'.length; offset++) await page.keyboard.press('ArrowLeft');
  for (let offset = 0; offset < 'REPLACE'.length; offset++) await page.keyboard.press('Shift+ArrowLeft');
  expect(await page.evaluate(() => document.getSelection()?.toString())).toBe('REPLACE');
  await prompt.evaluate(element => {
    window.addEventListener('paste', event => {
      if (!event.isTrusted || !event.clipboardData?.types.includes('text/html') || !event.clipboardData.types.includes('text/plain')) return;
      if (event.target instanceof Node && element.contains(event.target))
        element.setAttribute('data-test-paste-target', event.target === element ? 'root' : 'descendant');
    }, { capture: true, once: true });
  });
  await page.keyboard.press('ControlOrMeta+v');
  await expect(prompt).toHaveAttribute('data-test-paste-target', 'descendant');
  await expect(prompt).toHaveText(/Before First line.*Fourth line after/s);
  await expect(prompt.locator('strong, img')).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath(`multiline-paste-rich-text-${width}.png`), animations: 'disabled' });
  await expect(await openSource(dialog)).toHaveValue('Before First line\\\nSecond line\n\nFourth line after');
  await page.screenshot({ path: testInfo.outputPath(`multiline-paste-markdown-${width}.png`), animations: 'disabled' });
  expect(requests).toEqual([]);
});

test.describe('RC-09 native desktop zoom', () => {
  test.use({ nativeZoom: true });
  test('200% zoom preserves the draft, editor focus and reachable controls', async ({ page }, testInfo) => {
    await page.goto('/project/composer/jobs');
    await setNativeZoom(page, 2);
    await expect(page.getByRole('button', { name: 'Open navigation', exact: true })).toBeVisible();
    const dialog = await openCompose(page);
    const prompt = dialog.getByRole('textbox', { name: 'Message', exact: true });
    const text = 'A substantial prompt\n'.repeat(35);
    await prompt.fill(text);
    await openFormatting(dialog);
    for (const control of [dialog.getByRole('button', { name: 'Close composer', exact: true }), dialog.getByRole('combobox', { name: 'Recipient cell', exact: true }), formattingToggle(dialog), dialog.getByRole('button', { name: 'Markdown source', exact: true }), dialog.getByRole('button', { name: 'Attach files', exact: true }), dialog.getByRole('button', { name: 'Send', exact: true })]) {
      await control.focus(); await control.scrollIntoViewIfNeeded();
      await expect(control).toBeInViewport({ ratio: 1 });
    }
    await page.keyboard.press('Tab'); // Nonmodal Compose does not trap focus.
    await prompt.focus(); await prompt.press('ControlOrMeta+End');
    await expect.poll(() => prompt.evaluate(element => {
      const selection = getSelection()!, range = selection.getRangeAt(0).cloneRange();
      const node = selection.anchorNode!;
      if (node.nodeType === Node.TEXT_NODE && selection.anchorOffset > 0) range.setStart(node, selection.anchorOffset - 1);
      const caret = range.getBoundingClientRect();
      const anchor = node instanceof Element ? node : node.parentElement;
      const line = anchor?.closest('p');
      if (!line || !element.contains(line)) return false;
      const rect = caret.height ? caret : line.getBoundingClientRect();
      const body = document.querySelector('.inbox-compose-body')!.getBoundingClientRect();
      return rect.top >= body.top && rect.bottom <= body.bottom;
    })).toBe(true);
    await expect(prompt).toContainText('A substantial prompt');
    const layout = await page.evaluate(() => ({
      width: innerWidth, scrollWidth: document.documentElement.scrollWidth,
      outside: [...document.querySelectorAll('body *')].flatMap(el => {
        const r = el.getBoundingClientRect(), css = getComputedStyle(el);
        return r.width && (r.x < 0 || r.right > innerWidth) && css.visibility !== 'hidden'
          ? [{ tag: el.tagName, className: el.className, x: r.x, right: r.right, width: r.width }] : [];
      }),
    }));
    if (layout.scrollWidth > layout.width) await attachJSON(testInfo, `overflow-${layout.width}`, layout);
    expect(layout.scrollWidth, `Document overflow at ${layout.width}px`).toBeLessThanOrEqual(layout.width);
    await captureNativeZoom(page, testInfo.outputPath('composer-native-zoom-200.png'));
    await setNativeZoom(page, 1);
    await expect(prompt).toContainText('A substantial prompt');
  });
});

test('phone Composer Escape restores navigation focus after the drawer finishes closing', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 400 });
  await page.goto('/project/composer/jobs');
  const opener = page.getByRole('button', { name: 'Open navigation', exact: true });
  await opener.click();
  const drawer = page.getByRole('dialog', { name: 'Navigation', exact: true, includeHidden: true });
  const documentBody = page.locator('body');
  await expect(drawer).toBeVisible();
  await expect(documentBody).toHaveCSS('overflow-y', 'hidden');
  await drawer.getByRole('button', { name: 'New message', exact: true }).click();
  const composer = page.getByRole('region', { name: 'New message', exact: true });
  await expect(composer).toBeVisible();
  await expect(drawer).toBeHidden();
  await expect(documentBody).not.toHaveCSS('overflow-y', 'hidden');
  await expect(page.locator('.app-header')).toHaveAttribute('inert', '');
  const attach = composer.getByRole('button', { name: 'Attach files', exact: true });
  await attach.focus();
  await expect(attach).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(composer).toBeHidden();
  await expect(opener).toBeFocused();
});

test('closing immediately after editing restores the exact draft in Write', async ({ page }) => {
  const dialog = await openComposer(page);
  const prompt = dialog.getByRole('textbox', { name: 'Message', exact: true });
  const source = 'Keep this draft\n';
  await prompt.fill(source);
  await prompt.press('ControlOrMeta+End');
  await page.keyboard.insertText('and the last edit');
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await page.getByRole('link', { name: 'Drafts', exact: true }).click();
  await page.getByRole('list', { name: 'Drafts' }).getByRole('button', { name: /Keep this draft/ }).click();
  await expect(prompt).toContainText('Keep this draft');
  await expect(prompt).toContainText('and the last edit');
  await expect(formattingToggle(dialog)).toHaveAttribute('aria-expanded', 'false');
});

test('Chromium IME commits text that survives switching editor modes', async ({ page }) => {
  const dialog = await openComposer(page, true);
  const prompt = dialog.getByRole('textbox', { name: 'Message', exact: true });
  await prompt.focus();
  const session = await page.context().newCDPSession(page);
  await session.send('Input.imeSetComposition', { text: 'にほん', selectionStart: 3, selectionEnd: 3 });
  await session.send('Input.insertText', { text: '日本語' });
  await expect.poll(() => editorText(prompt)).toBe('日本語');
  await expect(await openSource(dialog)).toHaveValue('日本語');
  await openRichText(dialog);
  await expect.poll(() => editorText(prompt)).toBe('日本語');
  await session.detach();
});

test('a pending image blocks send but undo can restore its validated preview', async ({ page }) => {
  const dialog = await openComposer(page, true);
  await page.evaluate(() => {
    const arrayBuffer = Blob.prototype.arrayBuffer;
    let release!: () => void;
    const wait = new Promise<void>(resolve => { release = resolve; });
    Object.assign(window, { releaseImageValidation: () => { Blob.prototype.arrayBuffer = arrayBuffer; release(); } });
    Blob.prototype.arrayBuffer = async function () { await wait; return arrayBuffer.call(this); };
  });
  const prompt = dialog.getByRole('textbox', { name: 'Message', exact: true });
  await prompt.fill('Keep this note with an image');
  await prompt.press('End'); await prompt.press('Enter'); await prompt.press('Enter');
  await pasteImage(prompt);
  await expect(dialog.getByText('Checking pasted image…')).toBeVisible();
  await dialog.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(dialog.getByText(/Wait for pasted images to finish checking/)).toBeVisible();
  await dialog.getByRole('radio', { name: /^Undo\b/ }).click();
  await expect(prompt.getByRole('img', { name: 'diagram.png' })).toHaveCount(0);
  await page.evaluate(() => (window as unknown as { releaseImageValidation: () => void }).releaseImageValidation());
  await dialog.getByRole('radio', { name: /^Redo\b/ }).click();
  await expect(prompt.getByRole('img', { name: 'diagram.png' })).toBeVisible();
});
for (const source of ['---', '## ']) test(`formatting-only Markdown ${JSON.stringify(source)} does not send or change`, async ({ page }) => {
  const dialog = await openComposer(page);
  const prompt = dialog.getByRole('textbox', { name: 'Message', exact: true });
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  let submissions = 0;
  await page.route('**/api/projects/composer/jobs', route => {
    if (route.request().method() !== 'POST') return route.fallback();
    submissions++;
    return route.fulfill({ status: 503 });
  });
  await openFormatting(dialog);
  await (await openSource(dialog)).fill(source);
  await dialog.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(dialog.getByText('Enter a message with text or an image', { exact: true })).toBeVisible();
  expect(await editorText(prompt)).toBe(source);
  expect(submissions).toBe(0);
  expect(errors).toEqual([]);
});

test('batch raster paste replaces the selection in one undo step', async ({ page }) => {
  const dialog = await openComposer(page, true);
  const prompt = dialog.getByRole('textbox', { name: 'Message', exact: true });
  await prompt.fill('Replace this selection');
  await prompt.press('ControlOrMeta+a');
  await prompt.evaluate(element => {
    const canvas = document.createElement('canvas');
    const bytes = Uint8Array.from(atob(canvas.toDataURL().split(',')[1]), char => char.charCodeAt(0));
    const clipboardData = new DataTransfer();
    for (const name of ['first.png', 'second.png']) clipboardData.items.add(new File([bytes], name, { type: 'image/png' }));
    element.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }));
  });
  const first = prompt.getByRole('img', { name: 'first.png' });
  const second = prompt.getByRole('img', { name: 'second.png' });
  await expect(first).toBeVisible();
  await expect(second).toBeVisible();
  await dialog.getByRole('radio', { name: /^Undo\b/ }).click();
  await expect(first).toHaveCount(0);
  await expect(prompt).toHaveText('Replace this selection');
  await dialog.getByRole('radio', { name: /^Redo\b/ }).click();
  await expect(first).toBeVisible();
  await expect(second).toBeVisible();
});

for (const mime of ['image/png', 'image/jpeg', 'image/gif', 'image/webp']) test(`RC-23 ${mime} paste previews and submits its original bytes`, async ({ page }) => {
  const dialog = await openComposer(page, true);
  const prompt = dialog.getByRole('textbox', { name: 'Message', exact: true });
  await prompt.click();
  const original = Buffer.from(await prompt.evaluate((element, mime) => {
    const canvas = document.createElement('canvas'); canvas.width = 24; canvas.height = 10;
    canvas.getContext('2d')!.fillRect(0, 0, 24, 10);
    const encoded = mime === 'image/gif' ? 'R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7' : canvas.toDataURL(mime).split(',')[1];
    const bytes = Uint8Array.from(atob(encoded), c => c.charCodeAt(0));
    const transfer = new DataTransfer();
    transfer.items.add(new File([bytes], `sample.${mime.split('/')[1]}`, { type: mime }));
    element.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: transfer }));
    return Array.from(bytes);
  }, mime));
  const image = prompt.getByRole('img', { name: `sample.${mime.split('/')[1]}` });
  await expect(image).toBeVisible();
  expect(await image.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(true);
  let body: Buffer | undefined;
  await page.route('**/api/projects/composer/jobs', async route => {
    if (route.request().method() !== 'POST') return route.fallback();
    body = route.request().postDataBuffer()!;
    await route.fulfill({ status: 503, json: { error: 'Raster bytes inspected' } });
  });
  await dialog.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(submissionFailure(dialog)).toBeVisible();
  expect(body!.includes(original)).toBe(true);
  expect(body!.toString('utf8')).toContain(`Content-Type: ${mime}`);
});

for (const width of [1440, 390, 320]) test(`new messages start in rich text without a focus ring and switch to editable Markdown at ${width}px`, async ({ page }, testInfo) => {
  await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 });
  const dialog = await openComposer(page);
  const body = dialog.getByRole('textbox', { name: 'Message', exact: true });
  const toggle = formattingToggle(dialog);
  const mode = dialog.getByRole('button', { name: 'Markdown source', exact: true });
  const toolbar = dialog.getByRole('toolbar', { name: 'Text formatting' });
  await expect(body).toHaveAttribute('contenteditable', 'true');
  await expect(toggle).toHaveText('');
  await expect(mode).toHaveText('');
  await expect(mode).toBeVisible();
  await expect(toolbar).toBeHidden();
  await expectEditorFooter(dialog, dialog.getByRole('button', { name: 'Send', exact: true }));
  await expectEditorFooter(dialog,
    dialog.getByRole('button', { name: 'Attach files', exact: true }),
    dialog.getByRole('button', { name: 'Job settings', exact: true }));
  if (width <= 390) {
    for (const control of [toggle, mode]) {
      const box = await control.boundingBox();
      expect(box!.width).toBeGreaterThanOrEqual(44);
      expect(box!.height).toBeGreaterThanOrEqual(44);
    }
  }
  await openFormatting(dialog);
  await expect(toolbar.getByRole('radio', { name: 'Bold', exact: true })).toBeVisible();
  await page.mouse.move(0, 0);
  await page.screenshot({ path: testInfo.outputPath(`composer-${width}-formatting-expanded.png`), animations: 'disabled' });
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(toolbar).toBeHidden();
  await body.pressSequentially('Release notes');
  await expect(body).toBeFocused();
  expect(await body.evaluate(node => {
    const style = getComputedStyle(node);
    return [style.outlineStyle, style.boxShadow];
  })).toEqual(['none', 'none']);
  await expect(await openSource(dialog)).toHaveValue('Release notes');
  await expect(dialog.getByRole('button', { name: 'Rich text', exact: true })).toHaveText('');
  await expect(toggle).toBeDisabled();
  await expect(toolbar).toBeHidden();
  await body.fill('## Release notes\n\n**Ready for review**\n');
  await expect(body).toBeFocused();
  await page.screenshot({ path: testInfo.outputPath(`composer-${width}-markdown-source.png`), animations: 'disabled' });
  await openRichText(dialog);
  await expect(body.locator('h2')).toHaveText('Release notes');
  await expect(body.locator('strong, b')).toHaveText('Ready for review');
  await expect(body).toBeFocused();
  await page.screenshot({ path: testInfo.outputPath(`composer-${width}-rich-text-focused.png`), animations: 'disabled' });
});

for (const width of [1440, 390]) test(`inspecting Markdown preserves rich-text Undo and Redo at ${width}px`, async ({ page }, testInfo) => {
  await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 });
  const dialog = await openComposer(page, true);
  const message = dialog.getByRole('textbox', { name: 'Message', exact: true });
  const undo = dialog.getByRole('radio', { name: /^Undo\b/ });
  const redo = dialog.getByRole('radio', { name: /^Redo\b/ });
  await message.pressSequentially('Review the release notes');
  await expect(undo).toBeEnabled();

  const id = await message.getAttribute('id');
  await expect(await openSource(dialog)).toHaveValue('Review the release notes');
  await expect(message).toBeFocused();
  await expect(dialog.locator(`[id="${id}"]`)).toHaveCount(1);
  await expect(dialog.getByLabel('Message', { exact: true })).toHaveCount(1);
  await expect(undo).toHaveCount(0);

  await openRichText(dialog);
  await expect(message).toHaveText('Review the release notes');
  await expect(message).toBeFocused();
  await expect(undo).toBeEnabled({ timeout: 3000 });
  await page.screenshot({ path: testInfo.outputPath(`composer-${width}-undo-preserved.png`), animations: 'disabled' });

  await undo.click();
  await expect(message).toHaveText('');
  await expect(redo).toBeEnabled();
  await expect(await openSource(dialog)).toHaveValue('');
  await openRichText(dialog);
  await redo.click();
  await expect(message).toHaveText('Review the release notes');
});
