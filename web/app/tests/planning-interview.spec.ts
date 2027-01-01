import { expectEditorFooter } from './helpers/messageEditor';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { parseReviewV2 } from '../../shared/src/reviewV2';
import { authorizeV2, reviewV2BrowserFixture, v2Ids, v2Path } from './helpers/reviewV2';
import { jobIdentity } from './helpers/cells';

const presenter = JSON.parse(readFileSync(new URL('./fixtures/planning/presenter-form.json', import.meta.url), 'utf8'));
const deliveredSubjects = JSON.parse(readFileSync(new URL('./fixtures/planning/delivered-subjects.json', import.meta.url), 'utf8'));

const first = 'Who should see a routine retry?';
const second = 'Where should we put the retry details?';
const heading = (page: Page, name: string) => page.getByRole('heading', { name, exact: true });
const action = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const choice = (page: Page, label: string) => page.locator('.planning-interview .ask-practice-board__option').filter({ hasText: label });
const handle = (page: Page) => page.locator('.planning-interview .ask-practice-board__handle');
const launch = (page: Page) => page.getByRole('button', { name: 'Open questions' });
const questionsDialog = (page: Page) => page.getByRole('dialog', { name: 'Planning questions' });
const other = (page: Page) => questionsDialog(page).getByRole('textbox', { name: 'Your answer', exact: true });

async function expectFullScreenQuestions(page: Page) {
  const size = page.viewportSize()!;
  await expect.poll(() => questionsDialog(page).locator('.ant-modal-content').boundingBox()).toEqual({ x: 0, y: 0, ...size });
  const body = questionsDialog(page).locator('.ant-modal-body');
  await expect.poll(() => body.evaluate(element => element.getBoundingClientRect().bottom)).toBeGreaterThanOrEqual(size.height - 24);
  await expect.poll(() => body.evaluate(element => element.scrollHeight - element.clientHeight)).toBeLessThanOrEqual(1);
}

async function setup(page: Page, baseURL: string, width: number, mode = 'planning', responseSchema?: object) {
  await authorizeV2(page, baseURL);
  await page.addInitScript(() => {
    const draftWrites: [string, unknown][] = [];
    const set = Map.prototype.set;
    Map.prototype.set = function (key, value) {
      if (key === 'settings' || key === 'planning-step') draftWrites.push([key, value]);
      return set.call(this, key, value);
    };
    type EventHandler = (event: { data: string }) => void;
    const sources = new Set<Map<string, EventHandler>>();
    Object.assign(window, {
      planningDraftWrites: draftWrites,
      EventSource: class {
        readyState = 1;
        listeners = new Map<string, EventHandler>();
        constructor() { sources.add(this.listeners); }
        addEventListener(name: string, callback: EventHandler) { this.listeners.set(name, callback); }
        removeEventListener(name: string) { this.listeners.delete(name); }
        close() { sources.delete(this.listeners); }
      },
      planningTestInput(input?: unknown) {
        for (const listeners of sources) listeners.get('inputs_changed')?.({ data: JSON.stringify({ inputs: input ? [input] : [] }) });
      },
    });
  });
  await page.setViewportSize({ width, height: 900 });
  const fixture = await reviewV2BrowserFixture(page, true, responseSchema);
  const plan = parseReviewV2(presenter.request);
  if (mode !== 'ordinary') fixture.state.request = { ...fixture.state.request, title: plan.title,
    question: plan.question, directions: structuredClone(plan.directions), feedback: plan.feedback,
    settings: structuredClone(plan.settings) };
  if (mode === 'broken') fixture.state.request.settings!.pop();
  await page.route('**/api/projects/v2/jobs?*', route => route.fulfill({ json: { jobs: [{
    ...jobIdentity, tenant_id: 'v2', job_id: 'one', status: 'ACTIVE', store: 'ACTIVE', title: 'Planning questions',
  }] } }));
  return fixture;
}

async function announce(page: Page, requestID?: string) {
  await page.evaluate(input => {
    (window as Window & { planningTestInput?: (value?: unknown) => void }).planningTestInput?.(input);
  }, requestID ? { ...jobIdentity, id: 'one', request_id: requestID, client_payload_revision: 2 } : undefined);
}

async function capture(page: Page, name: string) {
  const directory = process.env.CORTEX_PLANNING_CAPTURE;
  if (directory) await page.screenshot({ path: `${directory}/${name}`, animations: 'disabled' });
}

async function skipToSummary(page: Page) {
  for (const question of [first, second]) {
    await expect(heading(page, question)).toBeVisible();
    await action(page, 'Skip').click();
  }
  await expect(heading(page, 'Review your answers')).toBeFocused();
}

async function center(locator: Locator) {
  await locator.scrollIntoViewIfNeeded();
  const box = (await locator.boundingBox())!;
  return { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) };
}

async function draftWrites(page: Page) {
  return page.evaluate(() => (window as Window & { planningDraftWrites?: [string, unknown][] }).planningDraftWrites);
}

async function arrow(target: Locator, init: KeyboardEventInit = {}, appearance?: 'transparent' | 'disabled') {
  return target.evaluate((node, { init, appearance }) => {
    const control = node as HTMLElement;
    control.focus();
    if (appearance === 'transparent') control.style.opacity = '0';
    if (appearance === 'disabled') (control as HTMLButtonElement).disabled = true;
    const prevented = !control.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', ...init, bubbles: true, cancelable: true }));
    if (appearance === 'transparent') control.style.removeProperty('opacity');
    if (appearance === 'disabled') (control as HTMLButtonElement).disabled = false;
    return prevented;
  }, { init, appearance });
}

test('ignored arrows are not consumed and neither write drafts nor advance', async ({ page, baseURL }) => {
  const { state } = await setup(page, baseURL!, 801);
  await page.goto(v2Path);
  await launch(page).click();
  await expect(handle(page)).toBeFocused();
  const boardChoice = choice(page, 'Everyone');
  const before = await draftWrites(page);
  expect(await arrow(page.locator('body'))).toBe(false);
  expect(await arrow(action(page, 'Skip'))).toBe(false);
  expect(await arrow(action(page, 'Back'))).toBe(false);
  expect(await arrow(action(page, 'Forward'))).toBe(false);
  expect(await arrow(heading(page, first))).toBe(false);
  for (const init of [{ shiftKey: true }, { altKey: true }, { ctrlKey: true }, { metaKey: true }, { repeat: true },
    { isComposing: true }, { key: 'ArrowUp' }]) expect(await arrow(boardChoice, init)).toBe(false);
  expect(await arrow(boardChoice, {}, 'disabled')).toBe(false);
  expect(await arrow(handle(page), {}, 'transparent')).toBe(false);
  await page.setViewportSize({ width: 800, height: 900 });
  await expect(handle(page)).toBeHidden();
  expect(await arrow(handle(page))).toBe(false);
  expect(await draftWrites(page)).toEqual(before);
  await expect(heading(page, first)).toBeVisible();
  await expect(page.getByText('Question 1 of 2')).toBeVisible();

  await boardChoice.evaluate(control => {
    const dialog = document.createElement('dialog');
    dialog.id = 'unrelated-dialog';
    const outside = control.cloneNode(true) as HTMLButtonElement;
    outside.id = 'unrelated-option';
    dialog.append(outside);
    document.body.append(dialog);
    dialog.show();
  });
  expect(await arrow(page.locator('#unrelated-option'))).toBe(false);
  expect(await draftWrites(page)).toEqual(before);
  expect(await arrow(boardChoice)).toBe(true);
  await expect(choice(page, 'Both places')).toBeFocused();
  expect((await draftWrites(page))?.slice(before?.length)).toEqual([['settings', { q0: '1' }], ['planning-step', 1]]);
  await page.locator('#unrelated-dialog').evaluate(dialog => dialog.remove());
  await choice(page, 'Other').click();
  await choice(page, 'Let me type').click();
  await other(page).fill('Keep this exactly');
  await expect(action(page, 'Forward')).toBeDisabled();
  const withText = await draftWrites(page);
  expect(await arrow(other(page), { key: 'ArrowLeft' })).toBe(false);
  expect(await arrow(action(page, 'Forward'))).toBe(false);
  expect(await arrow(other(page), { key: 'Enter', isComposing: true })).toBe(false);
  expect(await arrow(other(page), { key: 'Enter', repeat: true })).toBe(false);
  expect(await draftWrites(page)).toEqual(withText);
  await expect(other(page)).toHaveValue('Keep this exactly');
  await expect(page.getByText('Question 2 of 2')).toBeVisible();
  expect(state.submits).toHaveLength(0);
});

test('short, diagonal, unavailable and cancelled desktop drags do not advance', async ({ page, baseURL }) => {
  const { state } = await setup(page, baseURL!, 1280);
  await page.goto(v2Path);
  await launch(page).click();
  await expect(handle(page)).toBeFocused();
  const board = page.locator('.planning-interview .ask-practice-board');
  const surface = handle(page);
  const start = await center(surface);
  const before = await draftWrites(page);
  for (const [dx, dy, stop] of [[22, 0, 'up'], [75, 75, 'up'], [0, -85, 'up'], [80, 0, 'cancel'], [80, 0, 'lost']] as const) {
    await surface.evaluate(node => {
      node.addEventListener('pointerdown', event => {
        (node as HTMLElement).dataset.testPointer = String((event as PointerEvent).pointerId);
      }, { once: true });
    });
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(start.x + dx, start.y + dy, { steps: 5 });
    if (stop !== 'up') await surface.evaluate((node, stop) => {
      const pointerId = Number((node as HTMLElement).dataset.testPointer);
      if (!node.hasPointerCapture(pointerId)) throw new Error('Gesture did not capture the pointer');
      if (stop === 'cancel') node.dispatchEvent(new PointerEvent('pointercancel', { pointerId, bubbles: true }));
      else node.releasePointerCapture(pointerId);
    }, stop);
    if (stop === 'lost') await page.mouse.move(start.x + dx + 1, start.y + dy);
    await page.mouse.up();
    await board.evaluate(async node => { await Promise.allSettled(node.getAnimations({ subtree: true }).map(animation => animation.finished)); });
    await expect(heading(page, first), `drag by ${dx}, ${dy} ending in ${stop}`).toBeVisible();
    expect(await draftWrites(page)).toEqual(before);
    expect(state.submits).toHaveLength(0);
  }
  await expect(action(page, 'Forward')).toBeDisabled();
  expect(await arrow(handle(page), { key: 'ArrowLeft' })).toBe(true);
  await expect(handle(page)).toBeFocused();
  await action(page, 'Back').click();
  await expect(choice(page, 'Everyone')).toHaveAttribute('aria-pressed', 'true');
  await choice(page, 'Everyone').press('Space');
  await expect(handle(page)).toBeFocused();
  await action(page, 'Back').click();
  await choice(page, 'Only the owner').click();
  await expect(heading(page, second)).toBeFocused();
  await choice(page, 'Both places').click();
  await expect(heading(page, 'Review your answers')).toBeFocused();
  await expect(page.locator('.planning-interview-summary')).toContainText('Only the owner');
  await expect(page.locator('.planning-interview-summary')).toContainText('Both places');
  expect(state.submits).toHaveLength(0);
});

test('desktop Thread drags the real Ask board and sends one native answer only after the summary', async ({ page, baseURL }) => {
  const { state } = await setup(page, baseURL!, 1280);
  await page.setViewportSize({ width: 1280, height: 1024 });
  await page.goto('/project/v2/jobs?inbox=reviews');
  await page.getByRole('list', { name: 'Jobs' }).getByRole('link', { name: /platform:/ }).click();
  await expect(heading(page, first)).toHaveCount(0);
  await expect(page.getByRole('article', { name: 'Rendered document' })).toBeVisible();
  await launch(page).click();
  await expect(questionsDialog(page)).toBeVisible();
  await expect(handle(page)).toBeFocused();
  await expect(action(page, 'Forward')).toBeDisabled();
  await action(page, 'Forward').scrollIntoViewIfNeeded();
  const start = await center(handle(page));
  expect((await center(choice(page, 'Everyone'))).x).toBeLessThan(start.x);
  await expect(page.locator('.planning-interview .card-top')).toBeHidden();
  await expect(page.locator('.planning-interview .change-context')).toBeHidden();
  await expect(page.getByRole('link', { name: 'Why this question?' })).toHaveCount(0);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x - 80, start.y, { steps: 8 });
  await expect(page.getByText('Release to choose: Everyone')).toBeVisible();
  await expect(heading(page, first)).toBeVisible();
  await capture(page, 'planning-board-desktop.png');
  await page.mouse.up();
  await expect(heading(page, second)).toBeFocused();
  await action(page, 'Back').press('Enter');
  await expect(choice(page, 'Everyone')).toHaveAttribute('aria-pressed', 'true');
  await action(page, 'Forward').press('Space');
  await handle(page).focus();
  await page.keyboard.press('ArrowDown');
  await expect(choice(page, 'Let me type')).toBeVisible();
  await page.keyboard.press('ArrowRight');
  await expect(other(page)).toBeFocused();
  const note = '  Mention the incident number.\nKeep the spacing.  ';
  await other(page).fill(note);
  await page.keyboard.press('Control+Enter');
  await expect(other(page)).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(questionsDialog(page)).toBeHidden();
  await expect(launch(page)).toBeFocused();
  await launch(page).click();
  await expect(other(page)).toBeFocused();
  await expect(other(page)).toHaveValue(note);
  await other(page).press('Enter');
  await expect(heading(page, 'Review your answers')).toBeFocused();
  await action(page, 'Back').click();
  await expect(choice(page, 'Other')).toHaveAttribute('aria-pressed', 'true');
  await action(page, 'Forward').click();
  await expect(heading(page, 'Review your answers')).toBeFocused();
  const comment = page.getByRole('textbox', { name: 'Comment (optional)' });
  await expect(comment).toHaveAttribute('contenteditable', 'true');
  const commentLabel = questionsDialog(page).locator('label').filter({ hasText: 'Comment (optional)' });
  await commentLabel.click();
  await expect(comment).toBeFocused();
  await expect(questionsDialog(page).getByRole('button', { name: 'Markdown source' })).toHaveText('');
  await expectEditorFooter(questionsDialog(page), action(page, 'Send my answers'));
  await questionsDialog(page).getByRole('button', { name: 'Formatting options' }).click();
  await expect(questionsDialog(page).getByRole('toolbar', { name: 'Text formatting' })).toBeVisible();
  await capture(page, 'planning-feedback-icons-desktop.png');
  await questionsDialog(page).getByRole('button', { name: 'Markdown source' }).click();
  await action(page, 'Back').focus();
  await commentLabel.click();
  await expect(comment).toBeFocused();
  await comment.fill('  A note for planning.  ');
  expect(state.submits).toHaveLength(0);
  await action(page, 'Send my answers').dblclick();
  await expect.poll(() => state.submits.length).toBe(1);
  expect(state.submits[0]).toMatchObject({ request_id: 'native-one', response: {
    direction: 'send', feedback: '  A note for planning.  ', attachments: [], settings: { q0: '0', q1: 'other', other1: '  Mention the incident number.\nKeep the spacing.  ' },
  } });
  expect(state.submits[0].response.settings).toEqual({ q0: '0', q1: 'other', other1: '  Mention the incident number.\nKeep the spacing.  ' });
  expect(state.output?.receipt.submission_id).toBe(state.submits[0].submission_id);
});

test('the three native Other reasons use the issued answer fields', async ({ page, baseURL }) => {
  const { state } = await setup(page, baseURL!, 1280, 'planning', presenter.response_schema);
  await page.goto(v2Path);
  await launch(page).click();
  await expect(handle(page)).toBeFocused();
  const reasons = ['This doesn’t make sense', 'An option is missing', 'Don’t care'];
  const before = await draftWrites(page);
  await page.keyboard.press('ArrowDown');
  for (const reason of [...reasons, 'Let me type']) await expect(choice(page, reason)).toBeVisible();
  expect(await draftWrites(page)).toEqual(before);
  await page.keyboard.press('ArrowLeft');
  await expect(heading(page, second)).toBeVisible();
  await expect(handle(page)).toBeFocused();
  await action(page, 'Back').click();
  await choice(page, 'Other').click();
  await expect(choice(page, reasons[0])).toHaveAttribute('aria-pressed', 'true');
  await choice(page, reasons[1]).click();
  await choice(page, 'Other').click();
  await choice(page, reasons[2]).click();
  await expect(heading(page, 'Review your answers')).toBeVisible();
  await expect(questionsDialog(page).locator('dd')).toHaveText(reasons.slice(1));
  expect(state.submits).toHaveLength(0);
  await action(page, 'Send my answers').click();
  await expect.poll(() => state.submits.length).toBe(1);
  expect(state.submits[0].response.settings).toEqual({ q0: 'other', other0: reasons[1], q1: 'other', other1: reasons[2] });
});

test.describe('compact review', () => {
  test.use({ hasTouch: true, isMobile: true });
  test('a real phone edge pull advances once on release', async ({ page, baseURL }) => {
    const { state } = await setup(page, baseURL!, 390);
    await page.goto(v2Path);
    await launch(page).tap();
    await expect(choice(page, 'Everyone')).toBeFocused();
    await expect(handle(page)).toBeHidden();
    const start = await center(choice(page, 'Only the owner'));
    await capture(page, 'planning-board-mobile.png');
    const before = await draftWrites(page);
    const touch = await page.context().newCDPSession(page);
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [start] });
    for (const dx of [15, 40, 70, 95]) {
      await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: start.x + dx, y: start.y }] });
    }
    await expect(page.getByText('Release to choose: Only the owner')).toBeVisible();
    expect(await draftWrites(page)).toEqual(before);
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await touch.detach();
    await expect(heading(page, second)).toBeFocused();
    expect((await draftWrites(page))?.slice(before?.length)).toEqual([['settings', { q0: '1' }], ['planning-step', 1]]);
    expect(state.submits).toHaveLength(0);
  });

  test('mobile keeps the modal draft across close, reopen and resize', async ({ page, baseURL }) => {
    const { state } = await setup(page, baseURL!, 390);
    const longLabel = 'Both places — include enough retry details to investigate without copying the entire incident report';
    state.request.settings![2].choices![3].label = longLabel;
    await page.goto(v2Path);
    await expect(launch(page)).toBeVisible();
    await expect(heading(page, first)).toHaveCount(0);
    await launch(page).scrollIntoViewIfNeeded();
    await capture(page, 'planning-board-mobile-launch.png');
    await launch(page).tap();
    await expect(questionsDialog(page)).toBeVisible();
    await expect(choice(page, 'Everyone')).toBeFocused();
    await expect(handle(page)).toBeHidden();
    await choice(page, 'Only the owner').tap();
    await expect(heading(page, second)).toBeFocused();
    await expect(choice(page, longLabel)).toBeVisible();
    await choice(page, 'Other').tap();
    await choice(page, 'Let me type').tap();
    await expect(other(page)).toBeFocused();
    await other(page).fill('Send notes with the incident.');
    await questionsDialog(page).getByRole('button', { name: 'Close', exact: true }).tap();
    await expect(questionsDialog(page)).toBeHidden();
    await expect(launch(page)).toBeFocused();
    await page.setViewportSize({ width: 820, height: 900 });
    await launch(page).tap();
    await expect(other(page)).toHaveValue('Send notes with the incident.');
    await page.setViewportSize({ width: 320, height: 600 });
    await expect(other(page)).toHaveValue('Send notes with the incident.');
    await page.setViewportSize({ width: 320, height: 320 });
    await expectFullScreenQuestions(page);
    await expect.poll(() => questionsDialog(page).locator('.planning-interview-board')
      .evaluate(board => board.scrollHeight - board.clientHeight)).toBeLessThanOrEqual(1);
    await expect(action(page, 'OK')).toBeInViewport({ ratio: 1 });
    await other(page).press('Enter');
    await expect(other(page)).toHaveValue('Send notes with the incident.\n');
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
    await action(page, 'OK').tap();
    await expect(heading(page, 'Review your answers')).toBeVisible();
    await expect(action(page, 'Send my answers')).toBeInViewport({ ratio: 1 });
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.getByRole('textbox', { name: 'Comment (optional)' })).toHaveAttribute('contenteditable', 'true');
    await expectEditorFooter(questionsDialog(page), action(page, 'Send my answers'));
    const toggle = questionsDialog(page).getByRole('button', { name: 'Formatting options' });
    await toggle.tap();
    await expect(questionsDialog(page).getByRole('toolbar', { name: 'Text formatting' })).toBeVisible();
    await capture(page, 'planning-feedback-icons-mobile.png');
    await toggle.tap();
    await page.setViewportSize({ width: 320, height: 844 });
    await expectEditorFooter(questionsDialog(page), action(page, 'Send my answers'));
    for (const button of [toggle, questionsDialog(page).getByRole('button', { name: 'Markdown source', exact: true })]) {
      const box = (await button.boundingBox())!;
      expect(box.width).toBeGreaterThanOrEqual(44);
      expect(box.height).toBeGreaterThanOrEqual(44);
    }
    await capture(page, 'planning-feedback-icons-320.png');
    await action(page, 'Send my answers').tap();
    await expect(questionsDialog(page)).toBeHidden();
    expect(state.submits).toHaveLength(1);
    expect(state.submits[0].response).toEqual({ direction: 'send', feedback: '', settings: { q0: '1', q1: 'other', other1: 'Send notes with the incident.\n' }, attachments: [] });
  });
});

for (const [width, mode] of [[1280, 'ordinary'], [390, 'broken']] as const) {
  test(`unsupported ${mode} form remains editable at ${width}px`, async ({ page, baseURL }) => {
    const { state } = await setup(page, baseURL!, width, mode);
    await page.goto(v2Path);
    await expect(action(page, 'Review settings')).toBeEnabled();
    await expect(launch(page)).toHaveCount(0);
    await expect(heading(page, first)).toHaveCount(0);
    await action(page, mode === 'ordinary' ? state.request.directions[0].label : 'Send my answers').click();
    await expect(page.getByRole('region', { name: 'Response composer' })).toBeVisible();
  });
}

for (const width of [1280, 390]) {
  test(`standard settings remain available when the card cannot load at ${width}px`, async ({ page, baseURL }) => {
    const { state } = await setup(page, baseURL!, width);
    await page.route(/\/src\/components\/PlanningInterview\.tsx(?:\?.*)?$/, route => route.abort());
    await page.goto(v2Path);
    await launch(page).click();
    await expect(page.getByText(/Question card unavailable/)).toBeVisible();
    await action(page, 'Review settings').click();
    const settings = page.getByRole('dialog', { name: 'Review settings' });
    await expect(settings).toContainText(first);
    await settings.getByLabel(first, { exact: true }).selectOption({ label: 'Everyone' });
    await settings.getByRole('button', { name: 'Done' }).click();
    await action(page, 'Send my answers').click();
    await page.getByRole('textbox', { name: 'Comment (optional)' }).fill('Fallback works.');
    await action(page, 'Send · Send my answers').click();
    await expect.poll(() => state.submits.length).toBe(1);
    expect(state.submits[0].response).toEqual({ direction: 'send', feedback: 'Fallback works.', settings: { q0: '0' }, attachments: [] });
  });
}

test('direct focused links never edit a replacement native request', async ({ page, baseURL }) => {
  const { state } = await setup(page, baseURL!, 390);
  const direct = `/project/v2/jobs/one/reviews/${encodeURIComponent(state.request.review_id)}/questions/native-one`;
  await page.goto(direct);
  await skipToSummary(page);
  state.native = 'native-two';
  await announce(page, state.native);
  await expect(page.getByText(/These questions are no longer open/)).toBeVisible();
  await expect(action(page, 'Send my answers')).toHaveCount(0);
  expect(state.submits).toHaveLength(0);
  await page.reload();
  await expect(page.getByText(/These questions are no longer open/)).toBeVisible();
  await expect(heading(page, first)).toHaveCount(0);
  await page.getByRole('link', { name: 'Back to review' }).click();
  await expect(launch(page)).toBeVisible();
  await launch(page).click();
  await expect(questionsDialog(page).getByRole('heading', { name: first })).toBeVisible();
});

test('a focused review stops a gesture when the live request is replaced', async ({ page, baseURL }) => {
  const { state } = await setup(page, baseURL!, 1280);
  await page.goto(`/project/v2/jobs/one/reviews/${encodeURIComponent(state.request.review_id)}/questions/native-one`);
  const start = await center(handle(page));
  const before = await draftWrites(page);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x - 80, start.y, { steps: 5 });
  await expect(page.getByText('Release to choose: Everyone')).toBeVisible();
  expect(await draftWrites(page)).toEqual(before);
  state.native = 'native-two';
  await announce(page, 'native-two');
  await expect(page.getByText(/These questions are no longer open/)).toBeVisible();
  const stale = await draftWrites(page);
  expect(stale?.slice(before?.length).every(([field, value]) => field === 'settings' && Object.keys(value as object).length === 0)).toBe(true);
  await page.mouse.up();
  await expect(heading(page, second)).toHaveCount(0);
  expect(await draftWrites(page)).toEqual(stale);
  expect(state.submits).toHaveLength(0);
});

test('a focused link cannot send after access to the live request is revoked', async ({ page, baseURL }) => {
  const { state } = await setup(page, baseURL!, 390);
  await page.goto(`/project/v2/jobs/one/reviews/${encodeURIComponent(state.request.review_id)}/questions/native-one`);
  await skipToSummary(page);
  await page.route('**/user-inputs/one', route => route.fulfill({ status: 403, json: { error: 'Access revoked' } }));
  state.pending = false;
  await announce(page);
  await expect(action(page, 'Send my answers')).toHaveCount(0);
  await expect(page.getByRole('status').filter({ hasText: /unavailable|no longer open/i })).toBeVisible();
  expect(state.submits).toHaveLength(0);
});

test('retry keeps the submission ID and reconciles a dropped acknowledgement', async ({ page, baseURL }) => {
  const { state } = await setup(page, baseURL!, 390);
  await page.route('**/reviews/one/respond', async route => {
    const submitted = JSON.parse(route.request().postData()!.match(/name="submission"\r\n\r\n([^\r]*)/)![1]);
    state.submits.push(submitted);
    if (state.submits.length === 1) return route.abort();
    state.output = { response: submitted.response, receipt: { request_id: submitted.request_id, submission_id: submitted.submission_id } };
    state.pending = false;
    await announce(page);
    return route.abort();
  });
  await page.goto(`/project/v2/jobs/one/reviews/${encodeURIComponent(state.request.review_id)}/questions/native-one`);
  await skipToSummary(page);
  const comment = page.getByRole('textbox', { name: 'Comment (optional)' });
  await comment.fill('Keep the draft across a disconnect.');
  await action(page, 'Send my answers').click();
  await expect(page.getByText(/Check the refreshed request before retrying/)).toBeVisible();
  await expect(comment).toHaveText('Keep the draft across a disconnect.');
  await action(page, 'Send my answers').click();
  await expect(page.getByText('Response sent', { exact: true })).toBeVisible();
  await expect(action(page, 'Send my answers')).toHaveCount(0);
  expect(state.submits).toHaveLength(2);
  expect(state.submits[1]).toEqual(state.submits[0]);
});

test('a concurrent answer wins and the late submit cannot answer its replacement', async ({ page, baseURL }) => {
  const { state } = await setup(page, baseURL!, 390);
  await page.route('**/reviews/one/respond', async route => {
    const submitted = JSON.parse(route.request().postData()!.match(/name="submission"\r\n\r\n([^\r]*)/)![1]);
    state.submits.push(submitted);
    state.native = 'native-two';
    await announce(page, state.native);
    return route.fulfill({ status: 409, json: { error: 'This request has already been answered' } });
  });
  await page.goto(`/project/v2/jobs/one/reviews/${encodeURIComponent(state.request.review_id)}/questions/native-one`);
  await skipToSummary(page);
  await action(page, 'Send my answers').click();
  await expect(page.getByText(/These questions are no longer open/)).toBeVisible();
  await expect(action(page, 'Send my answers')).toHaveCount(0);
  expect(state.submits.map(submit => submit.request_id)).toEqual(['native-one']);
});

const askMeExample = parseReviewV2(JSON.parse(readFileSync(new URL('./fixtures/planning/askme-review-example.json', import.meta.url), 'utf8')));
const adaptive5Forms = (['original', 'updated'] as const).map(variant => ({
  variant,
  form: JSON.parse(readFileSync(new URL(`./fixtures/planning/adaptive5-${variant}-form.json`, import.meta.url), 'utf8')),
  direction: variant === 'original' ? 'submit' : 'send',
}));

for (const { variant, form, direction } of adaptive5Forms) {
  test(`Adaptive5 ${variant} form can submit before the last question`, async ({ page, baseURL }) => {
    const partial = variant === 'updated';
    const { state } = await setup(page, baseURL!, partial ? 320 : 1280, 'ordinary', form.response_schema);
    await page.setViewportSize(partial ? { width: 320, height: 600 } : { width: 1280, height: 700 });
    const review = state.request = parseReviewV2(form.request);
    await page.route('**/stored-document?*', route => route.fulfill({ contentType: 'text/markdown', body: '# Plan fixture' }));
    await page.goto(`/project/v2/jobs/one/story?review_id=${review.review_id}`);
    await launch(page).click();
    await expect(heading(page, review.settings![0].label)).toBeVisible();
    await expectFullScreenQuestions(page);
    await expect.poll(() => questionsDialog(page).locator('.planning-interview-board')
      .evaluate(board => board.scrollHeight - board.clientHeight)).toBeLessThanOrEqual(1);
    for (const option of await questionsDialog(page).locator('.ask-practice-board__option:visible').all()) {
      await expect(option).toBeInViewport({ ratio: 0.99 });
    }
    await expect(action(page, 'Review and send')).toBeInViewport({ ratio: 1 });
    const firstChoice = review.settings![0].choices![1].label;
    if (partial) await choice(page, firstChoice).click();
    const unfinishedQuestion = review.settings![partial ? 2 : 0].label;
    await expect(heading(page, unfinishedQuestion)).toBeVisible();

    await action(page, 'Review and send').click();
    await expect(heading(page, 'Review your answers')).toBeFocused();
    await expectFullScreenQuestions(page);
    await expect(action(page, 'Send my answers')).toBeInViewport({ ratio: 1 });
    if (partial) {
      await expect(questionsDialog(page).locator('dd')).toHaveText([firstChoice]);
      await action(page, 'Back').click();
      await expect(heading(page, unfinishedQuestion)).toBeFocused();
      await action(page, 'Review and send').click();
    } else {
      await expect(questionsDialog(page).getByText('No answers selected.')).toBeVisible();
    }
    const feedback = partial ? 'Please proceed with these answers.' : '';
    if (partial) await questionsDialog(page).getByRole('textbox', { name: 'Comment (optional)' }).fill(feedback);
    expect(state.submits).toHaveLength(0);
    const response = page.waitForResponse('**/reviews/one/respond');
    await action(page, 'Send my answers').click();
    const reply = await response;
    expect(reply.ok(), await reply.text()).toBe(true);
    expect(state.submits).toHaveLength(1);
    expect(state.submits[0].response).toEqual({ direction, feedback, attachments: [], settings: partial ? { q0: '0' } : {} });
  });

  test(`Adaptive5 ${variant} form links its documents and submits its declared action`, async ({ page, baseURL }, testInfo) => {
    const { state } = await setup(page, baseURL!, variant === 'original' ? 1280 : 390, 'ordinary', form.response_schema);
    const review = state.request = parseReviewV2(form.request);
    const question = (index: number) => review.settings![2 * index].label;
    const producer = review.documents['plan/index.md'].stored.key.jobId;
    const files = new Map([
      ['plan/index.md', 'Plan preview fixture'],
      ['plan/contract.md', 'Contract notes preview fixture'],
    ]);
    const storedReads: string[] = [];
    await page.route(`**/jobs/${producer}/stored-document?*`, route => {
      const name = new URL(route.request().url()).searchParams.get('name') ?? '';
      storedReads.push(name);
      const content = files.get(name);
      return content ? route.fulfill({ contentType: 'text/markdown', body: `# ${content}` }) : route.fulfill({ status: 404 });
    });

    const thread = `/project/v2/jobs/one/story?inbox=reviews&review_id=${review.review_id}`;
    const supporting = page.getByRole('navigation', { name: 'Review attachments' });
    const attachment = (id: string) => supporting.getByRole('button', { name: id, exact: true });
    const dialog = page.getByRole('dialog');
    const message = page.getByRole('region', { name: 'Review message' });
    await page.goto(thread);
    await expect(message).toContainText('Wrote the plan and contract notes.');
    await expect(heading(page, question(0))).toHaveCount(0);
    await expect(attachment('plan/index.md')).toBeVisible();
    await expect(attachment('plan/contract.md')).toBeVisible();
    await expect(dialog).toBeHidden();
    expect(storedReads).toEqual([]);
    await page.screenshot({ path: testInfo.outputPath(`${variant}-inline-attachments.png`), animations: 'disabled' });
    await launch(page).click();
    await expect(heading(page, question(0))).toBeInViewport();
    await page.screenshot({ path: testInfo.outputPath(`${variant}-first-question.png`), animations: 'disabled' });
    if (variant === 'updated') {
      await expect(action(page, 'Skip')).toBeInViewport();
      await expect(action(page, 'Review and send')).toBeInViewport();
      await page.locator('.planning-interview').scrollIntoViewIfNeeded();
      await page.screenshot({ path: testInfo.outputPath('updated-mobile-choices.png'), animations: 'disabled' });
    }

    await page.goto(`${thread}&document_id=plan%2Fcontract.md`);
    await expect(dialog.getByRole('heading', { name: 'Contract notes preview fixture' })).toBeVisible();
    expect(new Set(storedReads)).toEqual(new Set(['plan/contract.md']));
    await dialog.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect(attachment('plan/contract.md')).toBeVisible();
    expect(new URL(page.url()).searchParams.has('document_id')).toBe(false);
    expect(new Set(storedReads)).toEqual(new Set(['plan/contract.md']));
    await launch(page).click();

    await choice(page, review.settings![0].choices![1].label).click();
    await expect(heading(page, question(1))).toBeFocused();
    await questionsDialog(page).getByRole('button', { name: 'Close', exact: true }).click();
    await expect(questionsDialog(page)).toBeHidden();
    const interviewURL = page.url();
    const planLink = message.getByRole('link', { name: 'plan', exact: true });
    expect(new URL((await planLink.getAttribute('href'))!, interviewURL).searchParams.get('document_id')).toBe('plan/index.md');
    for (const modifier of ['ctrlKey', 'metaKey']) {
      expect(await planLink.evaluate((link, key) => {
        const click = new MouseEvent('click', { bubbles: true, cancelable: true, [key]: true });
        let intercepted: boolean | undefined;
        document.addEventListener('click', event => {
          intercepted = event.defaultPrevented;
          event.preventDefault();
        }, { once: true });
        link.dispatchEvent(click);
        return intercepted;
      }, modifier)).toBe(false);
    }
    await expect(page).toHaveURL(interviewURL);
    await expect(dialog).toBeHidden();
    for (const { name, id, exit, fromButton } of [
      { name: 'plan', id: 'plan/index.md', exit: 'close' },
      { name: 'contract notes', id: 'plan/contract.md', exit: 'close' },
      { name: 'plan', id: 'plan/index.md', exit: 'back' },
      { name: 'contract notes', id: 'plan/contract.md', exit: 'back' },
      { id: 'plan/index.md', exit: 'close', fromButton: true },
      { id: 'plan/contract.md', exit: 'back', fromButton: true },
    ]) {
      storedReads.length = 0;
      const opener = fromButton ? attachment(id) : message.getByRole('link', { name, exact: true });
      if (!fromButton && exit === 'close') await opener.press('Enter');
      else await opener.click();
      await expect.poll(() => new URL(page.url()).searchParams.get('document_id')).toBe(id);
      const preview = dialog.getByRole('heading', { name: files.get(id)!, exact: true });
      await expect(preview).toBeVisible();
      expect(new Set(storedReads)).toEqual(new Set([id]));
      if (fromButton) {
        const file = id === 'plan/index.md' ? 'plan' : 'contract';
        await expect(dialog).not.toHaveClass(/ant-zoom/);
        await expect(dialog).toHaveCSS('opacity', '1');
        await page.screenshot({ path: testInfo.outputPath(`${variant}-${file}-preview.png`), animations: 'disabled' });
      }
      if (exit === 'close') await dialog.getByRole('button', { name: 'Close', exact: true }).click();
      else await page.goBack();
      await expect(dialog).toBeHidden();
      if (exit === 'close') await expect(opener).toBeFocused();
      await expect(page).toHaveURL(interviewURL);
      await expect(attachment('plan/index.md')).toBeVisible();
      await expect(attachment('plan/contract.md')).toBeVisible();
      expect(new Set(storedReads)).toEqual(new Set([id]));
      if (fromButton && exit === 'close') {
        await launch(page).scrollIntoViewIfNeeded();
        await page.screenshot({ path: testInfo.outputPath(`${variant}-after-preview-close.png`), animations: 'disabled' });
      }
    }

    await launch(page).click();
    await expect(heading(page, question(1))).toBeVisible();
    for (let index = 1; index < 4; index++) {
      await expect(heading(page, question(index))).toBeVisible();
      await action(page, 'Skip').click();
    }
    await expect(heading(page, question(4))).toBeVisible();
    await choice(page, 'Accept raw model names').click();
    await expect(heading(page, question(5))).toBeFocused();
    await choice(page, 'Other').click();
    await choice(page, 'Let me type').click();
    const obsolete = other(page);
    await obsolete.fill('An obsolete answer.');
    await action(page, 'OK').click();
    await expect(heading(page, question(6))).toBeFocused();
    await action(page, 'Back').click();
    await action(page, 'Back').click();
    await choice(page, 'Reject raw model names').click();
    await expect(heading(page, question(6))).toBeFocused();
    await action(page, 'Back').click();
    await choice(page, 'Accept raw model names').click();
    await expect(heading(page, question(5))).toBeFocused();
    await choice(page, 'Other').click();
    await choice(page, 'Let me type').click();
    await expect(obsolete).toHaveValue('');
    await action(page, 'Back').click();
    await action(page, 'Back').click();
    await action(page, 'Back').click();
    await choice(page, 'Reject raw model names').click();

    for (let index = 6; index < 12; index++) {
      await expect(heading(page, question(index))).toBeVisible();
      await action(page, 'Skip').click();
    }
    await expect(heading(page, 'Review your answers')).toBeFocused();
    const submitted = page.waitForResponse('**/reviews/one/respond');
    await action(page, 'Send my answers').click();
    const reply = await submitted;
    expect(reply.ok(), await reply.text()).toBe(true);
    expect(state.submits).toHaveLength(1);
    expect(state.submits[0]).toMatchObject({ request_id: 'native-one' });
    expect(state.submits[0].response).toEqual({ direction, feedback: '', attachments: [], settings: { q0: '0', q4: '0' } });

    storedReads.length = 0;
    await page.goto('/project/v2/jobs/one');
    await page.locator('.thread-message > summary').filter({ hasText: review.title.slice(0, 60) }).click();
    const recorded = page.getByRole('region', { name: 'Recorded request', exact: true });
    const recordedFiles = recorded.getByRole('navigation', { name: 'Review attachments' });
    const recordedPlan = recordedFiles.getByRole('button', { name: 'plan/index.md', exact: true });
    await expect(recordedPlan).toBeVisible();
    await expect(recordedFiles.getByRole('button', { name: 'plan/contract.md', exact: true })).toBeVisible();
    expect(storedReads).toEqual([]);
    await recordedPlan.click();
    await expect(dialog.getByRole('heading', { name: 'Plan preview fixture', exact: true })).toBeVisible();
    expect(new Set(storedReads)).toEqual(new Set(['plan/index.md']));
    await dialog.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect(recordedPlan).toBeFocused();
  });
}

test('review summary links do not reach outside the active document catalog', async ({ page, baseURL }) => {
  const { state } = await setup(page, baseURL!, 1280, 'ordinary');
  const review = state.request = parseReviewV2(adaptive5Forms[0].form.request);
  review.question += '\n\n[external](https://example.com) [mail](mailto:review@example.com) [unknown](plan/missing.md) '
    + '[unrelated](another-review.md) [wrong ID](PLAN/index.md) [script](javascript:alert%281%29) [network path](//example.com) '
    + '[encoded scheme](javascript%3Ablocked) [encoded network path](%2F%2Fexample.com) [invalid UTF-8](%FF.md)';
  for (const id of ['javascript:blocked', '//example.com']) review.documents[id] = review.documents['plan/index.md'];
  await page.goto(`/project/v2/jobs/one/story?review_id=${review.review_id}`);
  const message = page.getByRole('region', { name: 'Review message' });
  await expect(message.getByRole('link', { name: 'external' })).toHaveAttribute('href', 'https://example.com');
  await expect(message.getByRole('link', { name: 'external' })).toHaveAttribute('rel', 'noopener noreferrer');
  await expect(message.getByRole('link', { name: 'mail' })).toHaveAttribute('href', 'mailto:review@example.com');
  for (const label of ['unknown', 'unrelated', 'wrong ID', 'script', 'network path', 'encoded scheme', 'encoded network path', 'invalid UTF-8']) {
    await expect(message.getByText(`${label} (link unavailable)`, { exact: true })).toBeVisible();
  }
});

test('an encoded summary link opens the exact review document ID', async ({ page, baseURL }, testInfo) => {
  const { state } = await setup(page, baseURL!, 1280);
  const id = v2Ids[1];
  state.request.question = `See the [acceptance checks](<${id}>).`;
  state.request.question_dependencies = {};
  await page.goto(`/project/v2/jobs/one/story?input=1&review_id=${encodeURIComponent(state.request.review_id)}`);
  const message = page.getByRole('region', { name: 'Review message' });
  await expect(page.getByRole('navigation', { name: 'Review attachments' })).toBeVisible();
  await message.getByRole('link', { name: 'acceptance checks' }).click();
  await expect.poll(() => new URL(page.url()).searchParams.get('document_id')).toBe(id);
  const preview = page.getByRole('dialog', { name: 'Acceptance checks' });
  await expect(preview.getByRole('heading', { name: 'Acceptance checks' })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('encoded-summary-link-preview.png'), animations: 'disabled' });
});

const alertsQuestion = 'How soon should alerts arrive?';
const immediateQuestion = 'Where should immediate alerts appear?';
const digestQuestion = 'When should the daily digest arrive?';
const retentionQuestion = 'How long should readers be able to find old alerts?';

for (const { size, width, height } of [{ size: 'desktop', width: 1280, height: 1024 }, { size: 'mobile', width: 390, height: 844 }]) {
  test(`${size}: AskMe opens a modal, drops abandoned branches, and sends one reply`, async ({ page, baseURL }) => {
    const { state } = await setup(page, baseURL!, width, 'ordinary');
    await page.setViewportSize({ width, height });
    state.request = structuredClone(askMeExample);
    const localDocs = {
      'review/alerts.md': '# Alert delivery\n\nCompare immediate alerts and a daily digest.',
      'review/history.md': '# Alert history\n\nCompare one month and one year of searchable alerts.',
    };
    const producer = askMeExample.documents['review/alerts.md'].stored.key.jobId;
    await page.route(`**/jobs/${producer}/stored-document?*`, route => {
      const name = new URL(route.request().url()).searchParams.get('name') as keyof typeof localDocs;
      return route.fulfill({ contentType: 'text/markdown; charset=utf-8', body: localDocs[name] });
    });
    const thread = `/project/v2/jobs/one/story?input=1&review_id=${askMeExample.review_id}`;
    const supporting = page.getByRole('navigation', { name: 'Review attachments' });
    const overview = heading(page, 'Alert delivery');
    const history = page.getByRole('dialog').getByRole('heading', { name: 'Alert history' });
    await page.goto(thread);
    await expect(page.getByText(askMeExample.question, { exact: true })).toBeVisible();
    await expect(heading(page, alertsQuestion)).toHaveCount(0);
    await expect(launch(page)).toBeVisible();
    await expect(supporting.getByRole('button', { name: /alerts\.md/ })).toBeVisible();
    await expect(overview).toBeHidden();
    expect(new URL(page.url()).searchParams.has('document_id')).toBe(false);
    await supporting.getByRole('button', { name: /history\.md/ }).click();
    await expect(history).toBeVisible();
    const documentLink = page.url();
    expect(new URL(documentLink).searchParams.get('document_id')).toBe('review/history.md');
    await page.goto(documentLink);
    await expect(history).toBeVisible();
    await page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).click();
    await expect(history).toBeHidden();
    await expect(supporting.getByRole('button', { name: /history\.md/ })).toBeVisible();
    await expect(overview).toBeHidden();

    await launch(page).click();
    await expect(heading(page, alertsQuestion)).toBeInViewport();
    await capture(page, `askme-${size}-first-question.png`);
    await choice(page, 'Right away').click();
    await expect(heading(page, immediateQuestion)).toBeFocused();
    await choice(page, 'Other').click();
    await choice(page, 'Let me type').click();
    const branchNote = other(page);
    await branchNote.fill('Do not send this old branch answer.');
    await action(page, 'OK').click();
    await expect(heading(page, retentionQuestion)).toBeFocused();
    await action(page, 'Back').click();
    await action(page, 'Back').click();
    await choice(page, 'Daily digest').click();
    await expect(heading(page, digestQuestion)).toBeFocused();
    await action(page, 'Back').click();
    await choice(page, 'Right away').click();
    await expect(heading(page, immediateQuestion)).toBeFocused();
    await expect(action(page, 'Forward')).toBeDisabled();
    await choice(page, 'Other').click();
    await choice(page, 'Let me type').click();
    await expect(branchNote).toHaveValue('');
    await action(page, 'Back').click();
    await action(page, 'Back').click();
    await action(page, 'Back').click();
    await choice(page, 'Daily digest').click();
    await expect(heading(page, digestQuestion)).toBeFocused();
    await choice(page, 'Morning').click();
    await expect(heading(page, retentionQuestion)).toBeFocused();
    await choice(page, 'One year').click();
    await expect(heading(page, 'Review your answers')).toBeFocused();
    await expect(page.locator('.planning-interview-summary')).not.toContainText(immediateQuestion);
    await page.getByRole('textbox', { name: 'Comment (optional)' }).fill('Use local time for the digest.');
    expect(state.submits).toHaveLength(0);
    await action(page, 'Send my answers').scrollIntoViewIfNeeded();
    await expect(action(page, 'Send my answers')).toBeInViewport();
    await capture(page, `askme-${size}-ready-to-send.png`);
    await action(page, 'Send my answers').click();
    await expect.poll(() => state.submits.length).toBe(1);
    expect(state.submits[0]).toMatchObject({ request_id: 'native-one' });
    expect(state.submits[0].response).toEqual({ direction: 'send', feedback: 'Use local time for the digest.', attachments: [], settings: { q0: '1', q2: '0', q3: '1' } });
    await expect(action(page, 'Send my answers')).toHaveCount(0);
    expect(state.submits).toHaveLength(1);
  });

  test(`${size}: AskMe fallback discards abandoned answers and sends one reply`, async ({ page, baseURL }) => {
    const { state } = await setup(page, baseURL!, width, 'ordinary');
    state.request = structuredClone(askMeExample);
    await page.route(/\/src\/components\/PlanningInterview\.tsx(?:\?.*)?$/, route => route.abort());
    await page.goto(`/project/v2/jobs/one/story?input=1&review_id=${askMeExample.review_id}`);
    await launch(page).click();
    await expect(page.getByText(/Question card unavailable/)).toBeVisible();
    await action(page, 'Review settings').click();
    const settings = page.getByRole('dialog', { name: 'Review settings' });
    const timing = settings.getByLabel(alertsQuestion, { exact: true });
    const immediate = settings.getByLabel(immediateQuestion, { exact: true });
    const immediateOther = settings.getByRole('textbox', { name: `Other — ${immediateQuestion}`, exact: true });
    const digest = settings.getByLabel(digestQuestion, { exact: true });

    await timing.selectOption({ label: 'Right away' });
    await immediate.selectOption({ label: 'Other' });
    await immediateOther.fill('Do not send this old branch answer.');
    await timing.selectOption({ label: 'Daily digest' });
    await expect(digest).toBeVisible();
    await expect(immediate).toHaveCount(0);
    await expect(immediateOther).toHaveCount(0);
    await timing.selectOption({ label: 'Right away' });
    await expect(immediate.locator('option:checked')).toHaveText('Skip');
    await immediate.selectOption({ label: 'Other' });
    await expect(immediateOther).toHaveValue('');
    await timing.selectOption({ label: 'Daily digest' });
    await digest.selectOption({ label: 'Morning' });
    await settings.getByLabel(retentionQuestion, { exact: true }).selectOption({ label: 'One year' });
    await settings.getByRole('button', { name: 'Done' }).click();
    const directionLabel = askMeExample.directions[0].label;
    await action(page, directionLabel).click();
    await page.getByRole('textbox', { name: 'Comment (optional)' }).fill('Use local time for the digest.');
    await action(page, `Send · ${directionLabel}`).click();
    await expect.poll(() => state.submits.length).toBe(1);
    expect(state.submits[0]).toMatchObject({ request_id: 'native-one' });
    expect(state.submits[0].response).toEqual({ direction: 'send', feedback: 'Use local time for the digest.', attachments: [], settings: { q0: '1', q2: '0', q3: '1' } });
    await expect(action(page, `Send · ${directionLabel}`)).toHaveCount(0);
    expect(state.submits).toHaveLength(1);
  });

  for (const { kind, delivery, subject } of [
    { kind: 'historical JobDB', delivery: deliveredSubjects.historical, subject: 'JobDB bridge offer: portable configuration and Comments V2 helpers' },
    { kind: 'current Recipes', delivery: deliveredSubjects.current, subject: 'Check import trace [43a805367f694150a997885b8c6a0a83]' },
  ]) {
    test(`${size}: ${kind} delivery subject survives toggling with both metadata sources`, async ({ page, baseURL }, testInfo) => {
      await setup(page, baseURL!, width, 'ordinary');
      await page.setViewportSize({ width, height });
      const { job_id: jobId, prompt } = delivery;
      const apiPath = `/api/projects/v2/jobs/${jobId}`;
      const record = { ...jobIdentity, tenant_id: 'v2', status: 'ACTIVE', store: 'ACTIVE', ...delivery, native_parent_confirmed: true };
      let unified = true;
      await page.route(new RegExp(`${apiPath}(?:\\?.*)?$`), route => route.fulfill({ json: record }));
      await page.route(`**${apiPath}/input-artifacts*`, route => route.fulfill({ json: { artifacts: [] } }));
      await page.route(`**${apiPath}/conversation?*`, route => route.fulfill({ json: {
        tenant_id: 'v2', job_id: jobId, snapshot_token: 'snapshot', snapshot_revision: 1, entries: [], completeness: 'complete',
        ...(unified ? { current_input: null, activity: { availability: 'available', value: record }, input_artifacts: [] } : {}),
      } }));
      for (const source of ['activity', 'detail']) {
        unified = source === 'activity';
        const loaded = page.waitForResponse(response => new URL(response.url()).pathname === (unified ? `${apiPath}/conversation` : apiPath));
        await page.goto(`/project/v2/jobs/${jobId}/story`);
        expect((await loaded).ok()).toBeTruthy();
        const original = page.locator('.inbox-original');
        const summary = original.locator(':scope > summary');
        await expect(summary.locator('.thread-message-subject')).toHaveText(subject);
        for (const expanded of [false, true]) {
          if (await original.evaluate(node => (node as HTMLDetailsElement).open) !== expanded) await summary.click();
          await expect(original).toHaveJSProperty('open', expanded);
          await expect(summary.locator('.thread-message-subject')).toHaveText(subject);
          await expect(summary.locator('.thread-message-sender')).toHaveText('From Root');
          await expect(heading(page, subject)).toBeVisible();
          const body = original.getByRole('region', { name: 'Job prompt', includeHidden: true });
          if (expanded) {
            await expect(body).toBeVisible();
            await expect(body.locator('p')).toHaveText(prompt.replaceAll('`', '').split('\n\n'));
          } else await expect(body).toBeHidden();
          if (unified && expanded && kind === 'current Recipes') {
            await original.screenshot({ path: testInfo.outputPath(`current-delivery-${size}-expanded.png`), animations: 'disabled' });
          }
        }
      }
    });
  }
}
