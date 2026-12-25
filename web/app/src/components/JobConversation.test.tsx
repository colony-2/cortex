import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import JobConversation, { HistoryPair, CurrentActivity, FoldedConversationTimeline, MergeCard } from './JobConversation';
import { APIError, getConversation, getConversationEntry, type HistoryEntry, type HistoryPage, type FinalDocuments, type RecipeJob } from '@colony2/shared';
import { reviewV2Fixture } from '../../../shared/src/test/reviewV2Fixture';
import planningForm from '../../tests/fixtures/planning/presenter-form.json';
vi.mock('@colony2/shared', async () => ({ ...await vi.importActual('@colony2/shared'), getConversation: vi.fn(), getConversationEntry: vi.fn() }));
const entry = (id = 'one'): HistoryEntry => ({entry_id:id,kind:'review',title:{present:true,raw:'Original review'},summary:{present:false},state:'answered',requested_at:{present:false},locator:{invocation_id:'invoke'},form_fields:{question:'Proceed?'},accepted_response:{present:true,raw:{decision:'approve',feedback:'Keep original'}},response_source:'autofill',actor:{provenance:'reported_receipt',receipt:{actor:{kind:'human',id:'caller'}},legacy_user_id:{present:false}}});
const page = (entries = [entry()], next?: string) => ({tenant_id:'tenant',job_id:'job',entries,snapshot_revision:1,snapshot_token:'snapshot',observed_at:'now',completeness:'partial',next_page_token:next});
// Durable occurrence identity remains DOM metadata, not a raw record disclosure.
const occurrence = (id: string) => document.querySelector(`[data-occurrence="${id}"]`);
const findOccurrence = (id: string) => waitFor(() => { const node = occurrence(id); expect(node).not.toBeNull(); return node!; });
beforeEach(() => vi.clearAllMocks());

const completedPage = (fields: Partial<FinalDocuments> = {}, jobFields: Partial<RecipeJob> = {}, entries: HistoryEntry[] = []): HistoryPage => ({
  ...page(entries), current_input:null,
  activity:{availability:'available',attempt_ordinal:5,value:{tenant_id:'tenant',job_id:'job',status:'COMPLETED',completion_status:'success',store:'ARCHIVED',...jobFields} as RecipeJob},
  final_documents:{availability:'available',value:{job_id:'job',state:'present',manifest_id:'attempt-five',attempt_ordinal:5,documents:[],...fields}},
});
const resultFile = (alias: string) => ({alias, resolution:'stored', ref:{}, producer:{jobId:'job',taskOrdinal:6,name:alias}});

it('keeps submitted planning answers behind a disclosure in the thread', () => {
  const recorded: HistoryEntry = {
    ...entry(),
    form_fields: planningForm,
    accepted_response: { present: true, raw: { direction:'send', feedback:'', settings:{q0:'other', other0:'An option is missing'}, attachments:[] } },
  };
  render(<FoldedConversationTimeline entries={[recorded]} page={{...page([recorded]), events:[
    { kind:'request_generation', ordinal:1, entry_id:recorded.entry_id, invocation_id:'request' },
    { kind:'response_acceptance', ordinal:2, entry_id:recorded.entry_id, invocation_id:'reply' },
  ]}} onOpen={vi.fn()} />);
  expect(screen.getByText('Planning answers', {selector:'.thread-message-subject'})).toBeVisible();
  const log = screen.getByText('Submitted answers').closest('details')!;
  expect(log.open).toBe(false);
  expect(within(log).getByText(/An option is missing/)).not.toBeVisible();
  fireEvent.click(screen.getByText('Submitted answers'));
  expect(within(log).getByText(/An option is missing/)).toBeVisible();
});

it('shows one safe Markdown result while an earlier review and attachment diagnostics stay readable', async () => {
  const summary = 'Here is the **answer**.\n\n- First item\n- Second item\n\n```sh\necho one\necho two\n```\n\n<script>injected()</script>\n\n[unsafe](javascript:alert%281%29)';
  vi.mocked(getConversation).mockResolvedValue(completedPage({
    result:{type:'result/v1',summary,documents:[
      {document_id:'z.md',title:'<b>Report</b>',description:'Report description'},
      {document_id:'missing.md',diagnostic:'Document not declared'},
      {document_id:'a.txt',diagnostic:'Duplicate document selection ignored.'},
    ]},
    documents:[resultFile('a.txt'),resultFile('unlisted.md'),resultFile('z.md')],
  },{completion_detail:summary},[entry()]));
  const fetchFile = vi.spyOn(globalThis,'fetch').mockImplementation(async input => String(input).includes('alias=z.md')
    ? new Response('Gone', {status:410}) : new Response('Healthy attachment bytes'));
  try {
    render(<JobConversation folded tenant="tenant" job="job" onOpen={vi.fn()}/>);
    const completion = within(await screen.findByRole('region',{name:'Job completion'}));
    expect(completion.getAllByText('answer',{selector:'strong'})).toHaveLength(1);
    expect(completion.getByText('First item',{selector:'li'})).toBeVisible();
    expect(completion.getByText(/echo one/).textContent).toBe('echo one\necho two\n');
    expect(completion.getByText('unsafe (link unavailable)')).not.toHaveAttribute('href');
    expect(completion.queryByText(/injected/)).not.toBeInTheDocument();
    const attachments = within(completion.getByRole('region',{name:'Attachments'}));
    expect(attachments.getAllByRole('link').map(link=>link.textContent)).toEqual(['<b>Report</b>','a.txt']);
    expect(attachments.getByText('Report description')).toBeVisible();
    expect(attachments.getByText('Document not declared')).toBeVisible();
    expect(attachments.getByText('Duplicate document selection ignored.')).toBeVisible();
    expect(screen.queryByText('unlisted.md')).not.toBeInTheDocument();
    fireEvent.click(attachments.getByRole('link',{name:'<b>Report</b>'}));
    const viewer = within(await screen.findByRole('dialog'));
    await viewer.findByText(/Gone|unavailable|could not/i);
    fireEvent.click(viewer.getByRole('button',{name:'Close'}));
    await waitFor(()=>expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    fireEvent.click(attachments.getByRole('link',{name:'a.txt'}));
    expect(await within(await screen.findByRole('dialog')).findByText('Healthy attachment bytes')).toBeVisible();
    expect(screen.getByText('Original review')).toBeInTheDocument();
    expect(completion.queryByRole('textbox')).not.toBeInTheDocument();
    expect(completion.queryByRole('button',{name:/submit|approve|acknowledge/i})).not.toBeInTheDocument();
  } finally { fetchFile.mockRestore(); }
});

it.each(['failed_app','cancelled'])('keeps the %s diagnostic alongside a legacy answer and documents', async completion_status => {
  vi.mocked(getConversation).mockResolvedValue(completedPage({result:{summary:'Legacy answer'},documents:[resultFile('legacy.txt')]},{completion_status,completion_detail:'Recorded outcome detail'}));
  render(<JobConversation folded tenant="tenant" job="job" onOpen={vi.fn()}/>);
  expect(await screen.findByText('Legacy answer')).toBeVisible();
  expect(screen.getByText('Recorded outcome detail')).toBeVisible();
  expect(screen.getByRole('link',{name:'legacy.txt'})).toBeVisible();
});

it('does not display a result or attachment from a different attempt or previously selected job', async () => {
  const previous = completedPage({result:{summary:'Previous result'},documents:[resultFile('previous.txt')]});
  const pending: HistoryPage = {...page([]),activity:{availability:'available',attempt_ordinal:8,value:{tenant_id:'tenant',job_id:'job',status:'READY',store:'ACTIVE'} as RecipeJob}};
  let resolveRestart!: (value: HistoryPage) => void;
  vi.mocked(getConversation).mockResolvedValueOnce(previous).mockImplementationOnce(()=>new Promise(resolve=>{resolveRestart = resolve;}))
    .mockResolvedValueOnce({...previous,activity:{...previous.activity!,attempt_ordinal:9}})
    .mockResolvedValueOnce({...completedPage({job_id:'other',result:{summary:'Other result'}},{job_id:'other'}),job_id:'other'});
  const onOpen = vi.fn();
  const view = render(<JobConversation folded tenant="tenant" job="job" refreshKey={0} onOpen={onOpen}/>);
  expect(await screen.findByText('Previous result')).toBeVisible();
  view.rerender(<JobConversation folded tenant="tenant" job="job" refreshKey={1} onOpen={onOpen}/>);
  expect(screen.queryByText('Previous result')).not.toBeInTheDocument();
  expect(screen.queryByRole('link',{name:'previous.txt'})).not.toBeInTheDocument();
  await act(async()=>resolveRestart(pending));
  expect(screen.queryByRole('region',{name:'Job completion'})).not.toBeInTheDocument();
  view.rerender(<JobConversation folded tenant="tenant" job="job" refreshKey={2} onOpen={onOpen}/>);
  await screen.findByRole('region',{name:'Job completion'});
  expect(screen.queryByText('Previous result')).not.toBeInTheDocument();
  view.rerender(<JobConversation folded tenant="tenant" job="other" refreshKey={2} onOpen={onOpen}/>);
  expect(await screen.findByText('Other result')).toBeVisible();
  expect(screen.queryByRole('link',{name:'previous.txt'})).not.toBeInTheDocument();
});

it('clears an open result when polling observes that the job is running again', async () => {
  const closed = completedPage({result:{type:'result/v1',summary:'Final answer',documents:[]},documents:[resultFile('not-selected.txt')]});
  const running: HistoryPage = {...page([]),activity:{availability:'available',attempt_ordinal:8,value:{tenant_id:'tenant',job_id:'job',status:'READY',store:'ACTIVE'} as RecipeJob}};
  vi.mocked(getConversation).mockResolvedValueOnce(closed).mockResolvedValue(running);
  vi.useFakeTimers({toFake:['setInterval','clearInterval']});
  try {
    render(<JobConversation folded autoRefresh tenant="tenant" job="job" onOpen={vi.fn()}/>);
    expect(await screen.findByText('Final answer')).toBeVisible();
    expect(screen.queryByRole('link',{name:'not-selected.txt'})).not.toBeInTheDocument();
    await act(async()=>{await vi.advanceTimersByTimeAsync(5000);});
    expect(screen.queryByText('Final answer')).not.toBeInTheDocument();
  } finally { vi.useRealTimers(); }
});
describe('conversation retained evidence', () => {
 it('validates a cached thread when it is revisited and restores its messages after an idle response', async () => {
  const original = {...page(), job_id:'revisited', thread_cursor:'cached', current_input:null};
  vi.mocked(getConversation).mockResolvedValueOnce(original).mockImplementationOnce(async (_t, _j, options) => options!.previousThread!);
  const props = { tenant:'tenant', job:'revisited', onOpen:vi.fn(), onSnapshot:vi.fn() };
  const first = render(<JobConversation {...props}/>);
  await findOccurrence('one');
  first.unmount();
  render(<JobConversation {...props}/>);
  await findOccurrence('one');
  const cached = vi.mocked(getConversation).mock.calls[1][2]?.previousThread;
  expect(cached?.thread_cursor).toBe('cached');
  expect(cached?.entries[0]).toBe(original.entries[0]);
  expect(props.onSnapshot).toHaveBeenCalledTimes(2);
 });
 it('CT-009 CT-010 CT-016 CT-034 renders exact accepted feedback and caller provenance', () => {
  render(<HistoryPair entry={entry()} />);
  expect(screen.getAllByText(/Keep original/)[0]).toBeInTheDocument();
  expect(screen.getAllByText(/Caller-reported identity/)[0]).toBeInTheDocument();
  expect(screen.getAllByText('Time not recorded')[0]).toBeInTheDocument();
  expect(screen.getByText(/State: answered/)).toBeInTheDocument();
 });
 it.each(['ordinary', 'structured', 'review'])('CT-010 %s never promotes a missing accepted outcome', kind => {
  const recorded = {...entry(), kind, state:'unknown', accepted_response:{present:false}, actor:{provenance:'automation_receipt',legacy_user_id:{present:false}}};
  render(<HistoryPair entry={recorded} />);
  expect(screen.queryByLabelText('Accepted response')).toBeNull();
  expect(screen.getByText('Automated response.')).toBeInTheDocument();
  expect(screen.queryByText(/Keep original/)).not.toBeInTheDocument();
  expect(screen.getByText(/State: unknown/)).toBeInTheDocument();
 });
 it('CT-013 deduplicates overlapping continuation pages by durable identity', async () => {
  vi.mocked(getConversation).mockResolvedValueOnce(page([entry()], 'next')).mockResolvedValueOnce(page([entry(),entry('two')]));
  render(<JobConversation tenant="tenant" job="job" refreshKey={0} onOpen={vi.fn()} />);
  fireEvent.click(await screen.findByText('Load more events'));
  await findOccurrence('two');
  expect(document.querySelectorAll('[data-occurrence="one"]')).toHaveLength(1);
 });
 it('CT-011 CT-012 preserves supplied order and repeated request identities', async () => {
  vi.mocked(getConversation).mockResolvedValue(page(['two','one'].map(id => ({...entry(id), requested_at:{present:true,raw:'same timestamp'}, locator:{invocation_id:id,collection_ordinals:[7]}}))));
  render(<JobConversation tenant="tenant" job="job" refreshKey={0} onOpen={vi.fn()} />);
  await findOccurrence('two');
  expect(Array.from(document.querySelectorAll('[data-occurrence]')).map(x => x.getAttribute('data-occurrence'))).toEqual(['two','one']);
 });
 it('CT-013 CT-033 retains entries on expiry and refreshes from a fresh snapshot', async () => {
  vi.mocked(getConversation).mockResolvedValueOnce(page([entry()], 'opaque')).mockRejectedValueOnce(new APIError('expired',410,'history_snapshot_expired')).mockResolvedValueOnce(page([entry(),entry('two')]));
  const view = render(<JobConversation tenant="tenant" job="job" refreshKey={0} onOpen={vi.fn()} />);
  fireEvent.click(await screen.findByText('Load more events'));
  await screen.findByText(/History snapshot expired.*page Refresh button/);
  expect(occurrence('one')).toBeInTheDocument();
  view.rerender(<JobConversation tenant="tenant" job="job" refreshKey={1} onOpen={vi.fn()} />);
  await findOccurrence('two');
  expect(vi.mocked(getConversation).mock.calls[2][2]?.pageToken).toBeUndefined();
 });
 it('CT-014 CT-019 opens exact unloaded detail, keeping missing requests unavailable', async () => {
  vi.mocked(getConversation).mockResolvedValue(page([]));
  vi.mocked(getConversationEntry).mockRejectedValue(new Error('not retained'));
  render(<JobConversation tenant="tenant" job="job" occurrence="old/?" onOpen={vi.fn()} />);
  await screen.findByText('Request unavailable');
  expect(getConversationEntry).toHaveBeenCalledWith('tenant','job','old/?',expect.anything());
  expect(screen.queryByText('Original review')).not.toBeInTheDocument();
 });
 it.each(['job','tenant'])('CT-022 CR-010 discards obsolete %s loads', async change => {
  let resolve!: (v: ReturnType<typeof page>) => void;
  vi.mocked(getConversation).mockImplementationOnce(() => new Promise(r => {resolve = r;})).mockResolvedValue({...page([entry('new')]),job_id:'other'});
  const view = render(<JobConversation tenant="tenant" job="job" onOpen={vi.fn()} />);
  view.rerender(<JobConversation tenant={change === 'tenant' ? 'other' : 'tenant'} job={change === 'job' ? 'other' : 'job'} onOpen={vi.fn()} />);
  await findOccurrence('new');
  resolve(page([entry('obsolete')]));
  await waitFor(() => expect(occurrence('obsolete')).not.toBeInTheDocument());
 });
 it.each(['cancelled','timed_out','superseded','unknown'])('CT-016 preserves recorded %s closure without inventing an answer', state => {
  render(<HistoryPair entry={{...entry(), state, state_evidence:['Recorded closure evidence'], accepted_response:{present:false}, form_fields:{delay_until:'past eligibility'}}} />);
  expect(screen.getByText(new RegExp(`State: ${state}`))).toBeInTheDocument();
  expect(screen.queryByText('Recorded closure evidence')).toBeNull();
  expect(screen.queryByLabelText('Accepted response')).toBeNull();
  expect(screen.queryByText(/Keep original/)).not.toBeInTheDocument();
 });
 it('CT-020 keeps partial entries visible through failed refresh and retry', async () => {
  vi.mocked(getConversation).mockResolvedValueOnce({...page(), diagnostics:[{code:'gap',message:'Retained history has a gap'}]}).mockRejectedValueOnce(new Error('History denied')).mockResolvedValueOnce(page([entry('recovered')]));
  const view = render(<JobConversation tenant="tenant" job="job" refreshKey={0} onOpen={vi.fn()} />);
  await screen.findByText('Retained history has a gap');
  view.rerender(<JobConversation tenant="tenant" job="job" refreshKey={2} onOpen={vi.fn()} />);
  await screen.findByText(/History denied.*page Refresh button/);
  expect(occurrence('one')).toBeInTheDocument();
  view.rerender(<JobConversation tenant="tenant" job="job" refreshKey={3} onOpen={vi.fn()} />);
  await findOccurrence('recovered');
 });
 it('CT-022 ignores obsolete request and tenant details even when transport ignores abort', async () => {
  vi.mocked(getConversation).mockResolvedValue(page([]));
  let resolve!: (v: any) => void;
  const detail = (id: string) => ({...entry(id),snapshot_revision:1,snapshot_token:'s',observed_at:'now',completeness:'partial',request_manifest:[],response_manifest:[],actionability:{actionable:false,observation:'read_only',observed_at:'now'}});
  vi.mocked(getConversationEntry).mockImplementationOnce(() => new Promise(r => {resolve = r;})).mockResolvedValueOnce(detail('current'));
  const view = render(<JobConversation tenant="tenant" job="job" occurrence="old" onOpen={vi.fn()} />);
  view.rerender(<JobConversation tenant="other" job="job" occurrence="current" onOpen={vi.fn()} />);
  await findOccurrence('current');
  await act(async () => resolve(detail('obsolete')));
  expect(occurrence('obsolete')).not.toBeInTheDocument();
  expect(vi.mocked(getConversationEntry).mock.calls[0][3]?.signal?.aborted).toBe(true);
 });

});

describe('CC compact presentation and saved interpretation', () => {
 it('CC-002 CC-008 omits raw evidence, expands feedback and omits pending answers', () => {
  const feedback = 'Complete feedback '.repeat(100);
  const {container,rerender} = render(<HistoryPair entry={{...entry(),accepted_response:{present:true,raw:feedback},diagnostics:[{code:'gap',message:'Original diagnostic'}]}} />);
  expect(container.querySelector('details')).toBeNull();
  expect(container).not.toHaveTextContent('Original diagnostic');
  expect(container).not.toHaveTextContent('invoke');
  fireEvent.click(screen.getByRole('button',{name:'Expand feedback'}));
  expect(container.querySelector('.conversation-answer.expanded')).toHaveTextContent(feedback.trim());
  rerender(<HistoryPair entry={{...entry(),kind:'ordinary',state:'pending',accepted_response:{present:false}}} />);
  expect(screen.queryByLabelText('Accepted response')).toBeNull();
  expect(container).toHaveTextContent('Proceed?');
 });
});

describe('CC-017 snapshot recovery', () => {
 const document={kind:'stored',name:'original.md',stored:{key:{jobId:'producer',taskOrdinal:4,name:'original.md',sizeBytes:10}}};
 const detail=(token:string)=>({...entry('selected'),snapshot_token:token,completeness:'complete',raw_form:{question:'Saved instructions',documents:{original:document},document_metadata:{original:{order:0,title:'Original title'}}},request_manifest:[{artifact_id:'artifact',ref:document,associations:[],availability:'retained'}],response_manifest:[]} as any);
 it('reads a stored document even when its history snapshot has expired', async()=>{
  vi.mocked(getConversation).mockResolvedValue({...page([entry('selected')]),snapshot_token:'fresh'});
  vi.mocked(getConversationEntry).mockResolvedValueOnce(detail('expired')).mockResolvedValueOnce(detail('fresh'));
  const transport=vi.fn(async(url:string)=>url.includes('snapshot_token=expired') ? new Response(JSON.stringify({code:'history_snapshot_expired',error:'expired'}),{status:410}) : new Response('# Retained original'));
  vi.stubGlobal('fetch',transport);
  render(<JobConversation tenant="tenant" job="job" occurrence="selected" onOpen={vi.fn()} />);
  await screen.findByRole('heading',{name:'Retained original'});
  expect(getConversationEntry).toHaveBeenCalledTimes(1);
  expect(transport.mock.calls.map(([url])=>new URL(url).pathname + new URL(url).search)).toEqual(['/api/projects/tenant/jobs/producer/stored-document?ordinal=4&name=original.md']);
  vi.unstubAllGlobals();
 });
 it('keeps review text and shows unavailable selected occurrence without retry loops', async()=>{
  vi.mocked(getConversation).mockResolvedValue(page([]));
  vi.mocked(getConversationEntry).mockResolvedValue(detail('expired'));
  const transport=vi.fn(async()=>new Response(JSON.stringify({code:'history_snapshot_expired',error:'expired'}),{status:410}));vi.stubGlobal('fetch',transport);
  render(<JobConversation tenant="tenant" job="job" occurrence="selected" onOpen={vi.fn()} />);
  await screen.findByText(/Snapshot recovery failed/);
  expect(screen.getByLabelText('Review context')).toHaveTextContent('Saved instructions');
  expect(getConversationEntry).toHaveBeenCalledTimes(1);expect(transport).toHaveBeenCalledTimes(1);
  vi.unstubAllGlobals();
 });
});

describe('CC compact occurrence and time provenance',()=>{
 it('CC-003 CC-005 pairs response with its request in API order and labels reported receipt time',async()=>{
  const entries=['second','first'].map(id=>({...entry(id),request_id:'same',requested_at:{present:true,raw:'2025-01-02T14:30:00Z'},actor:{...entry().actor,receipt:{submitted_at:'2025-01-02T14:35:00Z',actor:{id:'j@j.com',kind:'human'}}}}));
  vi.mocked(getConversation).mockResolvedValue(page(entries));
  const {container}=render(<JobConversation tenant="tenant" job="job" onOpen={vi.fn()}/>);
  await findOccurrence('second');
  expect([...container.querySelectorAll('.conversation-pair')].map(el=>el.getAttribute('data-occurrence'))).toEqual(['second','first']);
  for(const pair of container.querySelectorAll('.conversation-pair'))expect([...pair.children].map(el=>el.getAttribute('aria-label'))).toEqual(['Recorded request step','Accepted response']);
  expect(screen.getAllByText(/Reported time:/)).toHaveLength(2);
  expect(screen.getAllByText(/Reported time:/)[0]).toHaveAttribute('title');
  const {container: folded} = render(<FoldedConversationTimeline entries={entries.slice(0, 1)} onOpen={vi.fn()} />);
  const times = folded.querySelectorAll('summary .thread-message-time');
  expect(Array.from(times, time => time.getAttribute('datetime'))).toEqual(['2025-01-02T14:30:00Z', '2025-01-02T14:35:00Z']);
  fireEvent.mouseEnter(times[1]);
  expect(await screen.findByRole('tooltip')).toHaveTextContent(/^Reported time:/);
 });
 it('CC-019 refreshes the whole visible range in one snapshot and retains entries on inconsistent refresh',async()=>{
  vi.mocked(getConversation).mockResolvedValueOnce(page([entry('one')],'next')).mockResolvedValueOnce(page([entry('two')])).mockResolvedValueOnce({...page([entry('new')],'fresh-next'),snapshot_token:'fresh'}).mockResolvedValueOnce({...page([entry('invalid')]),snapshot_token:'wrong'});
  const view = render(<JobConversation tenant="tenant" job="job" refreshKey={0} onOpen={vi.fn()}/>);
  fireEvent.click(await screen.findByText('Load more events'));await findOccurrence('two');
  view.rerender(<JobConversation tenant="tenant" job="job" refreshKey={4} onOpen={vi.fn()} />);await screen.findByText(/snapshot changed during refresh/);
  expect(occurrence('one')).toBeInTheDocument();expect(occurrence('two')).toBeInTheDocument();expect(occurrence('invalid')).toBeNull();
 });
 it('CC-023 explicitly shows an empty retained history',async()=>{
  vi.mocked(getConversation).mockResolvedValue(page([]));render(<JobConversation tenant="tenant" job="job" onOpen={vi.fn()}/>);
  await screen.findByText('No retained events in this history.');
 });
});

describe('current conversation activity', () => {
 const metadata = (status: string, extra = {}) => ({status,store:'ACTIVE',...extra}) as import('@colony2/shared/types').RecipeJob;
 it.each([['ACTIVE','Running'], ['READY','Pending'], ['PENDING_JOBS','Pending'], ['AWAITING_FUTURE','Pending'], ['CRASH_CONCERN','Job keeps failing'], ['EXPIRED','Expired']])('CV-009 CV-010 renders %s from metadata', (status,label) => {
  render(<CurrentActivity metadata={metadata(status)} freshness="loaded" />);
  expect(screen.getByText(label)).toBeInTheDocument();
  expect(screen.getAllByLabelText('Current job activity')).toHaveLength(1);
  if (status === 'PENDING_JOBS') expect(screen.getByText('Waiting')).toBeInTheDocument();
  if (status === 'AWAITING_FUTURE') expect(screen.getByText('Scheduled')).toBeInTheDocument();
 });
 it('CV-010 gives cancellation request precedence', () => {
  render(<CurrentActivity metadata={metadata('ACTIVE',{cancel_requested:true})} />);
  expect(screen.getByText('Cancellation requested')).toBeInTheDocument();
 });
 it.each([{status:'COMPLETED'}, {status:'CANCELLED'}, {status:'READY',store:'ARCHIVED'}, {status:'COMPLETED',completion_status:'custom'}, {status:'READY',store:'ARCHIVED',completion_status:'success'}])('CV-010 omits terminal activity %j', extra => {
  render(<CurrentActivity metadata={metadata('ACTIVE',extra)} />);
  expect(screen.queryByLabelText('Current job activity')).not.toBeInTheDocument();
 });
 it('CV-013 replaces one tail and marks failed observations stale', () => {
  const view = render(<CurrentActivity metadata={metadata('ACTIVE')} freshness="loaded" />);
  view.rerender(<CurrentActivity metadata={metadata('READY')} freshness="failed" />);
  expect(screen.getByText('Pending')).toBeInTheDocument();
  expect(screen.queryByText('Running')).not.toBeInTheDocument();
  expect(screen.getByText(/Status stale/)).toBeInTheDocument();
  expect(screen.getAllByLabelText('Current job activity')).toHaveLength(1);
  view.rerender(<CurrentActivity freshness="failed" />);
  expect(screen.getByText('Status unavailable')).toBeInTheDocument();
 });
});

describe('publication event ordering',()=>{
 it('CV-002 CV-003 CV-005 CV-006 keeps interleaved events, identical SHAs, bounded text and nullable messages',async()=>{
  const merge={entry_id:'merge',tenant_id:'tenant',job_id:'job',job_attempt:2,task_attempt:3,invocation_id:'merge/attempt:3',result_ordinal:2,operation:'merge:merge',evidence_availability:'recorded',candidate_sha:'same-sha',candidate_subject:'<script>unsafe</script>'+ 'x'.repeat(200),publication_branch:'refs/heads/main',publication_disposition:'published'};
  vi.mocked(getConversation).mockResolvedValue({...page([entry()]),merges:[merge,{...merge,entry_id:'second',candidate_subject:null,publication_disposition:'already_present'}],events:[{ordinal:1,invocation_id:'invoke',kind:'request_generation',entry_id:'one'},{ordinal:2,invocation_id:'merge',kind:'merge_completion',entry_id:'merge'},{ordinal:3,invocation_id:'invoke',kind:'response_acceptance',entry_id:'one'},{ordinal:4,invocation_id:'second',kind:'merge_completion',entry_id:'second'},{ordinal:4,invocation_id:'second',kind:'merge_completion',entry_id:'second'}]});
  const {container}=render(<JobConversation tenant="tenant" job="job" onOpen={vi.fn()}/>);
  await screen.findAllByLabelText('Verified publication');
  expect([...container.querySelectorAll('.conversation-step')].slice(0,4).map(n=>n.getAttribute('aria-label'))).toEqual(['Recorded request step','Verified publication','Accepted response','Verified publication']);
  expect(screen.getAllByLabelText('Verified publication')).toHaveLength(2);
  expect(container.querySelector('script')).toBeNull();
  expect(screen.getByText(merge.candidate_subject.slice(0,160)+'…')).toBeInTheDocument();
  expect(screen.getAllByText('Commit message not recorded').length).toBeGreaterThan(0);
  expect(screen.getByText('Publication confirmed — already present')).toBeInTheDocument();
 });
});

it('CX-001 a fresh completion observation invalidates an older history read and preserves the final snapshot', async () => {
 const meta = (status: string) => ({status,store:'ACTIVE'}) as import('@colony2/shared/types').RecipeJob;
 let resolveOld!: (value: ReturnType<typeof page>) => void;
 const old = new Promise<ReturnType<typeof page>>(resolve => { resolveOld = resolve; });
 vi.mocked(getConversation).mockResolvedValueOnce(page([entry('initial')])).mockReturnValueOnce(old).mockResolvedValue({...page([{...entry('final'),title:{present:true,raw:'Final snapshot request'}}]),snapshot_token:'final',activity:{availability:'available',value:meta('COMPLETED')}});
 const view=render(<JobConversation tenant="tenant" job="job" metadata={meta('ACTIVE')} refreshKey={0} onOpen={vi.fn()}/>);
 await waitFor(()=>expect(getConversation).toHaveBeenCalledTimes(1));
 await screen.findByText('Original review');
 view.rerender(<JobConversation tenant="tenant" job="job" metadata={meta('ACTIVE')} refreshKey={1} onOpen={vi.fn()}/>);
 await waitFor(()=>expect(getConversation).toHaveBeenCalledTimes(2));
 const oldSignal=vi.mocked(getConversation).mock.calls[1][2]?.signal;
 view.rerender(<JobConversation tenant="tenant" job="job" metadata={meta('COMPLETED')} refreshKey={2} onOpen={vi.fn()}/>);
 await waitFor(()=>expect(getConversation).toHaveBeenCalledTimes(3));
 expect(oldSignal?.aborted).toBe(true);
 await act(async()=>{resolveOld({...page([entry('obsolete')]),snapshot_token:'obsolete'});await old;});
 expect(screen.queryByLabelText('Current job activity')).not.toBeInTheDocument();
 await screen.findByText('Final snapshot request');
 expect(screen.queryByText('Original review')).not.toBeInTheDocument();
});

it('CR-007 loads initially without a private refresh button or timer', async () => {
 vi.useFakeTimers({toFake:['setInterval','clearInterval']});
 try {
  vi.mocked(getConversation).mockResolvedValue(page());
  render(<JobConversation tenant="tenant" job="job" onOpen={vi.fn()} />);
  await findOccurrence('one');
  expect(screen.queryByRole('button',{name:'Refresh history'})).toBeNull();
  await act(async()=>{await vi.advanceTimersByTimeAsync(30000);});
  expect(getConversation).toHaveBeenCalledTimes(1);
 } finally {vi.useRealTimers();}
});

it('CR-012 Retry request retries only the selected historical request',async()=>{
 vi.mocked(getConversation).mockResolvedValue(page([]));
 vi.mocked(getConversationEntry).mockRejectedValueOnce(new Error('Unavailable')).mockRejectedValueOnce(new Error('Still unavailable'));
 render(<JobConversation tenant="tenant" job="job" occurrence="exact/?" onOpen={vi.fn()}/>);
 fireEvent.click(await screen.findByRole('button',{name:'Retry request'}));
 await screen.findByText(/Still unavailable/);
 expect(getConversation).toHaveBeenCalledTimes(1);
 expect(getConversationEntry).toHaveBeenCalledTimes(2);
 expect(getConversationEntry).toHaveBeenLastCalledWith('tenant','job','exact/?',expect.anything());
});

it('CR-009 rebuilds all visible pages in a fresh snapshot',async()=>{
 vi.mocked(getConversation).mockResolvedValueOnce(page([entry('one')],'old-next')).mockResolvedValueOnce(page([entry('two')]))
 .mockResolvedValueOnce({...page([entry('fresh-one')],'fresh-next'),snapshot_token:'fresh'})
 .mockResolvedValueOnce({...page([entry('fresh-one'),entry('fresh-two')]),snapshot_token:'fresh'});
 const view=render(<JobConversation tenant="tenant" job="job" refreshKey={0} onOpen={vi.fn()}/>);
 fireEvent.click(await screen.findByText('Load more events'));
 await findOccurrence('two');
 view.rerender(<JobConversation tenant="tenant" job="job" refreshKey={1} onOpen={vi.fn()}/>);
 await findOccurrence('fresh-two');
 expect(document.querySelectorAll('[data-occurrence="fresh-one"]')).toHaveLength(1);
 expect(occurrence('one')).toBeNull();
 expect(vi.mocked(getConversation).mock.calls[3][2]?.pageToken).toBe('fresh-next');
});

it('CV-028 CV-030 CV-031 uses response sections and ignores continuation status', async()=>{
 const metadata=(status:string,extra={})=>({tenant_id:'tenant',job_id:'job',status,store:'ACTIVE',...extra} as any);
 const live={availability:'available' as const,value:metadata('ACTIVE')};
 const terminal={availability:'available' as const,value:metadata('COMPLETED',{store:'ARCHIVED',completion_status:'success'})};
 vi.mocked(getConversation).mockResolvedValueOnce({...page([entry()],'next'),activity:terminal,final_documents:{availability:'available',value:{job_id:'job',state:'empty'}}})
 .mockResolvedValueOnce({...page([entry('two')]),activity:live})
 .mockRejectedValueOnce(new Error('offline'))
 .mockResolvedValueOnce({...page(),activity:live});
 let refresh=0; const view=render(<JobConversation tenant="tenant" job="job" onOpen={vi.fn()}/>);
 expect(await screen.findByText('No returned documents')).toBeInTheDocument();
 fireEvent.click(screen.getByRole('button',{name:/Load more/}));
 await screen.findAllByText('Original review');
 expect(screen.queryByText('Running')).not.toBeInTheDocument();
 view.rerender(<JobConversation tenant="tenant" job="job" refreshKey={++refresh} onOpen={vi.fn()}/>);
 expect(await screen.findByText(/Returned documents stale/)).toBeInTheDocument();
 view.rerender(<JobConversation tenant="tenant" job="job" refreshKey={++refresh} onOpen={vi.fn()}/>);
 expect(await screen.findByText('Running')).toBeInTheDocument();
 expect(screen.queryByText(/Returned documents stale/)).not.toBeInTheDocument();
});

it('CV-007 rejects a continuation from another immutable snapshot',async()=>{
 vi.mocked(getConversation).mockResolvedValueOnce(page([entry()],'next')).mockResolvedValueOnce({...page([entry('wrong')]),snapshot_token:'different'});
 let refresh=0; const view=render(<JobConversation tenant="tenant" job="job" onOpen={vi.fn()}/>);
 fireEvent.click(await screen.findByRole('button',{name:'Load more events'}));
 expect(await screen.findByText(/History snapshot changed during pagination/)).toBeInTheDocument();
 expect(screen.queryByText('wrong')).not.toBeInTheDocument();
 expect(screen.getByLabelText('Recorded request step')).toBeInTheDocument();
});
it('CV-030 ignores a late refresh that would restore an obsolete live tail',async()=>{
 const observation=(status:string)=>({availability:'available' as const,value:{tenant_id:'tenant',job_id:'job',status,store:status==='COMPLETED'?'ARCHIVED':'ACTIVE',completion_status:status==='COMPLETED'?'success':undefined} as any});
 let resolve!:(value:any)=>void;
 vi.mocked(getConversation).mockResolvedValueOnce({...page(),activity:observation('ACTIVE')})
 .mockImplementationOnce(()=>new Promise(r=>{resolve=r;}))
 .mockResolvedValueOnce({...page(),activity:observation('COMPLETED'),final_documents:{availability:'available',value:{job_id:'job',state:'empty'}}});
 const view=render(<JobConversation tenant="tenant" job="job" onOpen={vi.fn()}/>);
 await screen.findByText('Running');
 view.rerender(<JobConversation tenant="tenant" job="job" refreshKey={1} onOpen={vi.fn()}/>);
 view.rerender(<JobConversation tenant="tenant" job="job" refreshKey={2} onOpen={vi.fn()}/>);
 await screen.findByText('No returned documents');
 await act(async()=>resolve({...page(),activity:observation('ACTIVE')}));
 expect(screen.queryByLabelText('Current job activity')).not.toBeInTheDocument();
});

it('CV-008 keeps paging before activity and omits coverage copy',async()=>{
 vi.mocked(getConversation).mockResolvedValue({...page([],'next'),publication_coverage:'partial',activity:{availability:'available',value:{tenant_id:'tenant',job_id:'job',status:'ACTIVE',store:'ACTIVE'} as any}});
 let refresh=0; const view=render(<JobConversation tenant="tenant" job="job" onOpen={vi.fn()}/>);
 const more=await screen.findByRole('button',{name:'Load more events'});
 const tail=screen.getByLabelText('Current job activity');
 expect(more.compareDocumentPosition(tail)&Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
 expect(screen.queryByText(/Publication coverage|History coverage/)).not.toBeInTheDocument();
});
it('CV-029 unavailable sections preserve readable history without inferred status',async()=>{
 vi.mocked(getConversation).mockResolvedValue({...page(),activity:{availability:'unavailable'},final_documents:{availability:'unavailable'}});
 let refresh=0; const view=render(<JobConversation tenant="tenant" job="job" onOpen={vi.fn()}/>);
 expect(await screen.findByText('Returned documents unavailable')).toBeInTheDocument();
 expect(screen.getByText('Status unavailable')).toBeInTheDocument();
 expect(screen.getByLabelText('Accepted response')).toHaveTextContent('Keep original');
});
it('CV-030 late old-job sections never appear in the newly selected job',async()=>{
 let resolve!:(value:any)=>void;
 vi.mocked(getConversation).mockImplementationOnce(()=>new Promise(r=>{resolve=r;})).mockResolvedValueOnce({...page([]),job_id:'other',final_documents:{availability:'available',value:{job_id:'other',state:'empty'}}});
 const view=render(<JobConversation tenant="tenant" job="job" onOpen={vi.fn()}/>);
 view.rerender(<JobConversation tenant="tenant" job="other" onOpen={vi.fn()}/>);
 await screen.findByText('No returned documents');
 await act(async()=>resolve({...page(),final_documents:{availability:'available',value:{job_id:'job',state:'present',manifest_id:'old',documents:[{alias:'obsolete',resolution:'stored',producer:{jobId:'old',taskOrdinal:1,name:'obsolete'}}]}}}));
 expect(screen.queryByRole('link',{name:'obsolete'})).not.toBeInTheDocument();
 expect(screen.getByText('No returned documents')).toBeInTheDocument();
});
it('CV-012 announces new merge-only activity during background refresh',async()=>{
 const merge={entry_id:'m',tenant_id:'tenant',job_id:'job',invocation_id:'i',job_attempt:1,task_attempt:1,result_ordinal:1,candidate_sha:'sha',candidate_subject:'New publication',publication_branch:'main',publication_disposition:'published',evidence_availability:'recorded'} as const;
 vi.mocked(getConversation).mockResolvedValueOnce({...page([]),merges:[]}).mockResolvedValueOnce({...page([]),merges:[merge],events:[{ordinal:1,invocation_id:'i',kind:'merge_completion',entry_id:'m'}]});
 const view=render(<JobConversation tenant="tenant" job="job" onOpen={vi.fn()}/>);
 await screen.findByText('No retained events in this history.');
 view.rerender(<JobConversation tenant="tenant" job="job" refreshKey={1} onOpen={vi.fn()}/>);
 expect(await screen.findByText('New thread activity available')).toBeInTheDocument();
 expect(screen.getByLabelText('Verified publication')).toHaveTextContent('New publication');
});

it.each([undefined,null,''])('CV-003 CV-032 missing subject %s uses the explicit fallback',candidate_subject=>{
 render(<MergeCard merge={{entry_id:'m',tenant_id:'tenant',job_id:'job',invocation_id:'i',job_attempt:1,task_attempt:1,result_ordinal:2,operation:'merge:merge',candidate_sha:'sha',candidate_subject,publication_branch:'main',publication_disposition:'published',evidence_availability:'recorded'}}/>);
 expect(screen.getAllByText(/Commit message not recorded/)).toHaveLength(2);
});

describe('inbox folded history', () => {
 it('lists review documents and extra recorded files together, once per stored file', () => {
  const request = reviewV2Fixture();
  const file = (name:string, ordinal:number) => ({kind:'stored' as const, name, stored:{key:{jobId:'child', taskOrdinal:ordinal, name, sizeBytes:1}}});
  const notes = file('notes.md', 2);
  request.documents = {...request.documents, notes, alias:notes};
  const member = (artifact_id:string, ref:unknown) => ({artifact_id, ref, availability:'retained', associations:[]});
  const log = file('_c2j/git-stderr.txt', 3);
  const saved = {...entry(), accepted_response:{present:false}, form_fields:{presentation:{type:'review/v2'},request},
    review_attachments:{request:[member('notes', notes), member('stderr',log), member('log alias',log), member('other',file('notes.md',3))],response:[]}};
  render(<FoldedConversationTimeline entries={[saved]} tenant="tenant" job="job" onOpen={vi.fn()} />);
  expect(screen.getAllByRole('heading',{name:'Attachments'})).toHaveLength(1);
  const files = within(screen.getByRole('navigation',{name:'Review attachments'}));
  expect(files.getAllByRole('button',{name:'notes.md'})).toHaveLength(2);
  expect(files.getAllByRole('button',{name:'_c2j/git-stderr.txt'})).toHaveLength(1);
 });

 it('shows a feedback preview only while its message is collapsed', () => {
  const request = reviewV2Fixture();
  request.directions = [{id:'instruct', label:'Give instructions', feedback_required:true, continues_review:false}];
  const feedback = 'Keeping them private from inspection was not a requirement. Ordinary task history visibility is fine for this workflow.';
  const saved = {...entry(), form_fields:{presentation:{type:'review/v2'}, request},
    accepted_response:{present:true, raw:{response:{direction:'instruct', feedback}}}};
  const {container} = render(<FoldedConversationTimeline entries={[saved]} onOpen={vi.fn()} />);
  const summary = container.querySelectorAll('.inbox-history-message > summary')[1];
  const fullAnswer = 'Give instructions · ' + feedback;
  expect(summary).toHaveTextContent('Feedback');
  expect(summary).not.toHaveTextContent('Give instructions');
  expect(screen.getByText(fullAnswer)).toBeVisible();
  fireEvent.click(summary);
  expect(summary.querySelector('.thread-message-subject')?.textContent).toBe(fullAnswer.slice(0, 117).trimEnd() + '…');
  fireEvent.click(summary);
  expect(summary.querySelector('.thread-message-subject')).toBeNull();
  expect(screen.getByText(fullAnswer)).toBeVisible();
 });

 it('shows the answer and prompt in the follow-up review without repeating the reviewer message', () => {
  const request = reviewV2Fixture();
  request.documents = {};
  delete request.document_metadata;
  delete request.overview_document_id;
  const question = 'What survives a restart?';
  const answer = 'The original attachments remain available.';
  const first = {
    ...entry('first'),
    form_fields: { presentation: { type: 'review/v2' }, request },
    accepted_response: { present: true, raw: { response: { direction: 'ask', feedback: question } } },
    review_attachments: { request: [], response: [] },
  };
  const followUp = {
    ...first, entry_id: 'follow-up', accepted_response: { present: false },
    form_fields: { ...first.form_fields, request: { ...request, conversation: [
      { role: 'human', direction: 'ask', text: question, attachments: [], receipt: {} },
      { role: 'agent', text: answer, attachments: [] },
    ] } },
  };
  const { container } = render(<FoldedConversationTimeline entries={[first, followUp]} onOpen={vi.fn()} tenant="tenant" job="job" />);
  const labels = container.querySelectorAll('.inbox-history-message > summary .thread-message-label');
  expect(Array.from(labels, label => label.textContent)).toEqual(['Review', 'Question', 'Review']);
  const message = within(within(occurrence('follow-up') as HTMLElement).getByRole('region', { name: 'Review message' }));
  expect(message.queryByText(question)).toBeNull();
  expect(message.getByText(answer)).toBeVisible();
  expect(message.getByText(request.question)).toBeVisible();
  expect(getConversationEntry).not.toHaveBeenCalled();
 });

 it('reveals each earlier review independently and keeps the latest instance of each review ID visible', () => {
  const review = (id: string, reviewId: string) => ({
    ...entry(id),
    title: {present:true, raw:'Same title'},
    form_fields: {presentation:{type:'review/v2'}, request:{
      ...reviewV2Fixture(), review_id:reviewId, question:`Read ${id}`,
    }},
    accepted_response: {present:false},
    review_attachments: {request:[], response:[]},
  });
  const entries = [review('a1','A'), review('b1','B'), review('a2','A'), review('b2','B')];
  const props = {entries, onOpen:vi.fn(), tenant:'tenant', job:'job'};
  const {rerender} = render(<FoldedConversationTimeline {...props} />);
  const message = (id: string) => within(occurrence(id) as HTMLElement);
  fireEvent.click(screen.getByText('2 earlier messages'));
  for (const id of ['a1', 'b1', 'a2']) fireEvent.click(occurrence(id)!.querySelector('summary')!);
  const repeated = '… (repeated content)';
  for (const id of ['a1', 'b1', 'a2', 'b2']) expect(message(id).getByText(`Read ${id}`)).toBeVisible();
  expect(screen.getAllByRole('button', {name: repeated})).toHaveLength(2);
  expect(message('a1').queryByLabelText('Selected document')).toBeNull();
  expect(message('a2').getByLabelText('Selected document')).toBeVisible();
  expect(message('b2').getByLabelText('Selected document')).toBeVisible();
  const body = message('a1').getByRole('region', {name:'Review message'});
  expect(occurrence('a1')!.querySelector('.review-message-divider')).toBeNull();
  fireEvent.click(within(body).getByRole('button', {name:repeated}));
  expect(within(body).getByRole('button', {name:'Hide repeated content'})).toHaveAttribute('aria-expanded', 'true');
  expect(message('a1').getByLabelText('Selected document')).toBeVisible();
  expect(message('b1').queryByLabelText('Selected document')).toBeNull();
  rerender(<FoldedConversationTimeline {...props} currentRequestId="native-live" trailing={[{
    key:'live', reviewId:'A', sender:'Cell', subject:'Newest A', node:<p>Read live A</p>,
  }]} />);
  expect(screen.getByText('Read live A')).toBeVisible();
  expect(message('a2').getByText('Read a2')).toBeVisible();
  expect(message('a2').getByRole('button', {name:repeated})).toBeVisible();
  fireEvent.click(occurrence('b2')!.querySelector('summary')!);
  expect(message('b2').getByLabelText('Selected document')).toBeVisible();
  expect(message('a1').getByLabelText('Selected document')).toBeVisible();
 });

 it('shows a saved review permalink once while retaining its accepted reply', () => {
  const request = reviewV2Fixture();
  const saved = {...entry(), form_fields:{presentation:{type:'review/v2'}, request}};
  const {container} = render(<FoldedConversationTimeline entries={[saved]} onOpen={vi.fn()}
    trailing={[{key:'selected', forceOpen:true, reviewId:request.review_id, sender:'Cell', subject:'Review', node:<p>Selected review body</p>}]} />);
  expect(screen.queryByText('… (repeated content)')).toBeNull();
  expect(screen.getByText('Selected review body')).toBeVisible();
  const rows = container.querySelectorAll('.inbox-history-message');
  expect(rows).toHaveLength(2);
  expect(rows[0]).toHaveTextContent('Selected review body');
  expect(rows[0].querySelector('summary')).toHaveTextContent('Original review');
  expect(rows[1]).toHaveTextContent('Keep original');
 });

 it.each([['success', 'Completion'], ['failed_timeout', 'Failure'], ['cancelled', 'Cancellation']])(
  'labels a terminal job with status %s as %s', async (completion_status, label) => {
   vi.mocked(getConversation).mockResolvedValue(page([]));
   const metadata = { status: 'COMPLETED', store: 'ARCHIVED', completion_status } as import('@colony2/shared').RecipeJob;
   render(<JobConversation tenant="tenant" job="job" folded onOpen={vi.fn()} metadata={metadata} />);
   const completion = within(await screen.findByRole('region', { name: 'Job completion' }));
   expect(completion.getByText(label, { selector: '.thread-message-label' })).toBeVisible();
  },
 );

 it('folds each retained message and hides the middle of long conversations', async () => {
  const { FoldedConversationTimeline } = await import('./JobConversation');
  const entries = ['first', 'second', 'third', 'last'].map(id => ({ ...entry(id), kind: 'ordinary', title: { present: true, raw: id } }));
  const { container } = render(<FoldedConversationTimeline page={page(entries)} entries={entries} cellName="platform" onOpen={vi.fn()} />);
  expect(screen.getByText('2 earlier messages')).toBeVisible();
  expect(container.querySelectorAll('.inbox-history-message')).toHaveLength(4);
  expect(container.querySelectorAll('.inbox-history-message[open]')).toHaveLength(1);
  expect(container.querySelector('.inbox-history-message[open]')).toHaveTextContent('last');
  expect(container.querySelector('.inbox-history-message[open] summary .thread-message-label')).toHaveTextContent('Question');
  expect(container.querySelector('.inbox-history-message[open] .conversation-response .thread-message-label')).toHaveTextContent('Answer');
  fireEvent.click(screen.getByText('first', { selector: '.thread-message-subject' }));
  expect(container.querySelector('.inbox-history-message')).toHaveAttribute('open');
  fireEvent.click(screen.getByText('2 earlier messages'));
  expect(container.querySelector('.inbox-history-middle')).toHaveAttribute('open');
 });
 it('omits the open pending request from prior context and tolerates an absent title', async () => {
  const { FoldedConversationTimeline } = await import('./JobConversation');
  const current = { ...entry('current'), request_id: 'native', accepted_response: { present: false } };
  const previous = { ...entry('previous'), title: undefined } as unknown as HistoryEntry;
  render(<FoldedConversationTimeline entries={[previous, current]} currentRequestId="native" onOpen={vi.fn()} />);
  const row = occurrence('previous')!;
  expect(row).not.toHaveAttribute('open');
  fireEvent.click(row.querySelector('summary')!);
  expect(within(row as HTMLElement).getByText('Proceed?', {selector:'.conversation-question'})).toBeVisible();
  expect(row.querySelector('.thread-message-subject')).toBeNull();
  fireEvent.click(row.querySelector('summary')!);
  expect(screen.getByText('Proceed?', { selector: '.thread-message-subject' })).toBeVisible();
  expect(occurrence('current')).toBeNull();
  expect(occurrence('previous')).toBeInTheDocument();
 });
});
