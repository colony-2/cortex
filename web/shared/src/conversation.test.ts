import { afterEach, describe, expect, it, vi } from 'vitest';
import { getConversation, getConversationEntry, conversationArtifactURL, getFinalDocuments, finalDocumentURL } from './conversation';
import { stringifyJobJSON } from './jobJSON';
afterEach(() => vi.unstubAllGlobals());
describe('CT-032 conversation transport', () => {
  it('preserves opaque tokens, encoded identities, capability and exact numbers', async () => {
    const fetch = vi.fn().mockResolvedValue(new Response('{"tenant_id":"a/b","job_id":"job","entries":[],"snapshot_token":"opaque+/=","completeness":"partial","diagnostics":[{"code":"unsupported","message":"closure"}],"value":9007199254740993}'));
    vi.stubGlobal('fetch', fetch);
    const page = await getConversation('a/b', 'job', { pageToken: '+/= ?' });
    expect(fetch.mock.calls[0][0]).toContain('a%2Fb');
    expect(new URL(fetch.mock.calls[0][0], 'http://test').searchParams.get('page_token')).toBe('+/= ?');
    expect(page.completeness).toBe('partial');
    expect(stringifyJobJSON(page)).toContain('9007199254740993');
    const url = new URL(conversationArtifactURL('a/b','job','entry/?','member/+','+/='), 'http://test');
    expect(url.searchParams.get('entry_id')).toBe('entry/?');
    expect(url.searchParams.get('snapshot_token')).toBe('+/=');
  });
  it('keeps the browser snapshot on an idle poll and reuses the unchanged messages when a chapter arrives', async () => {
    const base = {tenant_id:'t', job_id:'j', thread_cursor:'one', entries:[{entry_id:'old'}, {entry_id:'pending'}]};
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json(base))
      .mockResolvedValueOnce(new Response(null, {status:204}))
      .mockResolvedValueOnce(Response.json({...base, thread_cursor:'two', reused_entries:1, entries:[{entry_id:'pending',state:'answered'}, {entry_id:'new'}]}));
    vi.stubGlobal('fetch', fetch);
    const first = await getConversation('t','j',{thread:true});
    const poll = () => getConversation('t','j',{thread:true,previousThread:first});
    expect(await poll()).toBe(first);
    expect(new URL(fetch.mock.calls[1][0],'http://test').searchParams.get('since_snapshot')).toBe('one');
    const changed = await poll();
    expect(changed.entries[0]).toBe(first.entries[0]);
    expect(changed.entries.slice(1)).toEqual([{entry_id:'pending',state:'answered'}, {entry_id:'new'}]);
    expect(changed.thread_cursor).toBe('two');
  });
  it('replaces child activity without dropping the retained parent snapshot', async () => {
    const original = {tenant_id:'t', job_id:'j', thread_cursor:'with-child', snapshot_token:'same-snapshot', entries:[{entry_id:'keep'}],
      child_activity:{messages:[{id:'child', title:'Private title', result:{message:'Private detail'}}]}};
    const delta = {tenant_id:'t', job_id:'j', thread_cursor:'child-revoked', child_activity_only:true, child_activity:{messages:[]}};
    const fetch = vi.fn().mockResolvedValueOnce(Response.json(original)).mockResolvedValueOnce(Response.json(delta));
    vi.stubGlobal('fetch', fetch);
    const first = await getConversation('t','j',{thread:true});
    const changed = await getConversation('t','j',{thread:true,previousThread:first});
    expect(changed.entries).toBe(first.entries);
    expect(changed.snapshot_token).toBe(first.snapshot_token);
    expect(changed.child_activity).toEqual({messages:[]});
    expect(changed.thread_cursor).toBe('child-revoked');
  });
  it('CT-033 retains typed expiry errors', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{"error":"refresh snapshot","code":"history_snapshot_expired"}', {status:410})));
    await expect(getConversation('t','j')).rejects.toMatchObject({status:410,code:'history_snapshot_expired'});
  });
  it('CT-022 rejects a detail for another occurrence', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{"entry_id":"other"}')));
    await expect(getConversationEntry('t','j','selected')).rejects.toThrow('selected occurrence');
  });
});

describe('phased browser thread conversations', () => {
  const identity = {tenant_id:'t', job_id:'j'};
  const parent = {phase:'parent', page:{...identity, entries:[], snapshot_token:'parent-snapshot'}};
  const terminal = {phase:'complete', ...identity, thread_cursor:'final', child_activity:{messages:[]}};
  const line = (frame: unknown) => JSON.stringify(frame) + '\n';
  const headers = {'Content-Type':'application/x-ndjson'};

  it('delivers the parent before resolving the same fetch with verified child activity', async () => {
    let body!: ReadableStreamDefaultController<Uint8Array>;
    const stream = new ReadableStream<Uint8Array>({start(controller) { body = controller; }});
    const fetch = vi.fn().mockResolvedValue(new Response(stream, {headers}));
    vi.stubGlobal('fetch', fetch);
    const encode = new TextEncoder();
    let sawParent!: () => void;
    const parentPainted = new Promise<void>(resolve => { sawParent = resolve; });
    const onParent = vi.fn(sawParent);
    const response = getConversation('t','j',{thread:true,onParent});
    body.enqueue(encode.encode(line(parent)));
    await parentPainted;
    expect(onParent).toHaveBeenCalledExactlyOnceWith(parent.page);
    const message = '  Résultat\n preserved.  \n';
    const end = encode.encode(line({...terminal, child_activity:{messages:[{result:{message}}]}}));
    const split = end.indexOf(0xc3) + 1;
    body.enqueue(end.slice(0, split));
    body.enqueue(end.slice(split));
    body.close();
    expect((await response).child_activity?.messages[0].result?.message).toBe(message);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0][0]).toContain('thread_format=ndjson');
  });

  it.each([
    ['missing terminal', [parent]],
    ['wrong job', [parent, {...terminal, job_id:'different'}]],
    ['late base', [parent, terminal, parent]],
    ['unmatched delta', [terminal]],
    ['child data in base', [{...parent, page:{...parent.page, child_activity:{messages:[]}}}, terminal]],
  ])('rejects %s', async (_name, frames) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(frames.map(line).join(''), {headers})));
    await expect(getConversation('t','j',{thread:true,onParent:vi.fn()})).rejects.toThrow(/thread (frame|response)/);
  });

  it('does not apply a cached parent on denial or an aborted response', async () => {
    const cached = {...parent.page, thread_cursor:'cached'} as Awaited<ReturnType<typeof getConversation>>;
    const onParent = vi.fn();
    const fetch = vi.fn()
      .mockResolvedValueOnce(new Response('{"error":"forbidden"}', {status:403}))
      .mockResolvedValueOnce(new Response(line(parent) + line(terminal), {headers}));
    vi.stubGlobal('fetch', fetch);
    await expect(getConversation('t','j',{thread:true,previousThread:cached,onParent})).rejects.toMatchObject({status:403});
    await expect(getConversation('t','j',{thread:true,onParent,signal:AbortSignal.abort()})).rejects.toMatchObject({name:'AbortError'});
    expect(onParent).not.toHaveBeenCalled();
  });
});

describe('CC-020 legacy request identity',()=>{
 it('rejects reused IDs across pages instead of selecting the first occurrence',async()=>{
  const {getConversationRequest}=await import('./conversation');
  const fetch=vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({tenant_id:'t',job_id:'j',snapshot_token:'s',entries:[{entry_id:'one',request_id:'reused'}],next_page_token:'next'}))).mockResolvedValueOnce(new Response(JSON.stringify({tenant_id:'t',job_id:'j',snapshot_token:'s',entries:[{entry_id:'two',request_id:'reused'}]})));
  vi.stubGlobal('fetch',fetch);
  await expect(getConversationRequest('t','j','reused')).rejects.toThrow('ambiguous');expect(fetch).toHaveBeenCalledTimes(2);
 });
 it('opens a unique legacy request using its occurrence and snapshot',async()=>{
  const {getConversationRequest}=await import('./conversation');
  const fetch=vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({tenant_id:'t',job_id:'j',snapshot_token:'s',entries:[{entry_id:'only',request_id:'unique'}]}))).mockResolvedValueOnce(new Response(JSON.stringify({entry_id:'only'})));
  vi.stubGlobal('fetch',fetch);await getConversationRequest('t','j','unique');
  expect(fetch.mock.calls[1][0]).toContain('entry_id=only&snapshot_token=s');
 });
});

describe('final document transport',()=>{
 it('CV-015 keeps HTTP 202 pending',async()=>{
  const {getFinalDocuments}=await import('./conversation');
  vi.stubGlobal('fetch',vi.fn().mockResolvedValue(new Response('{"status":"pending"}',{status:202})));
  expect(await getFinalDocuments('t','j')).toEqual({status:'pending'});
 });
 it('CV-017 preserves aliases, producer coordinates and encoded manifest membership',async()=>{
  const {getFinalDocuments,finalDocumentURL}=await import('./conversation');
  const document={alias:'public/report.md',resolution:'stored',producer:{jobId:'grandchild',taskOrdinal:7,name:'private.md'},ref:{},raw:{}};
  vi.stubGlobal('fetch',vi.fn().mockResolvedValue(new Response(JSON.stringify({job_id:'j',manifest_id:'a+/=',state:'present',documents:[document]}))));
  const manifest=await getFinalDocuments('t','j');
  expect('documents' in manifest && manifest.documents?.[0]).toEqual(document);
  const url=new URL(finalDocumentURL('t','j','a+/=','public/report.md'),'http://test');
  expect(url.searchParams.get('alias')).toBe('public/report.md');
  expect(url.searchParams.get('manifest_id')).toBe('a+/=');
 });
});

describe('CV-027 conversation sections',()=>{
 it('preserves section failures independently of readable history',async()=>{
  const response={tenant_id:'t',job_id:'j',entries:[],activity:{availability:'unavailable',diagnostic:'Unavailable'},final_documents:{availability:'available',value:{job_id:'j',state:'null'}}};
  vi.stubGlobal('fetch',vi.fn().mockResolvedValue(new Response(JSON.stringify(response))));
  expect(await getConversation('t','j')).toEqual(response);
 });
 it.each(['activity','final_documents'])('rejects another job in %s',async(section)=>{
  const value=section==='activity'?{tenant_id:'t',job_id:'other',status:'ACTIVE'}:{job_id:'other',state:'empty'};
  vi.stubGlobal('fetch',vi.fn().mockResolvedValue(new Response(JSON.stringify({tenant_id:'t',job_id:'j',entries:[],[section]:{availability:'available',value}}))));
  await expect(getConversation('t','j')).rejects.toThrow('selected job');
 });
});
