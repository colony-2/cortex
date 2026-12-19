import { expect, test, type Locator, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { parseReviewV2 } from '../../shared/src/reviewV2';
import { authorizeV2, reviewV2BrowserFixture, v2Path } from './helpers/reviewV2';
import { jobIdentity } from './helpers/cells';

const presenter = JSON.parse(readFileSync(new URL('./fixtures/planning/presenter-form.json', import.meta.url), 'utf8'));

const first = 'Who should see a routine retry?';
const second = 'Where should we put the retry details?';
const heading = (page: Page, name: string) => page.getByRole('heading', { name, exact: true });
const action = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const choice = (page: Page, label: string) => page.locator('.planning-interview .ask-practice-board__option').filter({ hasText: label });
const handle = (page: Page) => page.locator('.planning-interview .ask-practice-board__handle');
const launch = (page: Page) => page.getByRole('link', { name: 'Open questions' });
const other = (page: Page) => page.getByRole('textbox', { name: `Other — ${second} (optional)` });

async function setup(page: Page, baseURL: string, width: number, mode = 'planning') {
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
  const fixture = await reviewV2BrowserFixture(page, true);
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
    let prevented: boolean | undefined;
    const observe = (event: Event) => { prevented = event.defaultPrevented; };
    document.addEventListener('keydown', observe);
    control.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', ...init, bubbles: true, cancelable: true }));
    document.removeEventListener('keydown', observe);
    if (appearance === 'transparent') control.style.removeProperty('opacity');
    if (appearance === 'disabled') (control as HTMLButtonElement).disabled = false;
    return prevented;
  }, { init, appearance });
}

test('ignored arrows are not consumed and neither write drafts nor advance', async ({ page, baseURL }) => {
  const { state } = await setup(page, baseURL!, 801);
  await page.goto(v2Path);
  await expect(handle(page)).toBeVisible();
  const boardChoice = choice(page, 'Everyone');
  const before = await draftWrites(page);
  expect(await arrow(page.locator('body'))).toBe(false);
  expect(await arrow(action(page, 'Skip'))).toBe(false);
  expect(await arrow(action(page, 'Back'))).toBe(false);
  expect(await arrow(action(page, 'Next'))).toBe(false);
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
  await expect(heading(page, second)).toBeFocused();
  expect((await draftWrites(page))?.slice(before?.length)).toEqual([['settings', { q0: '1' }], ['planning-step', 1]]);
  await page.locator('#unrelated-dialog').evaluate(dialog => dialog.remove());
  await choice(page, 'Other').click();
  await other(page).fill('Keep this exactly');
  await expect(action(page, 'Next')).toBeEnabled();
  const withText = await draftWrites(page);
  expect(await arrow(other(page), { key: 'ArrowLeft' })).toBe(false);
  expect(await arrow(action(page, 'Next'))).toBe(false);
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
  await expect(action(page, 'Next')).toBeDisabled();
  expect(await arrow(handle(page), { key: 'ArrowLeft' })).toBe(true);
  await expect(heading(page, second)).toBeFocused();
  await action(page, 'Back').click();
  await expect(choice(page, 'Everyone')).toHaveAttribute('aria-pressed', 'true');
  await choice(page, 'Everyone').press('Space');
  await expect(heading(page, second)).toBeFocused();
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
  await expect(heading(page, first)).toBeVisible();
  await expect(launch(page)).toHaveCount(0);
  await expect(page.getByRole('article', { name: 'Rendered document' })).toBeVisible();
  await expect(action(page, 'Next')).toBeDisabled();
  await action(page, 'Next').scrollIntoViewIfNeeded();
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
  await action(page, 'Next').press('Space');
  await choice(page, 'Other').press('Enter');
  await expect(other(page)).toBeFocused();
  await other(page).fill('  Mention the incident number.\nKeep the spacing.  ');
  await action(page, 'Back').press('Enter');
  await expect(heading(page, first)).toBeFocused();
  await action(page, 'Skip').press('Space');
  await expect(other(page)).toHaveValue('  Mention the incident number.\nKeep the spacing.  ');
  await action(page, 'Back').press('Enter');
  await expect(action(page, 'Skip')).toHaveAttribute('aria-pressed', 'true');
  await action(page, 'Next').press('Enter');
  await page.keyboard.press('Control+Enter');
  await other(page).press('Enter');
  await expect(heading(page, 'Review your answers')).toBeFocused();
  await action(page, 'Back').click();
  await expect(other(page)).toHaveValue('  Mention the incident number.\nKeep the spacing.  ');
  await action(page, 'Next').click();
  await expect(heading(page, 'Review your answers')).toBeFocused();
  await page.getByRole('textbox', { name: 'Comment (optional)' }).fill('  A note for planning.  ');
  expect(state.submits).toHaveLength(0);
  await action(page, 'Send my answers').dblclick();
  await expect.poll(() => state.submits.length).toBe(1);
  expect(state.submits[0]).toMatchObject({ request_id: 'native-one', response: {
    direction: 'send', feedback: '  A note for planning.  ', attachments: [], settings: { q1: 'other', other1: '  Mention the incident number.\nKeep the spacing.  ' },
  } });
  expect(state.submits[0].response.settings).toEqual({ q1: 'other', other1: '  Mention the incident number.\nKeep the spacing.  ' });
  expect(state.output?.receipt.submission_id).toBe(state.submits[0].submission_id);
});

test.describe('compact review', () => {
  test.use({ hasTouch: true, isMobile: true });
  test('a real phone edge pull advances once on release', async ({ page, baseURL }) => {
    const { state } = await setup(page, baseURL!, 390);
    await page.goto(v2Path);
    await launch(page).tap();
    await expect(heading(page, first)).toBeFocused();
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

  test('mobile opens the same review and shares drafts across Back, Next and resize', async ({ page, baseURL }) => {
    const { state } = await setup(page, baseURL!, 390);
    const longLabel = 'Both places — include enough retry details to investigate without copying the entire incident report';
    state.request.settings![2].choices![3].label = longLabel;
    await page.goto(v2Path);
    await expect(launch(page)).toBeVisible();
    await expect(heading(page, first)).toHaveCount(0);
    await launch(page).scrollIntoViewIfNeeded();
    await capture(page, 'planning-board-mobile-launch.png');
    await launch(page).tap();
    await expect(page).toHaveURL(/\/project\/v2\/jobs\/one\/reviews\/[^/]+\/questions\/native-one$/);
    await expect(heading(page, first)).toBeFocused();
    await expect(handle(page)).toBeHidden();
    await choice(page, 'Only the owner').tap();
    await expect(heading(page, second)).toBeFocused();
    await choice(page, 'Other').tap();
    await expect(other(page)).toBeFocused();
    await other(page).fill('Send notes with the incident.');
    await page.goBack();
    await expect(launch(page)).toBeFocused();
    await page.setViewportSize({ width: 768, height: 900 });
    await expect(launch(page)).toHaveCount(0);
    await expect(other(page)).toHaveValue('Send notes with the incident.');
    await page.setViewportSize({ width: 767, height: 900 });
    await expect(launch(page)).toBeVisible();
    await expect(other(page)).toHaveCount(0);
    await launch(page).tap();
    await expect(other(page)).toHaveValue('Send notes with the incident.');
    await page.getByRole('link', { name: 'Back to review' }).tap();
    await expect(launch(page)).toBeFocused();
    await launch(page).tap();
    await page.setViewportSize({ width: 320, height: 600 });
    await action(page, 'Back').tap();
    await expect(choice(page, 'Only the owner')).toHaveAttribute('aria-pressed', 'true');
    await action(page, 'Next').tap();
    await expect(other(page)).toHaveValue('Send notes with the incident.');
    await expect(choice(page, longLabel)).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
    await action(page, 'Use Other').tap();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
    await action(page, 'Send my answers').tap();
    await expect(page.getByText('Response sent', { exact: true })).toBeVisible();
    expect(state.submits).toHaveLength(1);
    expect(state.submits[0].response).toEqual({ direction: 'send', feedback: '', settings: { q0: '1', q1: 'other', other1: 'Send notes with the incident.' }, attachments: [] });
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
    if (width === 390) await launch(page).click();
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
  await expect(launch(page)).toHaveAttribute('href', /\/native-two$/);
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
  await expect(comment).toHaveValue('Keep the draft across a disconnect.');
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
