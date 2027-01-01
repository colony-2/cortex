import { test, expect, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { jobIdentity, mockCells } from './helpers/cells';
import { originalRequest, storyLink } from './helpers/inbox';
const at='2026-11-09T00:00:00Z';
const nodes=[
 {tenant_id:'demo',job_id:'root',job_type:'recipe',cell:'cortex',status:'ACTIVE',title:'Plan the DAG improvements',created_at:'2026-11-12T08:58:00Z'},
 {tenant_id:'demo',job_id:'middle',parent_job_id:'root',job_type:'generic',cell:'jobdb',status:'COMPLETED',prompt:'Validate compact records',created_at:'2026-11-12T09:01:48Z',archived_at:'2026-11-12T09:07:20Z',store:'ARCHIVED'},
 {tenant_id:'demo',job_id:'entry',parent_job_id:'middle',job_type:'recipe',cell:'c2j',status:'READY',goal_id:'goal',title:'Build the readable family graph',prompt:'Full prompt <script>literal</script> 雪',created_at:'2026-11-12T09:00:10Z',completion_status:'failed_app'},
 {tenant_id:'demo',job_id:'sibling',parent_job_id:'root',job_type:'recipe',cell:'root',status:'COMPLETED',completion_status:'success',title:'Review graph changes',created_at:'2026-11-12T09:02:00Z',archived_at:'2026-11-12T09:10:00Z'},
];
let fail=false, missing=false, large=false, repeated=false, longPrompt=false;
test.beforeEach(async({page})=>{
 fail=false;missing=false;large=false;repeated=false;longPrompt=false;
 await page.clock.setFixedTime(new Date('2026-11-12T09:18:42Z'));
 await page.context().addCookies([{name:'colony2:user:email',value:'test@example.com',url:'http://127.0.0.1:15176'}]);
 await page.addInitScript(()=>{(window as any).EventSource=class{close(){}addEventListener(){}removeEventListener(){}};});
 await page.route('**/api/**',async route=>{
  const u=new URL(route.request().url());
  if(u.pathname==='/api/projects')return route.fulfill({json:[{tenant_id:'demo'}]});
  if(u.pathname.endsWith('/tree-waits')) {const id=u.pathname.split('/').at(-2)!;return route.fulfill({json:{consumer:{tenant_id:'demo',job_id:id},waits:[],issues:[],observed_at:at,consumer_snapshot:{state:'available',observed_at:at,status:'READY'}}});}
  const match=u.pathname.match(/\/jobs\/([^/]+)\/(tree-node|tree-children)$/);
  if(match){const id=decodeURIComponent(match[1]);const graphNodes = longPrompt ? nodes.map(node => node.job_id === 'entry' ? {...node,prompt:'Prompt opening. '+'Context for this job '.repeat(35)+'END OF PROMPT'} : node) : nodes;
   if(match[2]==='tree-node'){const node=graphNodes.find(n=>n.job_id===id);return route.fulfill(missing||!node?{status:404,json:{error:'unavailable'}}:{json:{node,observed_at:at}});}
   if(large&&id==='root')return route.fulfill({json:{nodes:Array.from({length:1001},(_,i)=>({tenant_id:'demo',job_id:'wide-'+i,parent_job_id:'root',job_type:'generic',status:'READY'})),observed_at:at,next_page_token:'unconsumed'}});
   if(repeated&&id==='root')return route.fulfill({json:{nodes:[],observed_at:at,next_page_token:'repeated'}});
   if(fail&&id==='root')return route.fulfill({status:503,json:{error:'private backend error'}});
   return route.fulfill({json:{nodes:graphNodes.filter(n=>n.parent_job_id===id),observed_at:at}});
  }
  if(u.pathname.endsWith('/input-artifacts')) return route.fulfill({json:{artifacts:[]}});
  if(u.pathname.endsWith('/jobs/entry/conversation')) return route.fulfill({json:{tenant_id:'demo',job_id:'entry',entries:[],completeness:'complete'}});
  if(u.pathname.endsWith('/story')) return route.fulfill({json:{...jobIdentity,job_id:'entry',status:'completed',root:{id:'root',kind:'recipe',title:'Tree story',status:'completed',path:[],attempt:1,children:[]}}});
  if(u.pathname.endsWith('/jobs/entry'))return route.fulfill({json:{...jobIdentity,tenant_id:'demo',job_id:'entry',job_type:'recipe',status:'READY',store:'ACTIVE'}});
  return route.fulfill({json:[]});
 });
});
test('TREE-001,012,013,014,017,020,021,030 diagram and loaded search preserve entry route',async({page})=>{
 await page.goto('/project/demo/jobs/entry/tree');
 await expect(page.getByRole('region',{name:'Discovery coverage'})).toContainText('4 loaded jobs');
 await expect(page.getByText('Discovery finished',{exact:false})).toBeVisible();
 await expect(page.locator('path[data-parent="middle"][data-child="entry"]')).toHaveCount(1);
 await expect(page.locator('path[data-parent="root"]')).toHaveCount(2);
 const diagram=page.getByLabel('Execution diagram');
 await diagram.getByRole('button',{name:'Review graph changes · root',exact:false}).click();
 const details=page.getByRole('complementary',{name:'Selected job details'});
 await expect(details).toContainText('success');await expect(page).toHaveURL(/entry\/tree$/);
 await page.getByRole('button',{name:'Toggle branch Plan the DAG improvements'}).click();
 await expect(diagram.getByRole('button',{name:'Review graph changes · root',exact:false})).toHaveCount(0);
 await page.getByRole('searchbox',{name:'Search loaded jobs'}).fill('c2j');
 await expect(diagram.locator('path[data-child="entry"]')).toHaveCount(1);
 await page.getByRole('searchbox',{name:'Search loaded jobs'}).fill('');
 await page.getByRole('button',{name:'Find opened job'}).click();await expect(details).toContainText('Entry' .toLowerCase());
 await page.getByRole('button',{name:'Zoom in'}).click();await expect(page.getByLabel('Zoom',{exact:true})).toContainText('120%');
 await page.getByRole('button',{name:'Fit',exact:true}).click();
 await expect(details).toContainText('No children found in this traversal');
 await expect(page.getByRole('region',{name:'Discovery coverage'})).toContainText(at);
 if(process.env.CORTEX_TREE_SCREENSHOTS){mkdirSync(process.env.CORTEX_TREE_SCREENSHOTS,{recursive:true});await page.screenshot({path:process.env.CORTEX_TREE_SCREENSHOTS+'/desktop.png',fullPage:true});}
 await page.getByRole('button',{name:'Refresh tree'}).click();await expect(page.getByRole('region',{name:'Discovery coverage'})).toContainText('4 loaded jobs');
});
test('TREE-015,016 keyboard opens and closes the phone job details', async ({page}) => {
 await page.setViewportSize({width:390,height:844});
 await page.goto('/project/demo/jobs/entry/tree');
 const diagram = page.getByLabel('Execution diagram');
 const middle = diagram.getByRole('button', {name:/Validate compact records · jobdb/});
 await middle.focus();
 await page.keyboard.press('Enter');
 const details = page.getByRole('complementary',{name:'Selected job details'});
 await expect(details).toContainText('Generic job summary');
 await expect(details.getByRole('link',{name:'Open thread'})).toHaveAttribute('href','/project/demo/jobs/middle');
 await expect(diagram).toBeHidden();
 const back = details.getByRole('button',{name:'Back to graph'});
 await expect(back).toBeFocused();
 await back.press('Space');
 await expect(diagram).toBeVisible();
 await expect(middle).toBeFocused();
 await expect(diagram.locator('[aria-pressed]')).toHaveCount(0);
});
test('TREE-009,012 failure keeps entry and retry recovers',async({page})=>{
 fail=true;await page.goto('/project/demo/jobs/entry/tree');await expect(page.getByText('Partial discovery',{exact:true})).toBeVisible();
 const outline=page.getByLabel('Execution diagram');await outline.getByRole('button',{name:'Plan the DAG improvements · cortex',exact:false}).click();
 await expect(page.getByRole('complementary',{name:'Selected job details'})).toContainText('Child page unavailable');fail=false;
 await page.getByRole('button',{name:'Retry child page'}).click();await expect(page.getByRole('region',{name:'Discovery coverage'})).toContainText('4 loaded jobs');
});
test('TREE-008 unavailable entry offers retry and back with no fabricated graph',async({page})=>{
 missing=true;await page.goto('/project/demo/jobs/entry/tree');await expect(page.getByRole('alert')).toContainText('Entry job unavailable');await expect(page.getByLabel('Execution diagram')).toHaveCount(0);
 await expect(page.getByRole('link',{name:'Back to jobs'})).toHaveAttribute('href','/project/demo/jobs');missing=false;await page.getByRole('button',{name:'Retry entry'}).click();await expect(page.getByText('Discovery finished',{exact:false})).toBeVisible();await expect(page.getByLabel('Execution diagram')).toBeVisible();
});

test('TREE-015,018 story opens and returns to original tree entry',async({page})=>{
 await page.goto('/project/demo/jobs/entry/tree');
 await expect(page.getByText('Discovery finished',{exact:false})).toBeVisible();
 await page.getByRole('complementary',{name:'Selected job details'}).getByRole('link',{name:'Open thread'}).click();
 await expect(page).toHaveURL(/entry$/);
 await expect(await storyLink(page,'Graph')).toHaveAttribute('href','/project/demo/jobs/entry?tab=dag');
 const returnLink = await storyLink(page,'Return to Graph');
 if(process.env.CORTEX_TREE_SCREENSHOTS){mkdirSync(process.env.CORTEX_TREE_SCREENSHOTS,{recursive:true});await page.screenshot({path:process.env.CORTEX_TREE_SCREENSHOTS+'/dag-story-actions.png',fullPage:true,animations:'disabled'});}
 await returnLink.click();
 await expect(page).toHaveURL(/entry\?tab=dag$/);
 await expect(page.getByRole('region',{name:'Discovery coverage'})).toContainText('4 loaded jobs');
});

test('TREE-010,012 node limits retain loaded jobs and expose branch entry',async({page})=>{
 large=true;await page.goto('/project/demo/jobs/root/tree');
 await expect(page.getByRole('region',{name:'Discovery coverage'})).toContainText('1000 loaded jobs');
 const details=page.getByRole('complementary',{name:'Selected job details'});
 await expect(details).toContainText('Node limit; page records omitted');
 await expect(details.getByRole('link',{name:'Open branch as entry'})).toHaveAttribute('href','/project/demo/jobs/root?tab=dag');
 await expect(page.getByText('Partial discovery',{exact:true})).toBeVisible();
});
test('TREE-005,012 repeated empty continuation is incomplete rather than empty exhaustion',async({page})=>{
 repeated=true;await page.goto('/project/demo/jobs/root/tree');
 const details=page.getByRole('complementary',{name:'Selected job details'});
 await expect(details).toContainText('Repeated cursor; incomplete branch');
 await expect(details).not.toContainText('No children found in this traversal');
 await expect(page.getByText('Partial discovery',{exact:true})).toBeVisible();
});

test('TREE-021 singleton claims exhaustion only after a successful child listing',async({page})=>{
 let release!:()=>void;const gate=new Promise<void>(resolve=>release=resolve);
 await page.route('**/jobs/root/tree-children?*',async route=>{await gate;await route.fulfill({json:{nodes:[],observed_at:at}});});
 await page.goto('/project/demo/jobs/root/tree');
 const details=page.getByRole('complementary',{name:'Selected job details'});
 await expect(details).toBeVisible();await expect(details).not.toContainText('No children found in this traversal');
 await expect(page.getByRole('region',{name:'Discovery coverage'})).toContainText('Discovering');
 release();await expect(details).toContainText('No children found in this traversal');await expect(details).toContainText('No recorded parent');
 await expect(page.getByRole('region',{name:'Discovery coverage'})).toContainText('1 loaded jobs');
});
test('TREE-007 unavailable ancestor remains a boundary without inferred bridge edges',async({page})=>{
 await page.route('**/jobs/root/tree-node',route=>route.fulfill({status:404,json:{error:'Unavailable'}}));
 await page.goto('/project/demo/jobs/entry/tree');
 await expect(page.getByRole('region',{name:'Discovery coverage'})).toContainText('Ancestor unavailable; known component retained');
 await expect(page.locator('path[data-parent="middle"][data-child="entry"]')).toHaveCount(1);
 await expect(page.locator('path[data-parent="root"]')).toHaveCount(0);
 await expect(page.getByRole('region',{name:'Discovery coverage'})).toContainText('2 loaded jobs');
});

test('DAG-01,02,04,05,08,15 embedded DAG discovers lazily and retains local state', async ({page}) => {
 let discoveries = 0;
 let entryReads = 0;
 page.on('request', request => {
  if (/tree-(node|children)/.test(request.url())) discoveries++;
  if (new URL(request.url()).pathname.endsWith('/jobs/entry/tree-node')) entryReads++;
 });
 longPrompt = true;
 await page.goto('/project/demo/jobs/entry');
 await expect(page.getByRole('tab',{name:'Thread',exact:true})).toHaveAttribute('aria-selected','true');
 expect(discoveries).toBe(0);
 await page.getByRole('tab',{name:'Graph',exact:true}).click();
 await expect(page).toHaveURL(/\/demo\/jobs\/entry\?tab=dag$/);
 await expect(page.getByText('Discovery finished',{exact:false})).toBeVisible();
 expect(discoveries).toBeGreaterThan(0);
 const panel = page.getByRole('tabpanel',{name:'Graph',exact:true});
 const zoom = panel.getByRole('group',{name:'Graph zoom'});
 await expect(zoom.getByRole('button')).toHaveCount(4);
 await expect(panel.getByText('Recorded submission family', {exact:false})).toHaveCount(0);
 const detail=panel.getByRole('complementary',{name:'Selected job details'});
 await expect(detail.getByText(/END OF PROMPT/)).toHaveCount(0);
 await detail.getByRole('button',{name:'Show more',exact:true}).click();
 await expect(detail.getByText(/END OF PROMPT/)).toBeVisible();
 const diagram = panel.getByLabel('Execution diagram');
 const diagramTop = (await diagram.boundingBox())!.y;
 await detail.hover();
 await page.mouse.wheel(0, 150);
 await expect.poll(() => detail.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
 expect((await diagram.boundingBox())!.y).toBe(diagramTop);
 await expect(page.getByRole('region', { name: 'Related jobs' })).toHaveCount(0);
 await zoom.getByRole('button',{name:'Related jobs'}).click();
 const relationships = page.getByRole('dialog',{name:'Job relationships',exact:true});
 await expect(relationships.getByRole('region',{name:'Related jobs'})).toBeVisible();
 await relationships.getByRole('button',{name:'Close',exact:true}).click();
 await expect(relationships).toBeHidden();
 await expect(panel.getByRole('link',{name:'Back to jobs'})).toHaveCount(0);
 await panel.getByLabel('Execution diagram').getByRole('button',{name:'Review graph changes · root',exact:false}).click();
 await expect(page).toHaveURL(/entry\?tab=dag$/);
 await expect(detail.getByRole('link',{name:'Open thread'})).toHaveAttribute('href','/project/demo/jobs/sibling');
 await panel.getByRole('button',{name:'Zoom in'}).click();
 await panel.getByRole('button',{name:'Toggle branch Plan the DAG improvements'}).click();
 await panel.getByRole('searchbox').fill('c2j');
 const scroll=await panel.getByLabel('Execution diagram').evaluate(e=>{e.scrollLeft=120;e.scrollTop=40;return {left:e.scrollLeft,top:e.scrollTop};});
 expect(scroll.left).toBeGreaterThan(0);
 expect(scroll.top).toBeGreaterThan(0);
 const count=discoveries;
 expect(entryReads).toBe(1);
 await page.getByRole('tab',{name:'Trace',exact:true}).click();
 expect(discoveries).toBe(count);
 await page.goBack();
 await expect(page.getByRole('tab',{name:'Graph',exact:true})).toHaveAttribute('aria-selected','true');
 await expect.poll(() => entryReads).toBe(2);
 await expect(panel.getByText('Discovery finished',{exact:false})).toBeVisible();
 await expect(panel.getByLabel('Zoom',{exact:true})).toHaveText('120%');
 await expect(panel.getByRole('searchbox')).toHaveValue('c2j');
 expect(await panel.getByLabel('Execution diagram').evaluate(e=>({left:e.scrollLeft,top:e.scrollTop}))).toEqual(scroll);
 await expect(detail).toContainText('sibling');
 await panel.getByRole('searchbox').fill('');
 await expect(panel.getByRole('button',{name:'Toggle branch Plan the DAG improvements'})).toHaveAttribute('aria-expanded','false');
 expect(entryReads).toBe(2);
 await panel.getByRole('button',{name:'Toggle branch Plan the DAG improvements'}).click();
 if(process.env.CORTEX_TREE_SCREENSHOTS) await page.screenshot({path:process.env.CORTEX_TREE_SCREENSHOTS+'/embedded-desktop.png',fullPage:true});
 await page.setViewportSize({width:390,height:844});
 await expect(page.getByRole('button',{name:'Close graph'})).toBeVisible();
 await expect(page.getByRole('button',{name:'Open navigation',exact:true})).toHaveCount(0);
 await expect(panel.getByLabel('Execution diagram')).toBeVisible();
 await expect(panel.getByRole('complementary',{name:'Selected job details'})).toHaveCount(0);
 await expect(panel.getByRole('group',{name:'Graph zoom'})).toHaveCount(0);
});

test('DAG-06 interrupted entry aborts on tab departure and resumes', async ({page}) => {
 let release!:()=>void; const gate=new Promise<void>(r=>release=r); let calls=0; let resumed=false;
 let obsoleteSettled!:()=>void; const obsolete = new Promise<void>(resolve=>obsoleteSettled=resolve);
 await page.route('**/jobs/entry/tree-node',async route=>{
  const interrupted = !resumed;
  calls++;
  if(interrupted) await gate;
  const node = interrupted ? {...nodes[2],title:'Obsolete entry response'} : nodes[2];
  await route.fulfill({json:{node,observed_at:at}}).catch(()=>{});
  if(interrupted) obsoleteSettled();
 });
 await page.goto('/project/demo/jobs/entry?tab=dag');
 await expect.poll(()=>calls).toBe(1);
 const initialCalls=calls;
 await page.getByRole('tab',{name:'Trace',exact:true}).click();
 await expect(page.locator('#job-panel-dag .tree-coverage')).toContainText('Partial discovery');
 expect(calls).toBe(1);
 resumed=true;
 await page.getByRole('tab',{name:'Graph',exact:true}).click();
 await expect(page.getByText('Discovery finished',{exact:false})).toBeVisible();
 release();
 await obsolete;
 await expect(page.getByRole('region',{name:'Discovery coverage'})).toContainText('4 loaded jobs');
 await expect(page.locator('[data-job-id="entry"] .tree-card-select')).toContainText(nodes[2].title!);
 expect(calls).toBe(initialCalls+1);
 if(process.env.CORTEX_TREE_SCREENSHOTS) await page.screenshot({path:process.env.CORTEX_TREE_SCREENSHOTS+'/resumed-discovery.png',fullPage:true});
});

test('DAG-07 identity changes dispose loaded state; DAG-09,10 recipe returns target original entry',async({page})=>{
 await page.goto('/project/demo/jobs/entry?tab=dag');
 await expect(page.getByText('Discovery finished',{exact:false})).toBeVisible();
 await page.getByLabel('Execution diagram').getByRole('button',{name:'Plan the DAG improvements · cortex',exact:false}).click();
 await page.getByRole('complementary',{name:'Selected job details'}).getByRole('link',{name:'Open thread'}).click();
 await expect(page).toHaveURL(/root$/);
 await (await storyLink(page,'Graph')).click();
 await expect(page.getByRole('region',{name:'Discovery coverage'})).toContainText('4 loaded jobs');
 await expect(page.getByRole('complementary',{name:'Selected job details'}).locator('dd').nth(1)).toHaveText('root');
 await expect(page.getByLabel('Zoom',{exact:true})).toHaveText('100%');
 await (await storyLink(page,'Return to Graph')).click();
 await expect(page).toHaveURL(/entry\?tab=dag$/);
 await expect(page.getByRole('region',{name:'Discovery coverage'})).toContainText('4 loaded jobs');
});

 test('DAG-17,18 shows the run summary in Trace and attachments in the thread',async({page})=>{
  const prompt = 'Build the readable family graph from the retained job history.';
  const job = {...jobIdentity,...nodes[2],store:'ACTIVE',prompt};
  await page.route(url => url.pathname === '/api/projects/demo/jobs/entry', route => route.fulfill({json:job}));
  await page.route('**/api/projects/demo/jobs/entry/conversation?*', route => route.fulfill({json:{
   tenant_id:'demo',job_id:'entry',entries:[],snapshot_token:'dag-entry',completeness:'complete',input_artifacts:[],
   activity:{availability:'available',value:job},
  }}));
  await page.goto('/project/demo/jobs/entry?tab=summary');
  const summary=page.getByRole('tabpanel',{name:'Trace',exact:true});
  await expect(summary.getByRole('heading',{name:'Run Summary'})).toBeVisible();
  await expect(summary.locator('details')).toHaveCount(0);
  await expect(summary.locator('.story-summary-disclosure').getByText('COMPLETED', {exact:true})).toBeVisible();
  await expect(summary.getByRole('tree')).toBeVisible();
  await expect(page.getByRole('tab',{name:'Summary',exact:true})).toHaveCount(0);
  if(process.env.CORTEX_TREE_SCREENSHOTS) await page.screenshot({path:process.env.CORTEX_TREE_SCREENSHOTS+'/summary-direct.png',fullPage:true});
  await page.getByRole('tab',{name:'Thread',exact:true}).click();
  const request = await originalRequest(page);
  await expect(request).toBeVisible();
  await expect(request).toContainText(prompt);
  await expect(page.getByText('Checking attachments…')).toHaveCount(0);
  await expect(page.getByRole('region',{name:'Input attachments'})).toHaveCount(0);
  if(process.env.CORTEX_TREE_SCREENSHOTS) await page.screenshot({path:process.env.CORTEX_TREE_SCREENSHOTS+'/input-artifacts-direct.png',fullPage:true});
 });

test('DAG-09,10 generic entry keeps standalone return navigation',async({page})=>{
 await page.goto('/project/demo/jobs/middle/tree');
 await expect(page.getByText('Discovery finished',{exact:false})).toBeVisible();
 await page.getByLabel('Execution diagram').getByRole('button',{name:'Build the readable family graph · c2j',exact:false}).click();
 await page.getByRole('complementary',{name:'Selected job details'}).getByRole('link',{name:'Open thread'}).click();
 const returnLink = await storyLink(page,'Return to Graph');
 await expect(returnLink).toHaveAttribute('href','/project/demo/jobs/middle/tree');
 await returnLink.click();
 await expect(page).toHaveURL('/project/demo/jobs/middle/tree');
 await expect(page.getByRole('region',{name:'Discovery coverage'})).toContainText('4 loaded jobs');
});

test('DAG-07 a tenant history change starts a fresh workspace',async({page})=>{
 await page.route('**/projects/other/jobs/entry/tree-node',route=>route.fulfill({json:{node:{tenant_id:'other',job_id:'entry',job_type:'recipe',status:'READY'},observed_at:at}}));
 await page.route('**/projects/other/jobs/entry/tree-children?*',route=>route.fulfill({json:{nodes:[],observed_at:at}}));
 await page.goto('/project/demo/jobs/entry?tab=dag');
 await expect(page.getByRole('region',{name:'Discovery coverage'})).toContainText('4 loaded jobs');
 await page.getByRole('button',{name:'Zoom in'}).click();
 await page.getByRole('searchbox',{name:'Search loaded jobs'}).fill('saved');
 await page.evaluate(()=>{history.pushState(null,'','/project/other/jobs/entry?tab=dag');dispatchEvent(new PopStateEvent('popstate'));});
 await expect(page.getByRole('region',{name:'Discovery coverage'})).toContainText('1 loaded jobs');
 await expect(page.getByRole('complementary',{name:'Selected job details'}).locator('dd').first()).toHaveText('other');
 await expect(page.getByLabel('Zoom',{exact:true})).toHaveText('100%');
 await expect(page.getByRole('searchbox',{name:'Search loaded jobs'})).toHaveValue('');
 await expect(page.getByLabel('Execution diagram').getByRole('button',{name:'Review graph changes · root',exact:false})).toHaveCount(0);
});

async function checkGeometry(page: Page) {
 const result=await page.evaluate(()=>{
  const cards=[...document.querySelectorAll<HTMLElement>('.tree-card')];
  const boxes=new Map(cards.map(card=>[card.dataset.jobId!,card.getBoundingClientRect()]));
  const errors:string[]=[];
  for(const path of document.querySelectorAll<SVGPathElement>('.tree-canvas path')) {
   const parent=boxes.get(path.dataset.parent!)!,child=boxes.get(path.dataset.child!)!;
   const matrix=path.getScreenCTM()!;
   const start=path.getPointAtLength(0).matrixTransform(matrix),end=path.getPointAtLength(path.getTotalLength()).matrixTransform(matrix);
   const close=(a:number,b:number)=>Math.abs(a-b)<=2;
   if(!close(start.x,parent.right)||!close(start.y,parent.y+parent.height/2)||!close(end.x,child.left)||!close(end.y,child.y+child.height/2)) errors.push('Endpoint mismatch '+path.dataset.child);
   if(parent.right>=child.left)errors.push('Non-horizontal family '+path.dataset.child);
   // Sample the actual rendered path: no portion may enter any card interior.
   for(let d=0;d<=path.getTotalLength();d+=2) {
    const point=path.getPointAtLength(d).matrixTransform(matrix);
    if([...boxes.values()].some(b=>point.x>b.left+2&&point.x<b.right-2&&point.y>b.top+2&&point.y<b.bottom-2)) {errors.push('Card intersection '+path.dataset.child);break;}
   }
  }
  const scale=Number(document.querySelector('.tree-canvas')!.getAttribute('style')!.match(/scale\(([^)]+)/)![1]);
  for(const card of cards) {
   const b=card.getBoundingClientRect();
   if(Math.abs(b.width-272*scale)>2||Math.abs(b.height-228*scale)>2)errors.push('Unbounded card '+card.dataset.jobId);
   const button=card.querySelector('button')!.getBoundingClientRect();
   if(button.bottom>b.bottom+1||button.right>b.right+1)errors.push('Button overflow '+card.dataset.jobId);
  }
  return {errors,edges:document.querySelectorAll('.tree-canvas path').length,cards:cards.length};
 });
 expect(result.errors).toEqual([]);expect(result.cards).toBeGreaterThan(0);return result;
}
async function capture(page:Page,name:string) {
 if(!process.env.CORTEX_TREE_SCREENSHOTS)return;
 mkdirSync(process.env.CORTEX_TREE_SCREENSHOTS,{recursive:true});
 await page.screenshot({path:`${process.env.CORTEX_TREE_SCREENSHOTS}/${name}.png`,fullPage:!name.endsWith('confirmation'),animations:'disabled'});
}
for(const size of [{width:1600,height:1000},{width:844,height:390}]) {
 test(`DAGUI-006,008,018,025–032 rendered graph geometry, markers and controls ${size.width}`,async({page})=>{
  await page.setViewportSize(size);
  let reads=0;page.on('request',r=>{if(/tree-(node|children)/.test(r.url()))reads++;});
  await page.goto('/project/demo/jobs/entry/tree');
  await expect(page.getByText('Discovery finished',{exact:false})).toBeVisible();
  const entry=page.locator('.tree-card[data-job-id="entry"]'),root=page.locator('.tree-card[data-job-id="root"]');
  const details=page.getByRole('complementary');
  await expect(entry.locator('.tree-card-select')).toHaveAttribute('aria-pressed','true');
  await expect(entry).toContainText('Submitted +2m 10s');await expect(entry).toContainText('Age 18m 32s');
  await expect(entry).toContainText('Ready');await expect(entry).not.toContainText('Failed');
  await expect(page.locator('.tree-outline')).toHaveCount(0);
  expect((await checkGeometry(page)).edges).toBe(3);
  const fill=await entry.evaluate(e=>getComputedStyle(e).backgroundColor);
  expect(fill).toBe('rgb(230, 244, 255)');
  await expect(details.getByRole('link',{name:'Open thread'})).toHaveAttribute('href','/project/demo/jobs/entry');
  await expect(details.getByRole('link',{name:'Open thread'})).toHaveClass('tree-detail-action');
  await page.getByRole('button',{name:'Fit',exact:true}).click();await checkGeometry(page);
  await capture(page,`dag-${size.width}`);
  await root.locator('.tree-card-select').focus();await page.keyboard.press('Enter');
  await expect(root.locator('.tree-card-select')).toHaveAttribute('aria-pressed','true');
  await expect(entry).toHaveClass(/tree-entry/);await expect(entry).toContainText('Opened job');
  await expect(entry.locator('.tree-card-select')).toHaveAttribute('aria-pressed','false');
  await capture(page,`selection-${size.width}`);
  await root.locator('.tree-branch').focus();await page.keyboard.press('Enter');
  await expect(page.locator('.tree-card')).toHaveCount(1);expect((await checkGeometry(page)).edges).toBe(0);
  const before=reads;
  await page.getByRole('searchbox',{name:'Search loaded jobs'}).fill('literal');await expect(page.locator('.tree-card')).toHaveCount(4);
  await expect(entry).toHaveClass(/tree-match/);expect(await entry.evaluate(e=>getComputedStyle(e).backgroundColor)).toBe(fill);
  expect(reads).toBe(before);await checkGeometry(page);
  await page.getByRole('searchbox',{name:'Search loaded jobs'}).fill('readable family');await expect(page.getByText('1 loaded matches')).toBeVisible();expect(reads).toBe(before);
  await page.getByRole('searchbox',{name:'Search loaded jobs'}).fill('');await expect(page.locator('.tree-card')).toHaveCount(1);
  await page.getByRole('button',{name:'Find opened job'}).focus();await page.keyboard.press('Enter');
  await expect(entry.locator('.tree-card-select')).toBeFocused();await expect(entry.locator('.tree-card-select')).toHaveAttribute('aria-pressed','true');
  await expect(entry.locator('.tree-card-select')).toBeInViewport();await checkGeometry(page);
  await page.getByRole('button',{name:'Zoom in'}).click();await checkGeometry(page);
  await page.getByRole('button',{name:'Zoom out'}).click();await checkGeometry(page);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
  if(size.width<500) {
   const graph=await page.getByLabel('Execution diagram').boundingBox(),detail=await details.boundingBox();
   expect(detail!.y).toBeGreaterThanOrEqual(graph!.y+graph!.height);
  }
  await expect(page).toHaveURL(/entry\/tree$/);
 });
}
test('DAGUI-019,024 ancestor retry keeps honest unavailable timing and recovers root',async({page})=>{
 let blocked=true;
 await page.route('**/jobs/root/tree-node',r=>r.fulfill(blocked?{status:404,json:{error:'unavailable'}}:{json:{node:nodes[0],observed_at:at}}));
 await page.goto('/project/demo/jobs/entry/tree');
 await expect(page.getByText('Partial discovery',{exact:true})).toBeVisible();
 const entry=page.locator('.tree-card[data-job-id="entry"]');
 await expect(entry).toContainText('Submitted Unavailable');await expect(entry).toContainText('Age 18m 32s');
 await capture(page,'partial-ancestry');
 // Partial coverage can render before the current traversal has finished.
 // Keep the fixture unavailable until the manual retry can actually start.
 const resume=page.getByRole('button',{name:'Resume discovery'});
 await expect(resume).toBeEnabled();blocked=false;await resume.click();
 await expect(page.getByText('Discovery finished',{exact:false})).toBeVisible();await expect(entry).toContainText('Submitted +2m 10s');
});
test('DAGUI-027 bounded long Unicode and multiline text, missing optional fields, unavailable timing',async({page})=>{
 await page.route('**/jobs/entry/tree-node',r=>r.fulfill({json:{node:{...nodes[2],title:'Long title 雪 🌳\n'.repeat(80),prompt:'full prompt'},observed_at:at}}));
 await page.route('**/jobs/middle/tree-children?*',r=>r.fulfill({json:{nodes:[],observed_at:at}}));
 await page.route('**/jobs/root/tree-node',r=>r.fulfill({json:{node:{...nodes[0],created_at:undefined},observed_at:at}}));
 await page.goto('/project/demo/jobs/entry/tree');
 await expect(page.getByText('Discovery finished',{exact:false})).toBeVisible();
 await checkGeometry(page);
 await expect(page.locator('.tree-card[data-job-id="entry"] strong')).toHaveText('Long title 雪 🌳\n'.repeat(80).trim());
 await expect(page.locator('.tree-card[data-job-id="entry"]')).toContainText('Submitted Unavailable');
 await capture(page,'unavailable-long-text');
});

for(const stage of ['ancestor','child-page']) {
 test(`DAGUI-020 automatic ${stage} recovery preserves cursors and selection`,async({page})=>{
  let release!:()=>void;const gate=new Promise<void>(r=>release=r);
  let pending=0,resumed=false;const cursors:string[]=[];
  const pattern=stage==='ancestor'?'**/jobs/root/tree-node':'**/jobs/root/tree-children?*';
  await page.route(pattern,async route=>{
   const token=new URL(route.request().url()).searchParams.get('pageToken')||'';
   if(stage==='child-page') {
    cursors.push(token);
    if(!token) return route.fulfill({json:{nodes:[nodes[1]],next_page_token:'next',observed_at:at}});
   }
   pending++;if(!resumed)await gate;
   await route.fulfill({json:stage==='ancestor'?{node:nodes[0],observed_at:at}:{nodes:[nodes[3]],observed_at:at}}).catch(()=>{});
  });
  await page.goto('/project/demo/jobs/entry?tab=dag');await expect.poll(()=>pending).toBe(1);
  const entry=page.locator('.tree-card[data-job-id="entry"]');await entry.locator('.tree-card-select').click();
  await page.getByRole('tab',{name:'Trace',exact:true}).click();resumed=true;
  await page.getByRole('tab',{name:'Graph',exact:true}).click();
  await expect(page.getByText('Discovery finished',{exact:false})).toBeVisible();
  await expect(page.getByRole('region',{name:'Discovery coverage'})).toContainText('4 loaded jobs');
  await expect(entry.locator('.tree-card-select')).toHaveAttribute('aria-pressed','true');
  expect(pending).toBe(2);if(stage==='child-page')expect(cursors).toEqual(['','next','next']);
  release();
 });
}

for(const size of [{width:1600,height:1000},{width:390,height:844}]) {
 test(`DAG-REVIEW-001 initial hidden document discovers and reveals opened child on visibility ${size.width}`,async({page})=>{
  await page.setViewportSize(size);
  await page.addInitScript(()=>{
   const state=window as Window & {dagReviewVisibility?:DocumentVisibilityState};
   state.dagReviewVisibility='hidden';
   Object.defineProperty(document,'visibilityState',{configurable:true,get:()=>state.dagReviewVisibility});
  });
  let reads=0;
  page.on('request',request=>{if(/tree-(node|children)/.test(request.url()))reads++;});
  await page.goto('/project/demo/jobs/entry/tree');
  if(size.width < 768) await expect(closeGraph(page)).toBeVisible();
  else {
   await expect(page.getByRole('button',{name:'Resume discovery'})).toBeEnabled();
   const coverage = page.getByRole('region',{name:'Discovery coverage'});
   await coverage.getByText('Partial discovery',{exact:true}).click();
   await expect(coverage.getByText(/0 loaded jobs/)).toBeVisible();
  }
  expect(reads).toBe(0);await expect(page.locator('.tree-card')).toHaveCount(0);
  await capture(page,`initially-paused-${size.width}`);
  const visibility=(value:DocumentVisibilityState)=>page.evaluate(value=>{
   (window as Window & {dagReviewVisibility?:DocumentVisibilityState}).dagReviewVisibility=value;
   document.dispatchEvent(new Event('visibilitychange'));
  },value);
  await visibility('visible');
  if(size.width < 768) await expect(page.locator('.tree-card')).toHaveCount(4);
  else {
   await expect(page.getByText('Discovery finished',{exact:false})).toBeVisible();
   await expect(page.getByRole('region',{name:'Discovery coverage'})).toContainText('4 loaded jobs');
  }
  await expect(page.locator('.tree-card[data-job-id="root"]')).toHaveCount(1);
  await expect(page.locator('.tree-card[data-job-id="middle"]')).toHaveCount(1);
  const opened=page.locator('.tree-card[data-job-id="entry"] .tree-card-select');
  if(size.width < 768) await expect(opened).not.toHaveAttribute('aria-pressed');
  else await expect(opened).toHaveAttribute('aria-pressed','true');
  await expect(opened).toBeInViewport();
  await expect(opened).not.toBeFocused();await expect(opened).toContainText('Submitted +2m 10s');
  expect((await checkGeometry(page)).edges).toBe(3);
  await capture(page,`initial-visibility-${size.width}`);
  const completedReads=reads;
  await visibility('hidden');await visibility('visible');
  await expect(page.getByRole('button',{name:'Resume discovery'})).toHaveCount(0);
  expect(reads).toBe(completedReads);
 });
}

for (const route of ['tree','story?tab=dag']) for (const width of [1440,390]) {
 test(`selected job header icons support tooltips and keyboard use in ${route} at ${width}px`,async({page})=>{
  await page.setViewportSize({width,height:1000});
  await page.route('**/jobs/entry/tree-node',r=>r.fulfill({json:{node:{...nodes[2],status:'ACTIVE'},observed_at:at}}));
  await page.route('**/jobs/*/tree-children?*',r=>{
   const id=new URL(r.request().url()).pathname.split('/').at(-2);
   return r.fulfill({json:{nodes:nodes.filter(n=>n.parent_job_id===id).map(n=>n.job_id==='entry'?{...n,status:'ACTIVE'}:n),observed_at:at}});
  });
  await page.goto(route === 'tree' ? '/project/demo/jobs/entry/tree' : '/project/demo/jobs/entry?tab=dag');
  if (width < 768) await entryFace(page).click();
  await expect(page.getByText('Discovery finished',{exact:false})).toBeVisible();
  const details=page.getByRole('complementary',{name:'Selected job details'});
  await expect(details.locator('.tree-detail-status')).toHaveText('Running');
  const actions=details.getByRole('group',{name:'Selected job actions'});
  const cancel=actions.getByRole('button',{name:'Cancel job',exact:true});
  const thread=actions.getByRole('link',{name:'Open thread',exact:true});
  await expect(thread).toHaveAttribute('href','/project/demo/jobs/entry');
  expect(await details.locator('dl').evaluate(dl=>!!(dl.compareDocumentPosition(document.querySelector('.tree-detail-actions')!)&Node.DOCUMENT_POSITION_PRECEDING))).toBe(true);
  const measured=[details,actions,cancel,thread];
  // Async discovery can briefly replace the pane; measure a complete visible frame.
  await expect.poll(async()=>Promise.all(measured.map(e=>e.boundingBox()))).not.toContain(null);
  const boxes=await Promise.all(measured.map(e=>e.boundingBox()));
  const [pane,group,...controls]=boxes;
  expect(Math.abs(group!.x+group!.width-(pane!.x+pane!.width-(width<768?16:17)))).toBeLessThanOrEqual(1);
  const heading = await details.getByRole('heading', {name:'Selected job'}).boundingBox();
  expect(group!.y).toBeLessThanOrEqual(heading!.y + heading!.height + 8);
  const [cancelBox, threadBox] = controls;
  expect(cancelBox!.width).toBeGreaterThanOrEqual(30);
  expect(cancelBox!.height).toBeGreaterThanOrEqual(30);
  expect(threadBox!.width).toBe(width<768?44:32);
  expect(threadBox!.height).toBe(width<768?44:32);
  if (width < 768) {
   for (const action of await actions.locator('a, button').all()) {
    const box = await action.boundingBox();
    expect(box!.width).toBeGreaterThanOrEqual(44);
    expect(box!.height).toBeGreaterThanOrEqual(44);
   }
  }
  for (const control of [cancel,thread]) {
   await expect(control.locator('svg')).toHaveCount(1);expect(await control.textContent()).toBe('');
  }
  await page.mouse.move(0,0);
  await actions.getByRole('button',{name:'Archive',exact:true}).focus();
  await page.keyboard.press('Tab');await expect(cancel).toBeFocused();
  await expect(page.getByRole('tooltip',{name:'Cancel job',exact:true})).toBeVisible();
  await page.keyboard.press('Enter');await expect(page.getByRole('dialog')).toContainText('Job: entry');
  // The modal moves focus after its opening transition; Escape must originate inside it.
  await expect.poll(()=>page.locator('.ant-modal-wrap').evaluate(e=>e.contains(document.activeElement))).toBe(true);
  await page.keyboard.press('Escape');await expect(page.getByRole('dialog')).toHaveCount(0);await expect(cancel).toBeFocused();
  await page.keyboard.press('Tab');await expect(thread).toBeFocused();
  await expect(page.getByRole('tooltip',{name:'Open thread',exact:true})).toBeVisible();
  await capture(page,`job-actions-${width}-${route.startsWith('story')?'dag':'tree'}`);
  await thread.blur();await expect(page.getByRole('tooltip',{name:'Open thread',exact:true})).toBeHidden();
  if(process.env.CORTEX_TREE_SCREENSHOTS)await details.screenshot({path:`${process.env.CORTEX_TREE_SCREENSHOTS}/job-actions-pane-${width}-${route.startsWith('story')?'dag':'tree'}.png`,animations:'disabled'});
  await cancel.hover();await expect(page.getByRole('tooltip',{name:'Cancel job',exact:true})).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
  await thread.focus();
  await page.keyboard.press('Enter');await expect(page).toHaveURL('/project/demo/jobs/entry');
 });
}

for (const route of ['tree','story?tab=dag']) for (const width of [1440,390]) {
 test(`cancel selected generic job in ${route} at ${width}px without resetting the diagram`,async({page})=>{
  await page.setViewportSize({width,height:1000});
  const child={...nodes[1],status:width===390?'PENDING_JOBS':'CRASH_CONCERN',archived_at:undefined,store:'ACTIVE',completion_status:'failed_app'};
  let submitted=false, finished=false;
  let holdReloadListing=false;
  let releaseReloadListing!:()=>void;
  const reloadListing=new Promise<void>(resolve=>{releaseReloadListing=resolve;});
  const mutations:{tenant:string;job:string;reason:string}[]=[];
  await page.route('**/jobs/*/tree-node', async r=>{
   const id=new URL(r.request().url()).pathname.split('/').at(-2);
   const node=id==='middle' ? (finished?{...child,status:'COMPLETED',store:'ARCHIVED',archived_at:'2026-11-12T09:18:42Z',completion_status:'cancelled',cancellation:{sender:'operator@example.test',note:mutations[0]?.reason}}:child) : nodes.find(n=>n.job_id===id);
   await r.fulfill({json:{node,observed_at:at}});
  });
  // Listings intentionally keep old status; exact observations must win.
  await page.route('**/jobs/*/tree-children?*',async r=>{
   const id=new URL(r.request().url()).pathname.split('/').at(-2);
   if (holdReloadListing && id==='root') await reloadListing;
   return r.fulfill({json:{nodes:nodes.filter(n=>n.parent_job_id===id).map(n=>n.job_id==='middle'?(finished?{...child,status:'COMPLETED',completion_status:'cancelled'}:child):n),observed_at:at}});
  });
  await page.route('**/jobs/*/cancel',async r=>{
   expect(r.request().method()).toBe('POST');
   const path=new URL(r.request().url()).pathname;
   mutations.push({tenant:path.split('/')[3],job:path.split('/').at(-2)!,reason:r.request().postDataJSON().reason});
   submitted=true;await r.fulfill({status:204});
  });
  await page.goto(route === 'tree' ? '/project/demo/jobs/entry/tree' : '/project/demo/jobs/entry?tab=dag');
  const phone = width < 768;
  const card=page.locator('.tree-card[data-job-id="middle"]');
  if (phone) await card.getByRole('button',{name:'Toggle branch Validate compact records'}).click();
  else await expect(page.getByText('Discovery finished',{exact:false})).toBeVisible();
  await card.locator('.tree-card-select').click();
  const details=page.getByRole('complementary',{name:'Selected job details'});
  await expect(details).toContainText(width===390?'Waiting':'Job keeps failing');
  await expect(details.getByRole('link',{name:'Open thread'})).toHaveAttribute('href','/project/demo/jobs/middle');
  if (!phone) await card.getByRole('button',{name:'Toggle branch Validate compact records'}).click();
  await page.getByRole('searchbox',{name:'Search loaded jobs'}).fill('Review');
  if (!phone) await page.getByRole('button',{name:'Zoom in'}).click();
  await details.scrollIntoViewIfNeeded();
  await capture(page,`cancel-${width}-${route.startsWith('story')?'dag':'tree'}-selected`);
  const diagramScroll=await page.getByLabel('Execution diagram').evaluate(e=>[e.scrollLeft,e.scrollTop]);
  const trigger=details.getByRole('button',{name:'Cancel job'});await trigger.focus();await page.keyboard.press('Enter');
  const dialog=page.getByRole('dialog');
  await expect(dialog).toContainText('Tenant: demo');await expect(dialog).toContainText('Job: middle');
  await expect(dialog).toContainText('Child jobs already submitted will not be cancelled');
  await dialog.getByRole('textbox',{name:'Cancellation message (optional)'}).fill(' Stop selected job ');
  await expect(dialog).not.toHaveClass(/zoom-(appear|enter)/);
  await expect(page.locator('.ant-modal-mask')).not.toHaveClass(/fade-(appear|enter)/);
  if (width === 390) {
   await expect.poll(() => dialog.boundingBox()).toEqual({x:0,y:0,width,height:1000});
   await expect.poll(() => dialog.locator('.ant-modal-content').boundingBox()).toEqual({x:0,y:0,width,height:1000});
   const footer = (await dialog.locator('footer').boundingBox())!;
   expect(footer.y + footer.height).toBe(1000);
  } else {
   const bounds = (await dialog.boundingBox())!;
   expect(bounds.x).toBeGreaterThan(0);
   expect(bounds.width).toBeLessThan(width);
   expect(bounds.y).toBeGreaterThan(0);
  }
  await capture(page,`cancel-${width}-${route.startsWith('story')?'dag':'tree'}-confirmation`);
  if (width === 390) {
   await page.evaluate(() => {
    const viewport = window.visualViewport!;
    Object.defineProperty(viewport, 'height', { configurable: true, value: 280 });
    viewport.dispatchEvent(new Event('resize'));
    Object.defineProperty(viewport, 'offsetTop', { configurable: true, value: 35 });
    viewport.dispatchEvent(new Event('scroll'));
   });
   await expect.poll(() => dialog.locator('.ant-modal-content').boundingBox()).toEqual({x:0,y:35,width,height:280});
   const reason = dialog.getByRole('textbox',{name:'Cancellation message (optional)'});
   await expect(reason).toBeFocused();
   await expect(reason).toBeInViewport();
   const body = dialog.locator('.job-action-body');
   expect(await body.evaluate(element => element.scrollHeight > element.clientHeight)).toBe(true);
   const confirm = (await dialog.getByRole('button',{name: 'Send',exact:true}).boundingBox())!;
   expect(confirm.y + confirm.height).toBeLessThanOrEqual(315);
   expect(confirm.y).toBeGreaterThan(35);
  }
  await dialog.getByRole('button',{name: 'Send',exact:true}).focus();await page.keyboard.press('Enter');
  await expect(dialog).toHaveCount(0);expect(submitted).toBe(true);
  expect(mutations).toEqual([{tenant:'demo',job:'middle',reason:'Stop selected job'}]);
  await expect(details).toContainText('Cancellation requested');
  await expect(details.getByRole('button',{name:'Cancel job'})).toHaveCount(0);
  await expect(details.getByRole('heading',{name:'Selected job'})).toBeFocused();
  await expect(card).toContainText('Cancellation requested');
  expect(await page.getByLabel('Execution diagram').evaluate(e=>[e.scrollLeft,e.scrollTop])).toEqual(diagramScroll);
  await expect(page.getByRole('searchbox',{name:'Search loaded jobs'})).toHaveValue('Review');
  if (!phone) await expect(page.getByLabel('Zoom',{exact:true})).toHaveText('120%');
  await expect(card.locator('.tree-branch')).toHaveAttribute('aria-expanded','false');
  if (phone) await expect(card.locator('.tree-card-select')).not.toHaveAttribute('aria-pressed');
  else await expect(card.locator('.tree-card-select')).toHaveAttribute('aria-pressed','true');
  finished=true;await details.getByRole('button',{name:'Refresh status'}).click();
  await expect(details).toContainText('Cancelled');await expect(card).toContainText('Cancelled');
  await expect(details.getByRole('button',{name:'Refresh status'})).toHaveCount(0);
  const cancellation = details.getByRole('region',{name:'Cancellation details'});
  await expect(cancellation).toContainText('operator@example.test');
  await expect(cancellation).toContainText('Stop selected job');
  await capture(page,`cancel-${width}-${route.startsWith('story')?'dag':'tree'}-details`);
  expect(mutations).toHaveLength(1);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
  await page.getByRole('button',{name:'Refresh tree'}).click();
  await expect(page.getByText('Discovery finished',{exact:false})).toBeVisible();
  if (phone) {
   await details.getByRole('button',{name:'Back to graph'}).click();
   await expect(card.locator('.tree-card-select')).toBeFocused();
   expect(await diagram(page).evaluate(element => [element.scrollLeft,element.scrollTop])).toEqual(diagramScroll);
  }
  await card.locator('.tree-card-select').click();await expect(details).toContainText('Cancelled');
  if (route === 'tree') {
   holdReloadListing=phone;
   const initialCancellation = await (async () => {
    try {
     await page.reload();
     if (!phone) await card.locator('.tree-card-select').click();
     await expect(cancellation).toContainText('Stop selected job');
     await expect(cancellation).toContainText('operator@example.test');
     return phone ? await cancellation.elementHandle() : undefined;
    } finally {
     releaseReloadListing();
    }
   })();
   await expect(page.getByText('Discovery finished',{exact:false})).toBeVisible();
   await expect(cancellation).toContainText('Stop selected job');
   await expect(cancellation).toContainText('operator@example.test');
   if (initialCancellation) expect(await initialCancellation.evaluate(element=>element.isConnected)).toBe(true);
   await cancellation.scrollIntoViewIfNeeded();
   await capture(page, `generic-graph-cancellation-details-${width}px`);
  }
 });
}


const waitAt='2026-11-12T09:00:00Z';
const waitJob=(id:string,condition='complete')=>({target:{jobId:id},condition,state:'PENDING'});
function waitsPage(id:string,dependencies:any[]=[],token='') {
 return {consumer:{tenant_id:'demo',job_id:id},waits:dependencies.length?[{jobKey:{tenantId:'demo',jobId:id},waitId:'prerequisites',state:'PENDING',dependencies}]:[],issues:[],observed_at:waitAt,next_page_token:token,consumer_snapshot:{state:'available',observed_at:waitAt,status:'READY'}};
}
async function recursiveFixture(page:Page,{dense=false,cycle=false,partial=false}={}) {
 await mockCells(page,['platform']);
 const make=(job_id:string,title:string,parent_job_id?:string)=>({...nodes[2],job_id,title,parent_job_id,cell:'platform',status:'ACTIVE',created_at:waitAt,prompt:'Full dependency prompt 雪 <script>literal</script>'});
 const records=[make('entry','Publish the reviewed change'),make('dependency','Prepare the shared dependency','outside'),make('nested','Validate nested dependency'),make('child','Build downstream child','nested'),make('leaf','Review downstream leaf'),...(dense?Array.from({length:51},(_,i)=>make('target-'+i,'Independent task '+i)):[])];
 const links:Record<string,string[]>={entry:['dependency',...(dense?Array.from({length:51},(_,i)=>'target-'+i):[])],dependency:['nested'],child:['leaf'],...(cycle?{leaf:['dependency'],nested:['leaf']}:{}),...(partial?{nested:['missing']}:{})};
 const reads:string[]=[];
 await page.route('**/jobs/*/tree-node',r=>{const id=new URL(r.request().url()).pathname.split('/').at(-2)!;reads.push('node:'+id);const node=records.find(n=>n.job_id===id);return r.fulfill(node?{json:{node,observed_at:waitAt}}:{status:404,json:{error:'Unavailable'}});});
 await page.route('**/jobs/*/tree-children?*',r=>{const id=new URL(r.request().url()).pathname.split('/').at(-2)!;reads.push('children:'+id);return r.fulfill({json:{nodes:records.filter(n=>n.parent_job_id===id),observed_at:waitAt}});});
 await page.route('**/jobs/*/tree-waits?*',r=>{const id=new URL(r.request().url()).pathname.split('/').at(-2)!;reads.push('waits:'+id);return r.fulfill({json:waitsPage(id,(links[id]||[]).map(id=>waitJob(id)))});});
 return {records,links,reads};
}
for(const width of [1280,390,320])for(const route of ['tree','story?tab=dag']){
 test(`DB01–05 recursive mixed waits, full details, local routes and keyboard ${width} ${route}`,async({page})=>{
  await page.setViewportSize({width,height:1000});const f=await recursiveFixture(page,{cycle:true});
  await page.goto(route === 'tree' ? '/project/demo/jobs/entry/tree' : '/project/demo/jobs/entry?tab=dag');
  await expect(page.locator('.tree-card')).toHaveCount(5);await expect(page.getByText('Discovering…',{exact:true})).toHaveCount(0);
  expect(f.reads).not.toContain('node:outside');expect(f.reads.filter(s=>s==='waits:dependency')).toHaveLength(1);
  const target=page.locator('[data-job-id="dependency"] .tree-card-select');await expect(target).toContainText('Prepare the shared dependency');await expect(target).toContainText('platform');await expect(target).toContainText('Wait target');await expect(target).toContainText('UTC');
  const before=f.reads.length;await target.focus();await page.keyboard.press('Enter');
  if(width>=768) await expect(target).toBeFocused();
  const pane=page.getByRole('complementary',{name:'Selected job details'});await expect(pane).toContainText('Full dependency prompt 雪 <script>literal</script>');await expect(pane).toContainText('Runtime parent');await expect(pane).toContainText('outside');await expect(pane).toContainText('Waiting job: entry');
  await expect(pane.getByRole('region',{name:'Discovery coverage'})).toContainText('cycle boundaries');
  await expect(pane.getByRole('button',{name:'Cancel job',exact:true})).toBeAttached();await expect(pane.getByRole('link',{name:'Open thread',exact:true})).toHaveAttribute('href','/project/demo/jobs/dependency');
  expect(f.reads.length).toBe(before);await expect(page.locator('.tree-card')).toHaveCount(5);
  await capture(page,`recursive-details-${width}-${route.startsWith('story')?'embedded':'standalone'}`);
  if(width<768){
   await expect(pane.getByRole('button',{name:'Back to graph'})).toBeFocused();
   await expect(diagram(page)).toBeHidden();
   expect(await pane.boundingBox()).toEqual({x:0,y:0,width,height:1000});
   for(const action of await pane.locator('button,a').all()){
    const box=await action.boundingBox();
    if(box) expect(box.height, (await action.getAttribute('aria-label')) ?? (await action.innerText())).toBeGreaterThanOrEqual(44);
   }
   await pane.getByRole('button',{name:'Back to graph'}).click();
   await expect(target).toBeFocused();
  } else await page.getByRole('button',{name:'Fit',exact:true}).click();
  await checkWaitGeometry(page,width>=768);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
  await capture(page,`recursive-${width}-${route.startsWith('story')?'embedded':'standalone'}`);
  await page.getByRole('button',{name:'Toggle branch Publish the reviewed change'}).click();
  if(width<768) await page.locator('[data-job-id="entry"] .tree-card-select').click();
  await page.getByRole('searchbox',{name:'Search loaded jobs'}).fill('Review downstream leaf');await expect(page.locator('[data-job-id="leaf"]')).toBeAttached();expect(f.reads.length).toBe(before);
  await page.getByRole('button',{name:'Find opened job'}).click();await expect(page.locator('[data-job-id="entry"] .tree-card-select')).toBeFocused();
 });
}
test('DB01 51 independent wait targets are hydrated without the former overlay cap',async({page})=>{
 const f=await recursiveFixture(page,{dense:true});await page.goto('/project/demo/jobs/entry/tree');await expect(page.getByText('Discovery finished',{exact:false})).toBeVisible({timeout:20000});await expect(page.locator('.tree-card')).toHaveCount(56);
 expect(f.reads.filter(s=>s.startsWith('node:target-'))).toHaveLength(51);await expect(page.locator('path[data-wait-source="entry"]')).toHaveCount(52);
});
test('DB03 ordinary dashed paths use the local column gap despite a tall unrelated branch',async({page})=>{
 await recursiveFixture(page,{dense:true});await page.goto('/project/demo/jobs/entry/tree');await expect(page.getByText('Discovery finished',{exact:false})).toBeVisible({timeout:20000});
 const points=await page.locator('path[data-wait-source="dependency"]').first().evaluate((el:SVGPathElement)=>{const p=el.getPointAtLength(0),end=el.getPointAtLength(el.getTotalLength());const ys=Array.from({length:21},(_,i)=>el.getPointAtLength(el.getTotalLength()*i/20).y);return {p:{x:p.x,y:p.y},end:{x:end.x,y:end.y},minY:Math.min(...ys),maxY:Math.max(...ys),d:el.getAttribute('d')};});
 expect(points.end.x).toBeGreaterThan(points.p.x);expect(points.minY).toBeGreaterThanOrEqual(Math.min(points.p.y,points.end.y));expect(points.maxY).toBeLessThanOrEqual(Math.max(points.p.y,points.end.y));expect(points.d).toMatch(/^M /);await checkWaitGeometry(page);
});
test('DB06 failed lookup and failed refresh retain readable branches until verified replacement',async({page})=>{
 await page.setViewportSize({width:1280,height:1000});await recursiveFixture(page,{partial:true});await page.goto('/project/demo/jobs/entry/tree');await expect(page.getByText('Discovering…',{exact:true})).toHaveCount(0);await expect(page.getByText('Partial discovery',{exact:true})).toBeVisible();
 const missing=page.getByRole('button',{name:'Job wait target · missing',exact:true});await missing.click();const pane=page.getByRole('complementary',{name:'Selected job details'});await expect(pane).toContainText('Job summary unavailable');await expect(pane).toContainText('Waiting job: nested');await expect(pane.getByRole('button',{name:'Cancel job',exact:true})).toHaveCount(0);await capture(page,'recursive-missing-product');
 await page.route('**/jobs/missing/tree-node',r=>r.fulfill({json:{node:{...nodes[0],job_id:'missing',title:'Recovered dependency'},observed_at:waitAt}}));await pane.getByRole('button',{name:'Retry summary'}).click();await expect(page.locator('[data-job-id="missing"]')).toContainText('Recovered dependency');
 await page.locator('[data-job-id="entry"] .tree-card-select').click();await page.route('**/jobs/entry/tree-waits?*',r=>r.fulfill({status:503,json:{error:'Unavailable'}}));await pane.getByRole('button',{name:'Refresh waits'}).click();await expect(pane).toContainText('Previous observation');await expect(page.locator('[data-job-id="dependency"]')).toBeAttached();await capture(page,'recursive-previous-product');
 await page.route('**/jobs/entry/tree-waits?*',r=>r.fulfill({json:waitsPage('entry')}));await pane.getByRole('button',{name:'Retry waits'}).click();await expect(page.locator('.tree-card')).toHaveCount(1);
});
for (const scenario of ['cancel', 'archive', 'archive-failure', 'header-archive', 'refresh', 'search-archive', 'header-search-archive', 'header-search-cancel', 'header-search-partial-archive'] as const) {
 test(`large graph keeps its viewport during ${scenario}`, async ({page}) => {
  await page.setViewportSize({width:1440,height:960});
  const searchArchive = scenario === 'search-archive';
  const headerSearchArchive = scenario === 'header-search-archive';
  const headerSearchCancel = scenario === 'header-search-cancel';
  const headerSearchPartialArchive = scenario === 'header-search-partial-archive';
  const headerSearch = headerSearchArchive || headerSearchCancel || headerSearchPartialArchive;
  const statusSearch = searchArchive || headerSearch;
  const headerArchive = scenario === 'header-archive' || headerSearchArchive || headerSearchPartialArchive;
  const openedId = headerSearch ? 'batch-8-4' : 'entry';
  const selectedId = 'batch-8-5';
  const targetId = headerArchive || headerSearchCancel ? openedId : selectedId;
  const readySearch = headerSearchCancel || headerSearchPartialArchive;
  const matchStatus = readySearch ? 'READY' : 'ACTIVE';
  const otherStatus = readySearch ? 'ACTIVE' : 'READY';
  const root = {...nodes[0],job_id:'entry',title:'Batch execution',status:statusSearch ? otherStatus : 'ACTIVE'};
  const jobs = [root, ...Array.from({length:10}, (_, lane) =>
   Array.from({length:6}, (_, depth) => ({...root,
    job_id:`batch-${lane}-${depth}`, parent_job_id:depth ? `batch-${lane}-${depth-1}` : statusSearch && lane !== 8 ? 'batch-8-0' : root.job_id,
    title:`Batch ${lane} · step ${depth}`, status:!statusSearch || `batch-${lane}-${depth}` === targetId ? matchStatus : otherStatus,
   }))).flat()];
  const archive = scenario !== 'cancel' && !headerSearchCancel;
  const failed = scenario === 'archive-failure' || headerSearchPartialArchive;
  const deferred = () => {
   let release!: () => void;
   const promise = new Promise<void>(resolve => { release = resolve; });
   return {promise,release};
  };
  const requestGate = deferred(), statusGate = deferred();
  let mutationStarted = false, mutationSettled = false;
  let refreshStarted = false;
  const reads: string[] = [];
  await page.route('**/jobs/*/tree-*', async route => {
   const [, id, endpoint] = new URL(route.request().url()).pathname.match(/\/jobs\/([^/]+)\/(tree-[^/]+)$/)!;
   if (mutationStarted) reads.push(`${id}/${endpoint}`);
   if (endpoint === 'tree-node') {
    const node = jobs.find(job => job.job_id === id)!;
    if (refreshStarted && id === root.job_id) {
     await statusGate.promise;
     return route.fulfill({status:503,json:{error:'Temporarily unavailable'}});
    }
    if (mutationSettled && id === targetId) {
     await statusGate.promise;
     if (readySearch) return route.fulfill({json:{node:{...node,status:'CANCELLED'},observed_at:at}});
     return route.fulfill({json:{node: archive && !failed ? {...node,status:'COMPLETED',completion_status:'cancelled',archived_at:at,store:'ARCHIVED'} : {...node,cancel_requested:true},observed_at:at}});
    }
    return route.fulfill({json:{node,observed_at:at}});
   }
   if (endpoint === 'tree-children') return route.fulfill({json:{nodes:jobs.filter(job => 'parent_job_id' in job && job.parent_job_id === id),observed_at:at}});
   return route.fallback();
  });
  if (headerSearch) await page.route(`**/api/projects/demo/jobs/${openedId}`, async route => {
    if (route.request().method() !== 'GET') return route.fallback();
    const status = !mutationSettled ? {status:matchStatus,store:'ACTIVE'} : readySearch ? {status:'CANCELLED',store:'ACTIVE'} :
     {status:'COMPLETED',completion_status:'cancelled',archived_at:at,store:'ARCHIVED'};
    return route.fulfill({json:{...jobIdentity,tenant_id:'demo',job_id:openedId,job_type:'recipe',...status}});
  });
  await page.route(`**/api/projects/demo/jobs/${targetId}${archive ? '' : '/cancel'}`, async route => {
   if (route.request().method() !== (archive ? 'DELETE' : 'POST')) return route.fallback();
   mutationStarted = true;
   await requestGate.promise;
   mutationSettled = true;
   return route.fulfill(failed ? {status:500,json:{error:'Archive retry required',code:'archive_failed_after_cancel'}} : {status:204});
  });

  const path = scenario === 'cancel' ? `/project/demo/jobs/${openedId}/tree` : `/project/demo/jobs/${openedId}?tab=dag`;
  await page.goto(path);
  await expect(page.getByText('Discovery finished',{exact:true})).toBeVisible();
  await expect(page.locator('.tree-card')).toHaveCount(61);
  const viewport = page.getByLabel('Execution diagram');
  const selectedCard = viewport.locator(`[data-job-id="${selectedId}"]`);
  const selected = selectedCard.locator('.tree-card-select');
  const affected = viewport.locator(`[data-job-id="${targetId}"]`);
  const revealedBranch = viewport.locator('path[data-parent="entry"][data-child="batch-8-0"]');
  const searchTerm = statusSearch ? matchStatus : 'Batch 8';
  const searchbox = page.getByRole('searchbox',{name:'Search loaded jobs'});
  await page.getByRole('button',{name:'Zoom in'}).click();
  if (statusSearch) {
   await viewport.getByRole('button',{name:'Toggle branch Batch execution',exact:true}).click();
   await expect(selected).toHaveCount(0);
  }
  await searchbox.fill(searchTerm);
  if (statusSearch) {
   await expect(page.getByText('1 loaded matches',{exact:true})).toBeVisible();
   await expect(affected).toHaveClass(/\btree-match\b/);
   await expect(revealedBranch).toHaveCount(1);
  }
  await selected.click();
  if (readySearch) await viewport.evaluate(element => { element.scrollLeft -= 175; });
  const readViewport = () => viewport.evaluate(element => ({left:element.scrollLeft,top:element.scrollTop,windowY:window.scrollY}));
  const before = await readViewport();
  expect(before.left).toBeGreaterThan(500);
  expect(before.top).toBeGreaterThan(500);
  await viewport.evaluate(element => {
   const canvas = element.querySelector('.tree-canvas')!;
   const cards = [...canvas.querySelectorAll('.tree-card')];
   Object.assign(element, {checkMounts: () => canvas.isConnected && cards.every(card => card.isConnected)});
  });
  const checkViewport = async () => {
   expect(await viewport.evaluate(element => (element as HTMLElement & {checkMounts: () => boolean}).checkMounts?.())).toBe(true);
   await expect(page.locator('.tree-card')).toHaveCount(61);
   await expect(selected).toHaveAttribute('aria-pressed','true');
   await expect(page.getByLabel('Zoom',{exact:true})).toHaveText('120%');
   await expect(searchbox).toHaveValue(searchTerm);
   await expect.poll(readViewport).toEqual(before);
   await expect(page).toHaveURL(path);
  };

  if (scenario === 'refresh') {
   refreshStarted = true;
   await page.getByRole('button',{name:'Refresh tree',exact:true}).click();
   await expect(page.getByText('Discovering…',{exact:true})).toBeVisible();
   await checkViewport();
   statusGate.release();
   await expect(page.getByText('Partial discovery',{exact:true})).toBeVisible();
   await checkViewport();
   return;
  }
  if (headerArchive || headerSearchCancel) {
   await page.getByRole('group',{name:'Job actions',exact:true}).getByRole('button',{name:archive ? 'Archive' : 'Cancel job',exact:true}).click();
  } else {
   await page.getByRole('group',{name:'Selected job actions'}).getByRole('button',{name:archive ? 'Archive' : 'Cancel job',exact:true}).click();
  }
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button',{name:'Send',exact:true}).click();
  await expect.poll(() => mutationStarted).toBe(true);
  await checkViewport();
  if (headerSearch) {
   await expect(page.getByText('1 loaded matches',{exact:true})).toBeVisible();
   await expect(affected).toHaveClass(/\btree-match\b/);
   await expect(revealedBranch).toHaveCount(1);
   if (headerSearchArchive) await capture(page,'large-graph-header-search-archive-pending');
  }
  if (scenario === 'archive') await capture(page,'large-graph-archive-pending');
  requestGate.release();
  await expect.poll(() => reads[0]).toBe(`${targetId}/tree-node`);
  await checkViewport();
  if (headerSearchPartialArchive) {
   await expect(page.getByText('1 loaded matches',{exact:true})).toBeVisible();
   await expect(affected).toHaveClass(/\btree-match\b/);
   await expect(revealedBranch).toHaveCount(1);
  }
  statusGate.release();
  if (failed) {
   await expect(dialog).toContainText('Archive retry required');
   await expect(dialog.getByRole('button',{name: 'Send',exact:true})).toBeEnabled();
   if (headerSearchPartialArchive) {
    await expect(page.getByText('0 loaded matches',{exact:true})).toBeVisible();
    await expect(revealedBranch).toHaveCount(1);
   }
   await expect(affected.locator('.tree-status')).toHaveText(headerSearchPartialArchive ? 'Cancelled' : 'Cancellation requested');
   await checkViewport();
   await capture(page,headerSearchPartialArchive ? 'large-graph-header-search-partial-archive-retry' : 'large-graph-archive-failed');
   await dialog.getByRole('button',{name:'Close composer',exact:true}).click();
  } else {
   await expect(dialog).toHaveCount(0);
   if (statusSearch) {
    await expect(page.getByText('0 loaded matches',{exact:true})).toBeVisible();
    await expect(revealedBranch).toHaveCount(1);
   }
   await expect(affected.locator('.tree-status')).toHaveText(archive ? 'Cancelled · Archived' : headerSearchCancel ? 'Cancelled' : 'Cancellation requested');
  }
  await checkViewport();
  expect(reads).toEqual([`${targetId}/tree-node`]);
  if (statusSearch) {
   await expect(viewport.locator('.tree-match')).toHaveCount(0);
   if (headerSearch) {
    await expect(selectedCard.locator('.tree-status')).toHaveText(readySearch ? 'Running' : 'Ready');
    await expect(page.getByTestId('job-story-header').getByLabel('Job status',{exact:true})).toHaveText('Cancelled');
   }
   await capture(page,`large-graph-${scenario}-settled`);
   await searchbox.clear();
   await expect(selected).toHaveCount(0);
  }
  if (scenario === 'archive' || scenario === 'cancel') await capture(page,`large-graph-${scenario}-settled`);
 });
}

test('Graph tab stays in place when header archive precedes initial discovery', async ({page}) => {
 const id = 'entry';
 const running = {...nodes[0],job_id:id,title:'Held discovery snapshot'};
 let releaseInitial!: () => void;
 const initial = new Promise<void>(resolve => { releaseInitial = resolve; });
 const reads: string[] = [];
 let archived = false;
 await page.route('**/jobs/*/tree-*', async route => {
  const [, id, endpoint] = new URL(route.request().url()).pathname.match(/\/jobs\/([^/]+)\/(tree-[^/]+)$/)!;
  if (endpoint === 'tree-node') {
   reads.push(`${id}/${endpoint}`);
   const snapshot = archived ? {...running,status:'COMPLETED',completion_status:'cancelled',archived_at:at,store:'ARCHIVED'} : running;
   if (reads.length === 1) await initial;
   return route.fulfill({json:{node:snapshot,observed_at:at}});
  }
  if (endpoint === 'tree-children') {
   reads.push(`${id}/${endpoint}`);
   return route.fulfill({json:{nodes:[],observed_at:at}});
  }
  return route.fallback();
 });
 await page.route('**/api/projects/demo/jobs/entry', route => {
  if (route.request().method() === 'DELETE') {
   archived = true;
   return route.fulfill({status:204});
  }
  const status = archived ? {status:'COMPLETED',completion_status:'cancelled',archived_at:at,store:'ARCHIVED'} : {status:'ACTIVE',store:'ACTIVE'};
  return route.fulfill({json:{...jobIdentity,tenant_id:'demo',job_id:id,job_type:'recipe',...status}});
 });
 const path = '/project/demo/jobs/entry?tab=dag';
 await page.goto(path);
 const viewport = page.getByLabel('Execution diagram');
 const card = viewport.locator('[data-job-id="entry"]');
 await expect.poll(() => reads.slice()).toEqual(['entry/tree-node']);
 await expect(card).toHaveCount(0);
 await page.getByRole('button',{name:'Zoom in'}).click();
 await page.getByRole('group',{name:'Job actions',exact:true}).getByRole('button',{name:'Archive',exact:true}).click();
 const dialog = page.getByRole('dialog');
 await dialog.getByRole('button',{name: 'Send',exact:true}).click();
 await expect(dialog).toHaveCount(0);
 expect(archived).toBe(true);
 releaseInitial();
 await expect(page.getByText('Discovery finished',{exact:true})).toBeVisible();
 await expect(card.locator('.tree-status')).toHaveText('Cancelled · Archived');
 await expect(page.getByTestId('job-story-header').getByLabel('Job status',{exact:true})).toHaveText('Cancelled');
 await expect(card.locator('.tree-card-select')).toHaveAttribute('aria-pressed','true');
 await expect(page.getByLabel('Zoom',{exact:true})).toHaveText('120%');
 await expect(page).toHaveURL(path);
 expect(reads).toEqual(['entry/tree-node','entry/tree-node','entry/tree-children']);
 await capture(page,'graph-header-archive-stale-discovery');
});

test('DB07 exact wait job DAG and execution return preserve the original destination',async({page})=>{
 await recursiveFixture(page);await page.goto('/project/demo/jobs/entry/tree');await page.locator('[data-job-id="dependency"] .tree-card-select').click();const pane=page.getByRole('complementary',{name:'Selected job details'});await pane.locator('a[href="/project/demo/jobs/dependency/tree"]').click();await expect(page).toHaveURL('/project/demo/jobs/dependency/tree');await expect(page.getByRole('link',{name:'Back to waiting job graph'})).toHaveAttribute('href','/project/demo/jobs/entry?tab=dag');
});
test('DB08 embedded reads start on activation, pause on departure, resume once and reject obsolete pages',async({page})=>{
 const f=await recursiveFixture(page);let release!:()=>void,reads=0;const gate=new Promise<void>(r=>release=r);
 await page.route('**/jobs/entry/tree-waits?*',async r=>{const current=++reads;if(current===1)await gate;await r.fulfill({json:waitsPage('entry',current===1?[waitJob('obsolete')]:[waitJob('dependency')])}).catch(()=>{});});
 await page.goto('/project/demo/jobs/entry');expect(f.reads).toEqual([]);await page.getByRole('tab',{name:'Graph',exact:true}).click();await expect.poll(()=>reads).toBe(1);await page.getByRole('tab',{name:'Trace',exact:true}).click();await page.getByRole('tab',{name:'Graph',exact:true}).click();await expect(page.locator('[data-job-id="leaf"]')).toBeAttached();release();await expect(page.getByText('Discovering…',{exact:true})).toHaveCount(0);expect(reads).toBe(2);await expect(page.getByRole('button',{name:'Job wait target · obsolete',exact:true})).toHaveCount(0);const count=f.reads.length;await page.clock.runFor(60000);expect(f.reads.length).toBe(count);
});
async function checkWaitGeometry(page:Page,fitted=false){
 const intersections=await page.evaluate(fitted=>{
  const cards=[...document.querySelectorAll<HTMLElement>('.tree-card,.tree-wait-reference')].map(e=>e.getBoundingClientRect());const errors:string[]=[];
  for(const path of document.querySelectorAll<SVGPathElement>('path[data-wait-target]')){const matrix=path.getScreenCTM()!;for(let d=0;d<=path.getTotalLength();d+=3){const p=path.getPointAtLength(d).matrixTransform(matrix);if(cards.some(b=>p.x>b.left+2&&p.x<b.right-2&&p.y>b.top+2&&p.y<b.bottom-2)){errors.push(path.dataset.waitTarget!);break;}}}
  const canvas=document.querySelector('.tree-canvas')!.getBoundingClientRect(),viewport=document.querySelector('.tree-viewport')!.getBoundingClientRect();
  for(const el of document.querySelectorAll<SVGGraphicsElement>('.tree-canvas path,.tree-wait-connections text')){
   const b=el.getBoundingClientRect();
   if(b.left<canvas.left-1||b.right>canvas.right+1||b.top<canvas.top-1||b.bottom>canvas.bottom+1)errors.push('Clipped route or label: '+el.textContent);
   if(fitted&&(b.left<viewport.left-1||b.right>viewport.right+1))errors.push('Outside fitted width: '+el.textContent);
  }
  return errors;
 },fitted);expect(intersections).toEqual([]);
}

const standaloneGraph = '/project/demo/jobs/entry/tree';
const storyPage = '/project/demo/jobs/entry';
const embeddedGraph = `${storyPage}?tab=dag`;
const closeGraph = (page: Page) => page.getByRole('button', {name:'Close graph'});
const diagram = (page: Page) => page.getByLabel('Execution diagram');
const details = (page: Page) => page.getByRole('complementary', {name:'Selected job details'});
const entryFace = (page: Page) => diagram(page).getByRole('button', {name:/Build the readable family graph · c2j · Opened job/});
const graphPosition = (page: Page) => diagram(page).evaluate(element => ({
 left: element.scrollLeft, top: element.scrollTop,
 zoom: new DOMMatrix(getComputedStyle(element.querySelector('.tree-canvas')!).transform).a,
 pageScale: visualViewport!.scale, pageX: scrollX, pageY: scrollY,
}));

async function fullPhoneGraph(page: Page) {
 await expect(closeGraph(page)).toBeVisible();
 await expect(diagram(page)).toBeVisible();
 await expect(details(page)).toHaveCount(0);
 await expect(page.getByRole('group',{name:'Graph zoom'})).toHaveCount(0);
 await expect(page.getByRole('tablist',{name:'Job detail'})).toHaveCount(0);
 await expect(page.locator('.app-header')).toBeHidden();
 await expect(diagram(page).locator('[aria-pressed]')).toHaveCount(0);
 expect(await diagram(page).boundingBox()).toEqual({x:0,y:0,...page.viewportSize()!});
}

async function captureGraph(page: Page, file: string) {
 const folder = process.env.CORTEX_TREE_SCREENSHOTS;
 if (!folder) return;
 mkdirSync(folder, {recursive:true});
 await page.screenshot({path:`${folder}/${file}.png`, animations:'disabled'});
}

test.describe('touch-first phone', () => {
 test.use({viewport:{width:390,height:844}, hasTouch:true, isMobile:true});
 for (const [name, route] of [['standalone', standaloneGraph], ['embedded', embeddedGraph]]) {
  test(`phone ${name} graph pinches only the canvas and restores scroll after details`, async ({page}) => {
   longPrompt = true;
   await page.goto(route);
   await expect(entryFace(page)).toBeVisible();
   await fullPhoneGraph(page);
   const cdp = await page.context().newCDPSession(page);
   const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd' | 'touchCancel', points: [number, number, number][] = []) =>
    cdp.send('Input.dispatchTouchEvent', {type, touchPoints:points.map(([id,x,y])=>({id,x,y}))});
   const node = await entryFace(page).boundingBox();
   const nodeX = Math.round(Math.min(node!.x + 80, 330)), nodeY = Math.round(node!.y + 40);
   const beforePan = await graphPosition(page);
   const dragEndX = nodeX + (beforePan.left > 40 ? 35 : -35);
   await touch('touchStart', [[1,nodeX,nodeY]]);
   await touch('touchMove', [[1,dragEndX,nodeY]]);
   await touch('touchEnd');
   await expect.poll(async()=> (await graphPosition(page)).left).not.toBe(beforePan.left);
   await expect(details(page)).toHaveCount(0);
   const beforeCanvasPan = await graphPosition(page);
   const canvasEndX = beforeCanvasPan.left > 40 ? 145 : 75;
   await touch('touchStart', [[1,110,32]]);
   await touch('touchMove', [[1,canvasEndX,32]]);
   await touch('touchEnd');
   await expect.poll(async()=> (await graphPosition(page)).left).not.toBe(beforeCanvasPan.left);
   await expect(details(page)).toHaveCount(0);

   const pinch = async (from: number, to: number) => {
    const face = (await entryFace(page).boundingBox())!;
    const centerX = Math.round(Math.max(125, Math.min(face.x + 110, 250)));
    const centerY = Math.round(Math.max(130, Math.min(face.y + 48, 680)));
    await touch('touchStart', [[1, centerX, centerY]]);
    await touch('touchStart', [[1, centerX, centerY], [2, centerX + from, centerY]]);
    await touch('touchMove', [[1, centerX + (from - to) / 2, centerY], [2, centerX + (from + to) / 2, centerY]]);
    await touch('touchEnd', [[1,centerX + (from - to) / 2,centerY]]);
    await touch('touchEnd');
   };
   const before = await graphPosition(page), closeBounds = await closeGraph(page).boundingBox();
   await pinch(55, 98);
   await expect.poll(async () => (await graphPosition(page)).zoom).toBeGreaterThan(before.zoom);
   const larger = await graphPosition(page);
   await expect(details(page)).toHaveCount(0);
   expect(await closeGraph(page).boundingBox()).toEqual(closeBounds);
   await pinch(100, 45);
   await expect.poll(async () => (await graphPosition(page)).zoom).toBeLessThan(larger.zoom);
   const smaller = await graphPosition(page);
   for (const position of [larger, smaller]) {
    expect(position.pageScale).toBe(before.pageScale);
    expect([position.pageX,position.pageY]).toEqual([before.pageX,before.pageY]);
   }
   await expect(details(page)).toHaveCount(0);
   await captureGraph(page, `${name}-phone-portrait-graph`);

   const visibleNode = await entryFace(page).boundingBox();
   const tapX = Math.round(Math.max(10, Math.min(300, visibleNode!.x + visibleNode!.width / 2)));
   const tapY = Math.round(visibleNode!.y + 35);
   await page.touchscreen.tap(tapX,tapY);
   await expect(details(page).getByRole('link',{name:'Open thread'})).toHaveAttribute('href',storyPage);
   await expect(diagram(page)).toBeHidden();
   await expect(closeGraph(page)).toHaveCount(0);
   expect(await details(page).boundingBox()).toEqual({x:0,y:0,...page.viewportSize()!});
   await captureGraph(page, `${name}-phone-portrait-details`);
   await details(page).evaluate(element => element.scrollTop = element.scrollHeight);
   await expect.poll(() => details(page).evaluate(element => element.scrollTop)).toBeGreaterThan(0);
   await page.goBack();
   await fullPhoneGraph(page);
   await expect(entryFace(page)).toBeFocused();
   expect(await graphPosition(page)).toEqual(smaller);

   await entryFace(page).tap();
   await page.setViewportSize({width:844,height:390});
   await expect(details(page).getByRole('link',{name:'Open thread'})).toHaveAttribute('href',storyPage);
   expect(await details(page).boundingBox()).toEqual({x:0,y:0,width:844,height:390});
   await expect(details(page).getByRole('button',{name:'Back to graph'})).toBeInViewport();
   expect(await details(page).evaluate(element => element.scrollTop)).toBe(0);
   await captureGraph(page, `${name}-phone-landscape-details`);
   await details(page).getByRole('button',{name:'Back to graph'}).tap();
   await fullPhoneGraph(page);
   expect((await graphPosition(page)).zoom).toBe(smaller.zoom);
   await captureGraph(page, `${name}-phone-landscape-graph`);
   await closeGraph(page).tap();
   await expect(page).toHaveURL(route === standaloneGraph ? '/project/demo/jobs' : '/project/demo/jobs/entry?tab=conversation');
   if (route === embeddedGraph) await expect(page.getByRole('tab',{name:'Thread',exact:true})).toBeFocused();
   else await expect(page.getByRole('heading',{level:1})).toBeFocused();
  });
 }

 test('phone landscape opens either graph route directly and keeps branch and retry controls', async ({page}) => {
  await page.setViewportSize({width:844,height:390});
  expect(await page.evaluate(()=>matchMedia('(pointer: coarse) and (hover: none)').matches)).toBe(true);
  for (const route of [standaloneGraph,embeddedGraph]) {
   missing = true;
   await page.goto(route);
   await expect(closeGraph(page)).toBeVisible();
   await expect(page.getByRole('alert').filter({hasText:'Entry job unavailable'})).toBeVisible();
   missing = false;
   await page.getByRole('button',{name:'Retry entry'}).tap();
   await fullPhoneGraph(page);
   await diagram(page).getByRole('button',{name:'Toggle branch Validate compact records'}).tap();
   await expect(details(page)).toHaveCount(0);
   await expect(entryFace(page)).toHaveCount(0);
  }
 });

 test('phone X restores Thread through the tab and Trace through the header Graph link', async ({page}) => {
  const thread = `${storyPage}?tab=conversation&occurrenceId=review-context&input=1`;
  await page.goto(thread);
  await expect(page.getByRole('tab',{name:'Thread',exact:true})).toHaveAttribute('aria-selected','true');
  const threadState = await page.evaluate(() => {
   history.replaceState({...history.state, usr:{...history.state.usr,inboxReturnTo:'/project/demo/jobs?inbox=waiting'}}, '');
   return history.state;
  });
  await page.reload();
  await page.getByRole('tab',{name:'Graph',exact:true}).tap();
  await fullPhoneGraph(page);
  await closeGraph(page).tap();
  await expect(page).toHaveURL(thread);
  expect(await page.evaluate(()=>history.state)).toEqual(threadState);
  await expect(page.getByRole('tab',{name:'Thread',exact:true})).toBeFocused();

  await page.setViewportSize({width:844,height:390});
  const trace = `${storyPage}?tab=execution&taskOrdinal=1`;
  await page.goto(trace);
  await expect(page.getByRole('tab',{name:'Trace',exact:true})).toHaveAttribute('aria-selected','true');
  await page.locator('.job-story-actions').getByRole('link',{name:'Graph',exact:true}).tap();
  await fullPhoneGraph(page);
  await closeGraph(page).tap();
  await expect(page).toHaveURL(trace);
  await expect(page.getByRole('tab',{name:'Trace',exact:true})).toBeFocused();
  await expect(page.locator('.app-header')).toBeVisible();
 });

 test('phone standalone X honors the waiting graph and replaces a direct graph with the Jobs fallback', async ({page}) => {
  await page.goto(`${storyPage}?tab=conversation`);
  await page.goto(standaloneGraph);
  await closeGraph(page).tap();
  await expect(page).toHaveURL(/\/project\/demo\/jobs$/);
  await page.goBack();
  await expect(page).toHaveURL(`${storyPage}?tab=conversation`);
  await recursiveFixture(page);
  await page.route('**/jobs/entry/tree-waits?*', r=>r.fulfill({json:waitsPage('entry',[waitJob('dependency')])}));
  await page.goto(standaloneGraph);
  await page.locator('[data-job-id="entry"] .tree-card-select').tap();
  await details(page).getByRole('region',{name:'Waits for'}).getByRole('link',{name:'Open job DAG'}).tap();
  await expect(page).toHaveURL(/\/dependency\/tree$/);
  await closeGraph(page).tap();
  await expect(page).toHaveURL(standaloneGraph);
 });

});

for (const size of [{width:844,height:390},{width:1440,height:900}]) {
 test(`desktop graphs retain split layout at ${size.width}×${size.height}`, async ({page}) => {
  await page.setViewportSize(size);
  expect(await page.evaluate(()=>matchMedia('(pointer: fine) and (hover: hover)').matches)).toBe(true);
  for (const route of [standaloneGraph, embeddedGraph]) {
   await page.goto(route);
   await expect(entryFace(page)).toHaveAttribute('aria-pressed','true');
   await expect(page.getByRole('button',{name:'Fit',exact:true})).toBeVisible();
   await expect(closeGraph(page)).toHaveCount(0);
   const graphBounds = (await diagram(page).boundingBox())!;
   const detailBounds = (await details(page).boundingBox())!;
   expect(graphBounds.x + graphBounds.width).toBeLessThan(detailBounds.x);
  }
  await page.getByRole('tab',{name:'Trace',exact:true}).click();
  await expect(page.locator('.app-header')).toBeVisible();
  await expect(page.getByRole('tab',{name:'Trace',exact:true})).toHaveAttribute('aria-selected','true');
 });
}

test('desktop node and canvas drags pan without selection, while short clicks and keyboard still select', async ({page}) => {
 await page.setViewportSize({width:844,height:390});
 await page.goto(standaloneGraph);
 const face = diagram(page).getByRole('button',{name:/Validate compact records · jobdb/});
 await face.scrollIntoViewIfNeeded();
 const drag = async (startX: number, startY: number) => {
  const old = await graphPosition(page);
  await page.mouse.move(startX,startY);
  await page.mouse.down();
  await page.mouse.move(startX+(old.left > 35 ? 32 : -32), startY, {steps:5});
  await page.mouse.up();
  await expect.poll(async()=>(await graphPosition(page)).left).not.toBe(old.left);
  await expect(face).toHaveAttribute('aria-pressed','false');
  await expect(entryFace(page)).toHaveAttribute('aria-pressed','true');
 };
 const faceBounds = (await face.boundingBox())!;
 await drag(Math.max(20, Math.min(440, faceBounds.x+85)),faceBounds.y+32);
 const canvas = (await diagram(page).boundingBox())!;
 await drag(canvas.x+90,canvas.y+9);
 await face.scrollIntoViewIfNeeded();
 const target = (await face.boundingBox())!;
 const clickX=Math.max(canvas.x+10,Math.min(target.x+80,canvas.x+canvas.width-10)),clickY=target.y+30;
 await page.mouse.move(clickX,clickY);
 await page.mouse.down();
 await face.dispatchEvent('pointercancel',{pointerId:1, pointerType:'mouse', bubbles:true});
 await page.mouse.up();
 await expect(face).toHaveAttribute('aria-pressed','false');
 await page.mouse.move(clickX,clickY);
 await page.mouse.down();
 await page.mouse.move(clickX+2,clickY+1);
 await page.mouse.up();
 await expect(face).toHaveAttribute('aria-pressed','true');
 await entryFace(page).press('Space');
 await expect(entryFace(page)).toHaveAttribute('aria-pressed','true');
});

test('dragging an unresolved wait card pans, then clicking it inspects the wait', async ({page}) => {
 await page.setViewportSize({width:844,height:390});
 await recursiveFixture(page,{partial:true});
 await page.goto(standaloneGraph);
 const reference = page.getByRole('button',{name:'Job wait target · missing',exact:true});
 await reference.scrollIntoViewIfNeeded();
 const cardBounds = (await reference.boundingBox())!, viewBounds = (await diagram(page).boundingBox())!;
 const startX = Math.max(viewBounds.x+16,Math.min(cardBounds.x+80,viewBounds.x+viewBounds.width-16));
 const startY = Math.max(viewBounds.y+16,Math.min(cardBounds.y+30,viewBounds.y+viewBounds.height-16));
 const before = await graphPosition(page);
 await page.mouse.move(startX,startY);
 await page.mouse.down();
 await page.mouse.move(startX+(before.left>35?32:-32),startY,{steps:5});
 await page.mouse.up();
 await expect.poll(async()=>(await graphPosition(page)).left).not.toBe(before.left);
 await expect(reference).toHaveAttribute('aria-pressed','false');
 await reference.click();
 await expect(reference).toHaveAttribute('aria-pressed','true');
 await expect(details(page)).toContainText('Job summary unavailable');
});
