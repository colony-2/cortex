import { expect, type Page } from '@playwright/test';
import { test, setNativeZoom, captureNativeZoom } from './helpers/nativeZoom';
import { jobIdentity, mockCells } from './helpers/cells';

test.beforeEach(async ({page, context, baseURL}) => {
  await context.addCookies([{name:'colony2:user:email', value:'review@example.com', url:baseURL!}]);
  await page.addInitScript(() => { (window as any).EventSource = class { readyState=1; close(){} addEventListener(){} removeEventListener(){} }; });
  await page.route('**/api/projects', r => r.fulfill({json:[{...jobIdentity, tenant_id:'phone'}]}));
  await mockCells(page,['platform']);
  await page.route('**/jobs?*', route => route.fulfill({ json: { jobs: [] } }));
  await page.route('**/user-inputs/pending', r => r.fulfill({json:[{...jobIdentity,id:'one',client_payload_revision:1,request_id:'request'}]}));
  await page.route('**/api/projects/phone/jobs/one', r => r.fulfill({json:{...jobIdentity, job_id:'one', status:'ACTIVE', prompt:'Review fixture'}}));
  await page.route('**/jobs/one/conversation?*', r => r.fulfill({ json: {
    tenant_id: 'phone', job_id: 'one', entries: [], snapshot_token: 'snapshot', snapshot_revision: 1, completeness: 'complete',
  } }));
  await page.route('**/jobs/one/children?*', r => r.fulfill({json:{jobs:[]}}));
});
async function fixture(page: Page, count=2, required=false) {
  const raster=await page.evaluate(()=>{ const canvas=document.createElement('canvas');canvas.width=1200;canvas.height=1800;canvas.getContext('2d')!.fillRect(0,0,1200,1800);return canvas.toDataURL('image/png').split(',')[1]; });
  const names=['design.md','source.txt','changes.patch','image.png'];
  const documents=Object.fromEntries(Array.from({length:count},(_,i)=>[`d${i}`,{kind:'stored',name:names[i] || `file${i}.md`,stored:{key:{jobId:'one',taskOrdinal:1,name:names[i] || `file${i}.md`}}}]));
  await page.route('**/user-inputs/one',r=>r.fulfill({json:{jobId:'one',status:'pending',startTime:'2026-10-30T10:00:00Z',form:{kind:'review',title:'Review',request_id:'request',documents,document_metadata:{d0:{title:'Review design details',description:'Fixture metadata after document body',role:'primary',source_document_ids:['d1','missing']}},fields:[
    {id:'decision',type:'multiple_choice',question:'Proceed?',required:true,options:[{value:'approve',label:'Approve'},{value:'revise',label:'Revise'}]},
    {id:'feedback',type:'paragraph_text',question:'Reason',required},
    {id:'other',type:'short_answer',question:'Required context',required:true},
    {id:'attachment',type:'file_upload',question:'Annotations'},
  ]}}}));
  await page.route('**/jobs/one/stored-document?*',r=>{
    const id=Object.keys(documents).find(id=>documents[id].stored.key.name===new URL(r.request().url()).searchParams.get('name'));
    if(id==='d1') return r.fulfill({contentType:'text/plain',body:('wide'.repeat(150)+'\n').repeat(170)+'SOURCE END'});
    if(id==='d2') return r.fulfill({contentType:'text/plain',body:'--- a/file\n+++ b/file\n@@ -1,151 +1,151 @@\n'+ Array.from({length:150},()=>'-old\n+new').join('\n')+'\n DIFF END'});
    // A passive SVG is deliberately not used for the raster viewer.
    if(id==='d3') return r.fulfill({contentType:'image/png',body:Buffer.from(raster,'base64')});
    return r.fulfill({contentType:'text/markdown',body: count>5 ? '# Short document\n\nEND' : '# Long document\n\n'+('Review paragraph.\n\n'.repeat(180))+'FINAL DOCUMENT CONTENT'});
  });
  await page.goto('/project/phone/reviews/one');
  await expect(page.getByLabel('Document preview')).toBeVisible();
}
async function geometry(page: Page) {
  await page.getByRole('region', { name: 'Review decisions' }).scrollIntoViewIfNeeded();
  await expect.poll(() => page.evaluate(() => {
    const bar=document.querySelector('.review-actions')!;
    const bounds=bar.getBoundingClientRect();
    // Viewport resize events and the ResizeObserver arrive asynchronously.
    // Old reserved space can exceed the new bar height before either runs.
    return bounds.top >= 0 && bounds.bottom <= innerHeight
      && bounds.height <= (window.visualViewport?.height ?? innerHeight) * 0.75 + 1
      && parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--review-action-height')) >= bounds.height - 1;
  })).toBe(true);
  await expect(async () => {
  const result=await page.evaluate(()=>{
    const bar=document.querySelector('.review-actions')!;
    const b=bar.getBoundingClientRect();
    return {horizontal:document.documentElement.scrollWidth-innerWidth, barBottom:b.bottom,barTop:b.top,height:b.height,reserved:parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--review-action-height')),
      panes:[...document.querySelectorAll('.review-document-list,.review-document-content,.review-markdown,.review-markdown-source,.review-source-body,.review-diff-scroll,.review-image-scroll')].map(e=>({name:e.className,delta:e.scrollHeight-e.clientHeight})),
      locked:getComputedStyle(document.body).overflowY==='hidden'};
  });
  expect(result.horizontal).toBeLessThanOrEqual(1);
  expect(result.locked).toBe(false);
  expect(result.barBottom).toBeLessThanOrEqual(await page.evaluate(()=>innerHeight));
  expect(result.barTop).toBeGreaterThanOrEqual(0);
  expect(result.reserved).toBeGreaterThanOrEqual(result.height-1);
  for(const p of result.panes) expect(p.delta,p.name).toBeLessThanOrEqual(1);
  await test.info().attach('geometry',{body:JSON.stringify(result,null,2),contentType:'application/json'});
  }).toPass({timeout:15000});
}
async function aboveBar(page: Page, label: string) {
  const field=page.getByLabel(label,{exact:true});
  await field.scrollIntoViewIfNeeded();
  expect(await field.evaluate(e=>e.getBoundingClientRect().bottom <= document.querySelector('.review-actions')!.getBoundingClientRect().top)).toBe(true);
}
for(const count of [2,45]) test(`REV-001 taller ${count===2?'document':'catalog'} controls page height`,async({page})=>{
  await page.setViewportSize({width:1440,height:900}); await fixture(page,count);
  await expect(page.getByRole('navigation',{name:'Review documents'})).toBeHidden();
  await page.getByRole('button',{name:'Show documents'}).click();
  const heights=await page.evaluate(()=>['.review-navigation-track','.review-reading-track'].map(s=>document.querySelector(s)!.getBoundingClientRect().height));
  expect(Math.abs(heights[0]-heights[1])).toBeLessThanOrEqual(1);
  await geometry(page);
  if(count>5){
    await page.getByRole('navigation',{name:'Review documents'}).getByRole('button').last().click();
    await expect(page.getByRole('heading',{name:'Short document',exact:true})).toBeInViewport({ratio:1});
  }
  await page.getByRole('button',{name:'Approve',exact:true}).click();
  await page.getByRole('button',{name:'OK',exact:true}).click();
  await expect(page.getByText('Required context is required')).toBeVisible();
  await aboveBar(page,'Required context');
});
test('form review rejects a whitespace-only rich-text reason', async ({ page }) => {
  await fixture(page, 2, true);
  await page.getByLabel('Required context', { exact: true }).fill('Release review');
  await page.getByRole('button', { name: 'Reject', exact: true }).click();
  const feedback = page.getByRole('textbox', { name: 'Reason', exact: true });
  await feedback.pressSequentially('   ');
  let posted = false;
  await page.route('**/reviews/one/respond', route => {
    posted = true;
    return route.fulfill({ json: { ok: true } });
  });
  await page.getByRole('button', { name: 'OK', exact: true }).click();
  await expect(page.getByText('Reason is required')).toBeVisible();
  expect(posted).toBe(false);
});

for (const width of [390, 1440]) test(`standalone paragraph review uses the shared message editor at ${width}px`, async ({ page }, testInfo) => {
  await page.setViewportSize({ width, height: 900 });
  const question = 'What should change?';
  await page.route('**/user-inputs/one', route => route.fulfill({ json: {
    jobId: 'one', status: 'pending', form: { kind: 'review', request_id: 'request', question, type: 'paragraph_text' },
  } }));
  let submitted: unknown;
  await page.route('**/reviews/one/respond', async route => {
    const request = route.request();
    const body = await new Response(request.postDataBuffer()!, { headers: { 'content-type': request.headers()['content-type'] } }).formData();
    submitted = JSON.parse(String(body.get('submission')));
    await route.fulfill({ json: { ok: true } });
  });
  await page.goto('/project/phone/reviews/one');
  await expect(page.getByText('Your response', { exact: true })).toBeVisible();
  const response = page.getByRole('textbox', { name: question });
  const label = page.locator('label').filter({ hasText: question });
  await expect(response).toHaveAttribute('contenteditable', 'true');
  await label.click();
  await expect(response).toBeFocused();
  await expect(response).toHaveCSS('outline-style', 'none');
  await expect(response).toHaveCSS('box-shadow', 'none');
  await page.getByRole('button', { name: 'Formatting options' }).click();
  const toolbar = page.getByRole('toolbar', { name: 'Text formatting' });
  await expect(toolbar).toBeVisible();
  await toolbar.evaluate(element => element.scrollIntoView({ block: 'center' }));
  await page.screenshot({ path: testInfo.outputPath(`standalone-review-${width}.png`), animations: 'disabled' });
  await page.getByRole('button', { name: 'Markdown source' }).click();
  await page.getByRole('button', { name: 'Rich text', exact: true }).focus();
  await label.click();
  await expect(response).toBeFocused();
  const markdown = '**Add an example.**\n';
  await response.fill(markdown);
  await page.getByRole('button', { name: 'Submit', exact: true }).click();
  await expect.poll(() => submitted).toMatchObject({ request_id: 'request', fields: { response: markdown }, response: markdown });
});

for (const width of [390, 1440]) test(`form review sends rich-text Markdown under its declared field at ${width}px`, async ({ page }, testInfo) => {
  await page.setViewportSize({ width, height: 900 });
  await fixture(page, 2, true);
  let response: FormData | undefined;
  await page.route('**/reviews/one/respond', async route => {
    const request = route.request();
    response = await new Response(request.postDataBuffer()!, { headers: { 'content-type': request.headers()['content-type'] } }).formData();
    await route.fulfill({ json: { ok: true } });
  });
  await page.getByRole('button', { name: 'Reject', exact: true }).click();
  const feedback = page.getByRole('textbox', { name: 'Reason', exact: true });
  await expect(feedback).toBeFocused();
  await expect(feedback).toHaveAttribute('contenteditable', 'true');
  await expect(feedback).toHaveCSS('outline-style', 'none');
  await expect(feedback).toHaveCSS('box-shadow', 'none');
  await page.getByLabel('Required context', { exact: true }).fill('Release review');
  await page.locator('label').filter({ hasText: 'Reason' }).click();
  await expect(feedback).toBeFocused();
  await expect(feedback).toHaveCSS('outline-style', 'none');
  const decisions = page.getByRole('region', { name: 'Review decisions' });
  await feedback.fill('Clarify ownership');
  await feedback.press('ControlOrMeta+a');
  await expect(page.getByRole('button', { name: 'Markdown source' })).toHaveText('');
  await page.getByRole('button', { name: 'Formatting options' }).click();
  await page.getByRole('radio', { name: 'Bold', exact: true }).click();
  await expect(feedback.locator('strong, b')).toHaveText('Clarify ownership');
  await decisions.locator('input[type=file]').setInputFiles({ name: 'notes.md', mimeType: 'text/markdown', buffer: Buffer.from('Supporting notes') });
  await feedback.press('ArrowRight');
  await feedback.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath(`form-review-rich-text-${width}.png`), animations: 'disabled' });
  await decisions.getByRole('button', { name: 'OK', exact: true }).click();
  await expect.poll(() => response?.get('submission')).toBeTruthy();
  expect(JSON.parse(String(response!.get('submission')))).toMatchObject({
    request_id: 'request', fields: { decision: 'revise', feedback: '**Clarify ownership**', other: 'Release review' },
  });
  const attachment = response!.get('attachment') as File;
  expect(attachment.name).toBe('notes.md');
  expect(await attachment.text()).toBe('Supporting notes');
});

for(const width of [320,390,1440]) test(`REV-002/004/005/008 inline previews and measured bar at ${width}`,async({page})=>{
  await page.setViewportSize({width,height:844});await fixture(page,4,true);
  await page.getByRole('button',{name:'Show documents'}).click();
  await page.getByRole('button',{name:'Approve',exact:true}).click();
  await page.getByRole('button',{name:'OK',exact:true}).click();
  await expect(page.getByText('Reason is required')).toBeVisible();
  await expect(page.getByLabel('Reason',{exact:true})).toBeInViewport({ratio:1});
  await page.getByRole('button',{name:'Back',exact:true}).click();
  await page.getByRole('button',{name:'Reject',exact:true}).click();
  await expect(page.getByLabel('Reason',{exact:true})).toBeFocused();
  await geometry(page);
  for(const [index,region] of [[0,'Rendered document'],[1,'Document source'],[2,'Unified diff'],[3,'image.png']] as const){
    if(width<768) await page.getByRole('button',{name:`Read ${['Review design details','source.txt','changes.patch','image.png'][index]}`,exact:true}).click();
    else await page.getByRole('navigation',{name:'Review documents'}).getByRole('button').nth(index).click();
    if(index===3) {await expect(page.getByRole('img',{name:region,exact:true})).toBeVisible();await page.getByRole('button',{name:'Actual size',exact:true}).click();}
    else await expect(page.getByLabel(region,{exact:true})).toBeVisible();
    await geometry(page);
    if(index===1){
      expect(await page.getByLabel('Document source',{exact:true}).evaluate(e=>e.textContent!.length)).toBeLessThanOrEqual(24000);
      expect(await page.locator('.review-source-body').evaluate(e=>e.scrollWidth>e.clientWidth)).toBe(true);
      await page.getByLabel('Search document').fill('SOURCE END');
      await page.locator('mark').scrollIntoViewIfNeeded();
      await expect(page.locator('mark')).toBeInViewport({ratio:1});
    }
    if(index===0){await page.getByText('FINAL DOCUMENT CONTENT',{exact:true}).scrollIntoViewIfNeeded();await expect(page.getByText('FINAL DOCUMENT CONTENT',{exact:true})).toBeInViewport({ratio:1});await page.getByRole('button',{name:'Document options'}).click();await page.getByText('Markdown',{exact:true}).click();await page.keyboard.press('Escape');await expect(page.getByRole('region',{name:'Markdown source',exact:true})).toContainText('FINAL DOCUMENT CONTENT');await geometry(page);}
  }
  await page.setViewportSize({width,height:400});
  await geometry(page);
  await page.getByLabel('Reason',{exact:true}).fill('Reason remains reachable');
  await expect(page.getByLabel('Reason',{exact:true})).toBeInViewport({ratio:1});
  await page.getByRole('button',{name:'OK'}).scrollIntoViewIfNeeded();
  await expect(page.getByRole('button',{name:'OK'})).toBeInViewport({ratio:1});
});
test.describe('zoom',()=>{
  test.use({nativeZoom:true});
  test('REV-005 native 200 percent zoom keeps final content and editor reachable',async({page})=>{
    await fixture(page);await setNativeZoom(page,2);
    await page.getByRole('button',{name:'Reject',exact:true}).click();
    await page.getByLabel('Reason',{exact:true}).fill('Zoomed feedback');
    await geometry(page);
    await page.getByRole('button',{name:'OK'}).scrollIntoViewIfNeeded();
    const ok = page.getByRole('button',{name:'OK'});
    await ok.click({trial:true});
    expect(await ok.evaluate(e => { const b=e.getBoundingClientRect(); const a=document.querySelector('.review-actions')!.getBoundingClientRect(); return b.top >= Math.max(0,a.top)-1 && b.bottom <= Math.min(innerHeight,a.bottom)+1; })).toBe(true);
    const download = page.locator('.review-selected-details').getByRole('link', { name: 'Download' });
    await download.scrollIntoViewIfNeeded();
    await expect(download).toBeInViewport();
    await captureNativeZoom(page,test.info().outputPath('review-metadata-200.png'));
    await page.evaluate(()=>window.scrollTo(0,document.documentElement.scrollHeight));
    await aboveBar(page,'Required context');
    await captureNativeZoom(page,test.info().outputPath('review-200.png'));
  });
});

test('REV-004/007/011 optional reason, wrapped errors and network retry retain measured clearance',async({page})=>{
  await page.setViewportSize({width:320,height:568});await fixture(page);
  await page.getByRole('button',{name:'Reject',exact:true}).click();
  await page.getByLabel('Reason',{exact:true}).fill('   ');
  await page.getByRole('button',{name:'OK'}).click();
  await expect(page.getByText('Reason is required')).toBeVisible();
  await geometry(page);
  await page.getByLabel('Reason',{exact:true}).fill('Please revise');
  await page.getByLabel('Required context',{exact:true}).fill('Context');
  await page.route('**/reviews/one/respond',r=>r.fulfill({status:503,json:{error:'Temporarily unavailable; retry this review after checking your connection.'}}));
  await page.getByRole('button',{name:'OK'}).click();
  await expect(page.locator('.review-actions')).toContainText('Temporarily unavailable');
  await expect(page.getByLabel('Reason',{exact:true})).toHaveText('Please revise');
  await geometry(page);
  await page.getByRole('button',{name:'OK'}).scrollIntoViewIfNeeded();
  await expect(page.getByRole('button',{name:'OK'})).toBeInViewport({ratio:1});
  await page.screenshot({path:test.info().outputPath('review-error-320.png')});
});

test('RC-001/017/018 confirmation captures and visual viewport clearance',async({page},testInfo)=>{
  await page.setViewportSize({width:1440,height:900}); await fixture(page,2);
  let requests=0;
  await page.route('**/reviews/one/respond',route=>{requests++;return route.fulfill({json:{ok:true}});});
  await page.screenshot({path:testInfo.outputPath('review-collapsed-desktop.png')});
  const collapsed=await page.locator('.review-actions').evaluate(e=>e.getBoundingClientRect().height);
  await page.getByRole('button',{name:'Approve',exact:true}).click();
  expect(requests).toBe(0);
  await expect(page.getByLabel('Reason',{exact:true})).toBeFocused();
  await page.getByLabel('Reason',{exact:true}).fill('The proposal is ready to proceed.');
  await geometry(page);
  await page.screenshot({path:testInfo.outputPath('review-confirm-desktop.png')});
  await page.getByRole('button',{name:'Back',exact:true}).click();
  await expect(page.getByRole('button',{name:'Approve',exact:true})).toBeFocused();
  await expect.poll(()=>page.locator('.review-actions').evaluate(e=>e.getBoundingClientRect().height)).toBe(collapsed);
  await page.setViewportSize({width:320,height:568});
  await page.getByRole('button',{name:'Reject',exact:true}).click();
  await expect(page.getByLabel('Reason',{exact:true})).toHaveText('The proposal is ready to proceed.');
  await geometry(page);
  await page.screenshot({path:testInfo.outputPath('review-confirm-320.png')});
  // Simulate a keyboard's visual viewport geometry, retaining the layout viewport.
  await page.evaluate(()=>{
    Object.defineProperty(window.visualViewport,'height',{configurable:true,value:280});
    window.visualViewport!.dispatchEvent(new Event('resize'));
  });
  await expect.poll(() => page.locator('.review-actions').evaluate(element => parseFloat(getComputedStyle(element).maxHeight))).toBe(210);
  await page.getByRole('button',{name:'Back',exact:true}).scrollIntoViewIfNeeded();
  await expect(page.getByRole('button',{name:'Back',exact:true})).toBeInViewport({ratio:1});
  await page.getByRole('button',{name:'OK',exact:true}).scrollIntoViewIfNeeded();
  await expect(page.getByRole('button',{name:'OK',exact:true})).toBeInViewport({ratio:1});
  await geometry(page);
  await page.screenshot({path:testInfo.outputPath('review-keyboard-geometry-320.png')});
  expect(requests).toBe(0);
  await page.evaluate(()=>{
    delete (window.visualViewport as any).height;
    window.visualViewport!.dispatchEvent(new Event('resize'));
  });
  await page.getByRole('link',{name:'Back to inbox',exact:true}).click();
  await expect.poll(()=>page.evaluate(()=>document.documentElement.style.getPropertyValue('--review-action-height'))).toBe('');
  await page.evaluate(()=>window.visualViewport!.dispatchEvent(new Event('resize')));
  await expect.poll(()=>page.evaluate(()=>document.documentElement.style.getPropertyValue('--review-action-height'))).toBe('');
  await page.goto('/project/phone/reviews/one');
  await expect(page.getByRole('button',{name:'Approve',exact:true})).toBeVisible();
  await geometry(page);
});

for (const width of [320,390,1440]) test(`RM-001/004/006/007/009/012 metadata and options at ${width}`, async ({page}, testInfo) => {
  await page.setViewportSize({width,height:844});
  await fixture(page);
  await expect(page.getByRole('navigation',{name:'Review documents'})).toBeHidden();
  const trigger = page.getByRole('button',{name:'Document options'});
  await trigger.focus();
  await page.keyboard.press('ArrowDown');
  const dialog = page.getByRole('dialog',{name:'Document options'});
  await expect(dialog).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('button',{name:'View as text'})).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(trigger).toBeFocused();
  await expect(dialog).toBeHidden();
  await trigger.click();
  await expect(dialog).toBeVisible();
  await expect(dialog).toBeFocused();
  await page.screenshot({path:testInfo.outputPath(`review-options-${width}.png`)});
  await page.getByRole('banner').getByText('cortex',{exact:true}).click();
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();
  await page.getByRole('heading',{name:'Long document',exact:true}).scrollIntoViewIfNeeded();
  await page.screenshot({path:testInfo.outputPath(`review-initial-${width}.png`)});
  await page.getByRole('button',{name:'Show documents'}).click();
  await page.getByRole('button',{name:'Reject',exact:true}).click();
  await page.getByLabel('Reason',{exact:true}).fill('Retained response draft');
  await page.getByRole('region', { name: 'Review decisions', exact: true }).locator('input[type=file]').setInputFiles({name:'notes.md',mimeType:'text/markdown',buffer:Buffer.from('Review annotations')});
  await expect(page.locator('.review-actions')).toContainText('notes.md');
  await page.getByRole('button',{name:'Hide documents'}).click();
  await page.getByRole('button',{name:'Show documents'}).click();
  await expect(page.getByLabel('Reason',{exact:true})).toHaveText('Retained response draft');
  await expect(page.locator('.review-actions')).toContainText('notes.md');
  await geometry(page);
  await page.getByRole('heading',{name:'Long document',exact:true}).scrollIntoViewIfNeeded();
  await page.screenshot({path:testInfo.outputPath(`review-navigation-response-${width}.png`)});
  const details = page.locator('.review-selected-details');
  const download = details.getByRole('link',{name:'Download'});
  await download.scrollIntoViewIfNeeded();
  await expect(download).toBeInViewport();
  await expect(details).toContainText('Fixture metadata after document body');
  await page.screenshot({path:testInfo.outputPath(`review-metadata-${width}.png`)});
});
