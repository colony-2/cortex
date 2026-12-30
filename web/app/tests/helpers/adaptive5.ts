import { expect, type Page } from '@playwright/test';
import Ajv2020 from 'ajv/dist/2020.js';
import type { ReviewV2Output } from '../../../shared/src/reviewV2';
import { jobIdentity, mockCells } from './cells';

type Form = {
  request_id: string; response_schema: object; requested_at: string;
  request: { title: string; review_id: string; documents: object };
};

const markdown: Record<string, string> = {
  'plan/index.md': '# Plan\n\nKeep writes on restart.',
  'plan/tests.md': '# Checks\n\nTest restart and recovery.',
  'evidence/notes.md': '# Evidence\n\nStorage tests passed.',
  'requests/save/steps.md': '# Restart steps\n\nWrite, restart, and verify.',
  'result/guide.md': '# Guide\n\nThe marker is ready.',
};

export async function adaptive5Fixture(page: Page, ...forms: Form[]) {
  return adaptive5FixtureWithOptions(page, forms);
}

export async function adaptive5FixtureWithOptions(page: Page, forms: Form[], { unified = false, documents = markdown } = {}) {
  const ajv = new Ajv2020({strictTypes:false});
  const validators = forms.map(form => ajv.compile(form.response_schema));
  const accepted = new Map<string, ReviewV2Output>();
  const submissions: ReviewV2Output['response'][] = [];
  const documentReads: string[] = [];
  let index = 0;
  let childStarted = false;
  const current = () => forms[index];
  const activity = () => ({...jobIdentity, tenant_id:'v2', job_id:'one', cell_name:'root', status:'ACTIVE', store:'ACTIVE', title:'Adaptive5 fixture'});
  const known = (form: Form) => accepted.get(form.request_id);
  const manifest = (form: Form) => Object.entries(form.request.documents).map(([id,ref])=>({
    artifact_id:id,ref,availability:unified ? 'retained' : 'available',associations:[]}));
  const entry = (form: Form) => ({
    entry_id: form.request_id, request_id: form.request_id, kind:'structured',
    title:{present:true,raw:form.request.title}, summary:{present:false}, requested_at:{present:true,raw:form.requested_at},
    state:known(form)?'answered':'pending', locator:{generation_ordinal:forms.indexOf(form)+1}, form_fields:form,
    accepted_response:{present:!!known(form),raw:known(form)},
    actor:{provenance:'submission_receipt',receipt:known(form)?.receipt},
    ...(unified ? {review_attachments:{request:manifest(form),response:[]}} : {}),
  });
  await page.route('**/api/**', route => route.fulfill({status:404,json:{error:'No Adaptive5 fixture for this endpoint'}}));
  await mockCells(page,['root','storage','ui']);
  await page.route('**/api/projects/v2', route => route.fulfill({json:{id:'v2',name:'Adaptive5'}}));
  await page.route(/\/api\/projects\/v2\/jobs\/one(?:\?.*)?$/, route => route.fulfill({json:activity()}));
  await page.route('**/jobs/one/tree-node', route => route.fulfill({json:{node:activity(),observed_at:'now'}}));
  await page.route('**/jobs/one/children?*', route => route.fulfill({json:{jobs:childStarted ? [{...activity(),job_id:'storage-child',cell_name:'storage',title:'Keep writes',parent_job_id:'one'}] : []}}));
  await page.route('**/user-inputs/pending', route => route.fulfill({json:current() ? [{...activity(),cell_id:'cell-root',id:'one',request_id:current().request_id,client_payload_revision:index+1}] : []}));
  const currentInput = () => current() ? {jobId:'one',status:'pending',startTime:current().requested_at,form:current()} : null;
  await page.route('**/user-inputs/one', route => route.fulfill(current() ? {json:currentInput()} : {status:204,body:''}));
  await page.route('**/jobs/one/conversation?*', route => route.fulfill({json:{
    tenant_id:'v2',job_id:'one',snapshot_token:'adaptive5-fixture',snapshot_revision:index+1,
    entries:forms.slice(0,index+1).map(entry),completeness:'complete',activity:{availability:'available',value:activity()},
    ...(unified ? {current_input:currentInput(), current_input_entry_id:current()?.request_id} : {}),
  }}));
  await page.route('**/jobs/one/conversation/entry?*', route => {
    const query = new URL(route.request().url()).searchParams;
    const form = forms.find(item => item.request_id === (query.get('entry_id') ?? query.get('request_id'))) ?? forms[Math.min(index,forms.length-1)];
    return route.fulfill({json:{...entry(form),snapshot_token:'adaptive5-fixture',raw_form:form,raw_accepted_output:known(form),
      request_manifest:manifest(form),
      response_manifest:[],actionability:{actionable:current()===form},
    }});
  });
  await page.route('**/stored-document?*', route => {
    const name = new URL(route.request().url()).searchParams.get('name') ?? '';
    documentReads.push(name);
    if (name === 'result/marker.png') return route.fulfill({contentType:'image/png',
      body:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aCB4AAAAASUVORK5CYII=', 'base64')});
    const body = documents[name];
    return route.fulfill(body ? {contentType:'text/markdown',body} : {status:404,body:'Unknown test document'});
  });
  await page.route('**/reviews/one/respond', async route => {
    const request = route.request();
    const multipart = new Response(request.postDataBuffer()!, {headers:{'content-type':request.headers()['content-type']}});
    const fields = await multipart.formData();
    const submission = JSON.parse(String(fields.get('submission')));
    submissions.push(submission.response);
    const form = current(), validate = validators[index];
    if (!form || form.request_id !== submission.request_id || !validate(submission.response)) {
      return route.fulfill({status:422,json:{error:'Native response rejected',details:validate?.errors}});
    }
    expect([...fields.keys()]).toEqual(['submission']);
    const output = {response:submission.response,receipt:{request_id:form.request_id,submission_id:submission.submission_id,
      actor:{kind:'human',id:'review@example.com'},submitted_at:'2026-12-27T19:30:00Z'}};
    accepted.set(form.request_id,output);
    if (output.response.direction === 'launch') childStarted = true;
    index++;
    return route.fulfill({json:output});
  });
  return {submissions, documentReads, get childStarted(){return childStarted;}};
}
