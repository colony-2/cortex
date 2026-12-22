import { jobThreadPath } from '../utils/jobThreadPath';
import { JobActionIcons } from '../components/JobActionIcons';
import RestartJobDialog from '../components/RestartJobDialog';
import { Button, Modal, Tooltip } from 'antd';
import { AimOutlined, ArrowLeftOutlined, CommentOutlined, CloseOutlined, InfoCircleOutlined, ReloadOutlined } from '@ant-design/icons';
import JobActionDialog from '../components/JobActionDialog';
import { canArchiveImmediately, isFinishedJob } from '../utils/jobStatus';
import { useJobCancellation } from './useJobCancellation';
import { useEffect, useImperativeHandle, useLayoutEffect, useReducer, useRef, useState, type ReactNode, type Ref } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import type { TreeNode } from '@colony2/shared';
import { dagPath, dagReturnPath, nextGraphHistoryIndex } from './navigation';
import { usePhoneGraph } from './phoneGraph';
import { useTreeGestures } from './useTreeGestures';
import { Traversal, emptyWait } from './traversal';
import { headline, jobStatus, statusPalette } from './presentation';
import { timing } from './timing';
import { waitTargets, type WaitTarget } from './waits';
import { TargetLink, WaitPane } from './WaitPane';
import { GEOMETRY, layoutGraph, revealPaths } from './layout';
import { useOptionalJobInbox } from '../hooks/useJobInbox';
export { GEOMETRY } from './layout';
export default function TreePage(){
  const {projectId='',jobId=''}=useParams(),location=useLocation(),navigate=useNavigate();
  const returnTo=dagReturnPath(location.state?.treeWaitFrom,projectId);
  return <main>{returnTo&&<nav className="tree-wait-return"><Link className="compact-touch-link" to={returnTo}>Back to waiting job graph</Link></nav>}<TreeWorkspace key={JSON.stringify([projectId,jobId])} tenant={projectId} entry={jobId}
    onCloseGraph={() => navigate(returnTo ?? `/project/${encodeURIComponent(projectId)}/jobs`, {
      replace: true, state: returnTo ? undefined : { focusJobsHeading: true },
    })}/></main>;
}
function TreePrompt({ prompt }: { prompt: string }) {
  const [expanded, setExpanded] = useState(false);
  const excerpt = prompt.match(/^\s*\S+(?:\s+\S+){74}(?=\s+\S)/)?.[0];
  return <div className="tree-prompt">
    <strong>Prompt</strong>
    <p>{excerpt && !expanded ? `${excerpt.trim()}…` : prompt}</p>
    {excerpt && <Button size="small" type="text" aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>{expanded ? 'Show less' : 'Show more'}</Button>}
  </div>;
}
export interface TreeWorkspaceActions {
  reconcileEntry(scope: string, action: 'cancel' | 'archive', succeeded: string[], failures?: {id:string; error:string}[]): Promise<boolean>;
}
export function TreeWorkspace({tenant,entry,active=true,embedded=false,onCloseGraph,onJobChanged,relationships,actionsRef}:{tenant:string;entry:string;active?:boolean;embedded?:boolean;onCloseGraph?:()=>void;onJobChanged?:(node:TreeNode)=>void;relationships?:ReactNode;actionsRef?:Ref<TreeWorkspaceActions>}){
  const inbox=useOptionalJobInbox();
  const [action, setAction] = useState<{job:TreeNode; type:"restart" | "archive"}>();
  const pending=new Set(inbox?.tenant===tenant?inbox.pending.map(input=>input.id):[]);
  const [,update]=useReducer(n=>n+1,0),traversal=useRef<Traversal>();
  const [selected,select]=useState(entry),[collapsed,collapse]=useState(new Set<string>()),[search,setSearch]=useState(''),[zoom,setZoom]=useState(1),[preferredTarget,setPreferredTarget]=useState<string>();
  const [selectedSearchMatch,setSelectedSearchMatch]=useState<string>();
  const [actionSearchReveals,setActionSearchReveals]=useState(new Set<string>());
  const cancellation=useJobCancellation(tenant,entry,onJobChanged,retainActionSearchReveal),detailHeading=useRef<HTMLHeadingElement>(null),viewport=useRef<HTMLDivElement>(null),selectedCard=useRef<HTMLButtonElement>(null),initiallyRevealed=useRef(false);
  const workspace = useRef<HTMLDivElement>(null);
  const detailPane = useRef<HTMLElement>(null);
  const phone = usePhoneGraph() && active;
  const location = useLocation(), navigate = useNavigate();
  const detailEntry = location.state?.treePhoneDetail;
  const detailEntryJob = typeof detailEntry?.job === 'string' && detailEntry.path === location.pathname + location.search
    && detailEntry.index > 0 && detailEntry.index === window.history.state?.idx ? detailEntry.job as string : undefined;
  const phoneDetails = phone && !!detailEntryJob;
  const closeButton = useRef<HTMLButtonElement>(null), backButton = useRef<HTMLButtonElement>(null);
  const cardOpener = useRef<HTMLButtonElement>();
  const revealOnReturn = useRef<() => void>();
  const gestures = useTreeGestures(viewport, phone, zoom, setZoom);
  const closeDetails = () => navigate(-1);
  const openDetails = (card: HTMLButtonElement, job: string) => {
    if (!phone) return;
    cardOpener.current = card;
    navigate(location, { state: { ...location.state,
      treePhoneDetail: { job, path: location.pathname + location.search, index: nextGraphHistoryIndex() },
    }});
  };
  const foreground = phoneDetails ? 'details' : phone ? 'graph' : undefined;
  useLayoutEffect(() => {
    if (foreground === 'details') {
      backButton.current?.focus({ preventScroll: true });
    } else if (foreground === 'graph') {
      const reveal = revealOnReturn.current;
      revealOnReturn.current = undefined;
      if (reveal) reveal();
      else (cardOpener.current?.isConnected ? cardOpener.current : closeButton.current)?.focus({ preventScroll: true });
      cardOpener.current = undefined;
    }
  }, [foreground]);
  const scrollPosition = useRef<{ left: number; top: number }>();
  const restoreScroll = useRef(false);
  const [showRelationships, setShowRelationships] = useState(false);
  useEffect(() => { if (!active) setShowRelationships(false); }, [active]);
  useLayoutEffect(() => { if (detailPane.current) detailPane.current.scrollTop = 0; }, [selected, phoneDetails]);
  useLayoutEffect(() => {
    const element = workspace.current;
    if (!element || !active || phone) return;
    const measure = () => {
      const top = element.getBoundingClientRect().top + window.scrollY;
      const available = window.innerHeight - top - (embedded || window.innerWidth >= 768 ? 24 : 12);
      element.style.setProperty('--tree-workspace-height', `${Math.max(280, available)}px`);
    };
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure);
    for (const header of document.querySelectorAll('.app-header, .job-story-header, .job-detail-tabs')) observer?.observe(header);
    window.addEventListener('resize', measure);
    return () => { observer?.disconnect(); window.removeEventListener('resize', measure); };
  }, [active, embedded, phone]);
  const [now,setNow]=useState(Date.now),[documentVisible,setDocumentVisible]=useState(document.visibilityState!=='hidden');
  const visible=active&&documentVisible,visibleRef=useRef(visible);visibleRef.current=visible;
  const previousConsumer=useRef(entry),focusedCard=useRef<HTMLElement>();
  useEffect(()=>{const changed=()=>setDocumentVisible(document.visibilityState!=='hidden');document.addEventListener('visibilitychange',changed);return()=>document.removeEventListener('visibilitychange',changed);},[]);
  useEffect(()=>{if(!visible)return;setNow(Date.now());const timer=window.setInterval(()=>setNow(Date.now()),1000);return()=>window.clearInterval(timer);},[visible]);
  useEffect(()=>{
    const controller=new Traversal(tenant,entry,update);traversal.current=controller;select(entry);collapse(new Set());initiallyRevealed.current=false;controller.interrupted=true;
    scrollPosition.current=undefined;restoreScroll.current=false;
    let current=true;queueMicrotask(()=>{if(current&&visibleRef.current&&controller.interrupted)void controller.run();});
    return()=>{current=false;controller.cancel();};
  },[tenant,entry]);
  const wasActive = useRef(active);
  useEffect(()=>{const controller=traversal.current;if(!visible)controller?.pause();else queueMicrotask(()=>{if(traversal.current===controller&&visibleRef.current&&controller?.interrupted)void controller.run();});},[visible]);
  const traversalForRoute = traversal.current;
  const controller = traversalForRoute?.tenant === tenant && traversalForRoute?.entry === entry ? traversalForRoute : undefined;
  const discovery = controller?.state;
  const pendingDiscovery = !discovery || discovery.loading || controller?.interrupted;
  const state = controller?.interrupted ? undefined : discovery;
  const graph = state?.graph;
  const hasDiagram = !!graph?.nodes.size && !state?.error;
  useLayoutEffect(() => {
    const returning = active && !wasActive.current;
    wasActive.current = active;
    if (returning && visible && discovery?.observed && !controller?.interrupted) {
      restoreScroll.current = true;
      controller?.refresh();
      return;
    }
    if (!embedded) return;
    if (!visible || !hasDiagram) {
      restoreScroll.current = true;
      return;
    }
    const element = viewport.current, position = scrollPosition.current;
    if (!restoreScroll.current || !element?.clientWidth || !element.clientHeight) return;
    restoreScroll.current = false;
    if (!position) return;
    element.scrollLeft = Math.min(position.left, element.scrollWidth - element.clientWidth);
    element.scrollTop = Math.min(position.top, element.scrollHeight - element.clientHeight);
  });
  useEffect(()=>{
    const card = selectedCard.current;
    if(!visible||!state||state.loading||!state.nodes.has(entry)||initiallyRevealed.current||!card)return;
    initiallyRevealed.current=true;
    if(selected===entry)card.scrollIntoView?.({block:'center',inline:'center'});
  });
  const nodes=state?[...state.nodes.values()].map(cancellation.overlay):[],byID=new Map(nodes.map(n=>[n.job_id,n]));
  const query = search.toLowerCase();
  const matchesSearch = (node:TreeNode) => !!query && [node.job_id,node.cell,node.job_type,node.status,node.completion_status,node.title,node.prompt].some(value=>value?.toLowerCase().includes(query));
  const matches = new Set(nodes.filter(matchesSearch).map(node=>node.job_id));
  function retainActionSearchReveal(node:TreeNode) {
    if (matches.has(node.job_id) && !matchesSearch(node)) setActionSearchReveals(previous=>new Set([...previous,node.job_id]));
  }
  useImperativeHandle(actionsRef, () => ({
    reconcileEntry: async (scope, action, succeeded, failures = []) => {
      if (scope !== JSON.stringify([tenant, entry])) return false;
      return cancellation.reconcile(entry, action, succeeded, failures);
    },
  }));
  const targetRows=graph?[...graph.edges.values()].filter(e=>e.kind==='wait').flatMap(e=>e.rows):[];
  const allTargets=waitTargets(targetRows),waits=controller?.waitView(selected)||{tenant,state:emptyWait(),rows:[],canLoad:false,refresh:()=>{},load:async()=>{}};
  const targets=waitTargets(waits.rows);
  const revealJobs=new Set([...matches,...actionSearchReveals]);
  if(selectedSearchMatch===selected)revealJobs.add(selected);
  const reveal=graph?revealPaths(graph,[...revealJobs].map(id=>graph.key(id)).concat(preferredTarget?[preferredTarget]:[])):new Set<string>();
  const layout=graph?layoutGraph(graph,collapsed,reveal):{positions:new Map(),routes:new Map(),width:320,height:280,parents:new Map()};
  const {positions,routes,width:canvasWidth,height:canvasHeight}=layout,{width,height}=GEOMETRY;
  const drawnKeys=new Set(allTargets.filter(t=>positions.has(t.key)).map(t=>t.key));
  const detail=byID.get(selected),cancellationState=detail&&cancellation.state(detail.job_id);
  const detailStatus=detail&&jobStatus(detail,pending.has(detail.job_id)).label;
  useEffect(()=>{if(visible&&detail)controller?.inspect(detail.job_id);},[selected,detail?.job_id,visible,controller]);
  const needsCancellationDetail = !!detail && detail.job_type !== 'recipe' && isFinishedJob(detail)
    && detail.completion_status === 'cancelled' && !detail.cancellation && !cancellationState?.node;
  useEffect(() => {
    if (visible && needsCancellationDetail) void cancellation.refresh(selected);
  }, [selected, visible, needsCancellationDetail]);
  const selectedKey=graph?.key(selected),incoming=graph?[...graph.edges.values()].filter(e=>e.kind==='wait'&&e.target===selectedKey):[];
  const selectRuntime=(id:string)=>{const consumer=graph&&[...graph.edges.values()].find(e=>e.kind==='wait'&&e.target===graph.key(id));if(consumer)previousConsumer.current=graph!.nodes.get(consumer.source)!.id;select(id);setSelectedSearchMatch(previous=>matches.has(id)||previous===id?id:undefined);setPreferredTarget(undefined);if(visible)controller?.inspect(id);};
  useEffect(() => { if (detailEntryJob) select(detailEntryJob); }, [detailEntryJob]);
  const selectTarget=(target:WaitTarget)=>{previousConsumer.current=selected;selectRuntime(target.id);setPreferredTarget(target.key);};
  const revealInGraph = (reveal: () => void) => {
    if (phoneDetails) {
      revealOnReturn.current = () => requestAnimationFrame(reveal);
      closeDetails();
    } else requestAnimationFrame(reveal);
  };
  const showTarget=(target:WaitTarget)=>{setPreferredTarget(target.key);revealInGraph(()=>{
    const el=[...(viewport.current?.querySelectorAll<HTMLElement>('[data-wait-ref],[data-job-id]')||[])].find(e=>e.dataset.waitRef===target.key||e.dataset.jobId===target.id);
    if (phone) (el?.querySelector<HTMLButtonElement>('.tree-card-select') ?? el ?? closeButton.current)?.focus({preventScroll:true});
    el?.scrollIntoView?.({block:'center',inline:'center',behavior:'smooth'});
  });};
  useEffect(()=>{
    if(!graph||state?.loading)return;
    if(selected!==entry&&!graph.nodes.has(graph.key(selected))){select(graph.nodes.has(graph.key(previousConsumer.current))?previousConsumer.current:entry);requestAnimationFrame(()=>detailHeading.current?.focus({preventScroll:true}));}
    const old=focusedCard.current;if(old&&!old.isConnected&&(!document.activeElement||document.activeElement===document.body)){focusedCard.current=undefined;requestAnimationFrame(()=>{const key=old.dataset.waitRef;const item=key&&graph.nodes.get(key);const card=item&&[...(viewport.current?.querySelectorAll<HTMLElement>('[data-job-id] .tree-card-select')||[])].find(el=>el.closest<HTMLElement>('[data-job-id]')?.dataset.jobId===item.id);if(card)card.focus({preventScroll:true});else detailHeading.current?.focus({preventScroll:true});});}
  });
  const toggle=(key:string)=>collapse(old=>{const next=new Set(old);next.has(key)?next.delete(key):next.add(key);return next;});
  const findEntry=()=>{selectRuntime(entry);collapse(new Set());revealInGraph(()=>{selectedCard.current?.focus({preventScroll:true});selectedCard.current?.scrollIntoView?.({block:'center',inline:'center',behavior:'smooth'});});};
  const root=state?.confirmedRoot?byID.get(state.confirmedRoot):undefined;
  const branchText=(id:string)=>{const b=state?.branches.get(id);const kids=graph&&[...graph.edges.values()].some(e=>e.kind==='child'&&e.source===graph.key(id));return b?.reason||(b?.state==='exhausted'&&!kids?'No children found in this traversal':b?.state||'pending');};
  const incomplete=!!controller?.interrupted||!!controller?.canResume||!!state?.boundary||!!state?.stop||!!state?.warnings.length||[...(state?.branches.values()||[])].some(b=>b.state!=='exhausted')||[...(state?.waits.entries()||[])].some(([id,b])=>controller?.distances().has(graph!.key(id))&&(b.state!=='exhausted'||b.observation.snapshot?.state!=='available'||b.observation.snapshot.status==='PENDING_JOBS'&&!b.observation.rows.length&&!b.observation.hasGoalWait))||!!state?.summaries.size;
  const cycles=graph?.components().filter(c=>c.length>1||[...graph.edges.values()].some(e=>e.source===c[0]&&e.target===c[0]))||[];
  const returnTo=dagPath(tenant,entry,phone && !embedded ? undefined : byID.get(entry)?.job_type);
  return <section className={`${embedded?'execution-tree':'app-page execution-tree'}${phone?' tree-phone':''}`} onFocusCapture={e=>{const el=(e.target as HTMLElement).closest<HTMLElement>('[data-job-id],[data-wait-ref]');if(el)focusedCard.current=el;}}>
    <div className="tree-workspace" ref={workspace}>
      <div className="tree-diagram-column" {...(phoneDetails ? { inert: '' } : {})}>
        {phone && <button ref={closeButton} type="button" className="tree-phone-close" aria-label="Close graph" onClick={onCloseGraph}><CloseOutlined aria-hidden /></button>}
        {!phone && <div className="tree-toolbar" role="group" aria-label="Graph zoom">
          <button aria-label="Zoom out" onClick={()=>setZoom(z=>Math.max(.05,z-.2))}>−</button>
          <output aria-label="Zoom">{Math.round(zoom*100)}%</output>
          <button aria-label="Zoom in" onClick={()=>setZoom(z=>Math.min(2,z+.2))}>+</button>
          <button onClick={()=>setZoom(Math.max(.05,Math.min(1,(viewport.current?.clientWidth||800)/canvasWidth,(viewport.current?.clientHeight||500)/canvasHeight)))}>Fit</button>
          {relationships && <Tooltip title="Related jobs"><Button aria-label="Related jobs" icon={<InfoCircleOutlined aria-hidden />} onClick={() => setShowRelationships(true)} /></Tooltip>}
        </div>}
        {state?.error?<div className="tree-entry-error" role="alert"><p>{state.error}</p><button onClick={()=>void controller?.run()}>Retry entry</button></div>:<div ref={viewport} className="tree-viewport" aria-label="Execution diagram" onScroll={event => {
          const element = event.currentTarget;
          if (embedded && visible && hasDiagram && !restoreScroll.current && element.clientWidth && element.clientHeight) {
            scrollPosition.current = { left: element.scrollLeft, top: element.scrollTop };
          }
        }} {...gestures}><div className="tree-zoom-frame" style={{width:canvasWidth*zoom,height:canvasHeight*zoom}}><div className="tree-canvas" style={{width:canvasWidth,height:canvasHeight,transform:`scale(${zoom})`}}>
          <svg aria-label="Runtime parent connections" width="100%" height="100%">{graph&&[...graph.edges.values()].filter(e=>e.kind==='child'&&routes.has(e.key)).map(e=><path key={e.key} data-parent={graph.nodes.get(e.source)?.id} data-child={graph.nodes.get(e.target)?.id} d={routes.get(e.key)!.path} className={e.previous?'tree-waits-previous':''}/>)}</svg>
          <svg className="tree-wait-connections" aria-label="Waits-for connections" width="100%" height="100%">
            <defs><marker id={`wait-arrow-${embedded?'embedded':'standalone'}`} markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto"><polygon points="0,0 8,4 0,8" fill="#6941a5"/></marker></defs>
            {graph&&[...graph.edges.values()].filter(e=>e.kind==='wait'&&routes.has(e.key)).map(e=>{const route=routes.get(e.key)!,conditions=[...new Set(e.rows.map(r=>r.legacy?'legacy':r.condition))].join(', ');return <g key={e.key} className={e.previous?'tree-waits-previous':''}><path data-wait-source={graph.nodes.get(e.source)?.id} data-wait-target={e.target} markerEnd={`url(#wait-arrow-${embedded?'embedded':'standalone'})`} d={route.path}><title>Waits for · {conditions} · {graph.nodes.get(e.target)?.id}</title></path><text x={route.label.x} y={route.label.y+12}>{conditions.length>18?'Wait conditions':conditions}</text></g>;})}
          </svg>
          {graph&&[...positions].map(([key,p])=>{const item=graph.nodes.get(key)!;const n=byID.get(item.id),target=allTargets.find(t=>t.key===key);if(!n)return <button key={key} data-wait-ref={key} className="tree-wait-reference" style={{left:p.x,top:p.y,width,height}} aria-label={`Job wait target · ${item.id}`} aria-pressed={phone?undefined:selected===item.id} onClick={event=>{if(target){selectTarget(target);openDetails(event.currentTarget,item.id);}}}><span>Job summary unavailable</span><strong>{item.id}</strong><span>{state?.summaries.get(item.id)?.state==='loading'?'Loading summary…':'Select to inspect'}</span></button>;
            const status=jobStatus(n,pending.has(n.job_id));
            const [fill,border,text]=statusPalette[status.color]||statusPalette.default,time=timing(n,state?.family.has(n.job_id)?root:undefined,now,!state?.family.has(n.job_id));
            const hasKids=[...graph.edges.values()].some(e=>e.source===key&&e.target!==key);
            const archived = cancellation.state(item.id)?.archivedFromInbox;
            return <div key={key} data-job-id={item.id} className={`tree-card ${target?'tree-job-wait-target':''} ${item.id===entry?'tree-entry':''} ${matches.has(item.id)?'tree-match':''}`} style={{left:p.x,top:p.y,width,height,background:fill,borderColor:border,color:text}}><button className="tree-card-select" ref={item.id===entry?selectedCard:undefined} aria-label={`${headline(n)} · ${n.cell||'Unknown cell'}${item.id===entry?' · Opened job':''}${archived?' · Archived from inbox':''}`} aria-pressed={phone?undefined:selected===item.id} onClick={event=>{selectRuntime(item.id);openDetails(event.currentTarget,item.id);}}><span className="tree-cell">{n.cell||'Unknown cell'}</span><strong title={n.title||n.prompt}>{headline(n)}</strong><span className="tree-status">{status.label||'Unknown status'}{archived?' · Archived':''}</span><span>{time.submission}</span><span>{time.span}</span>{item.id===entry&&<span className="tree-opened">Opened job</span>}{target&&<span className="tree-wait-badge">Wait target</span>}</button>{hasKids&&<button className="tree-branch" aria-label={`Toggle branch ${headline(n)}`} aria-expanded={!collapsed.has(key)||reveal.has(key)} onClick={()=>toggle(key)}>{collapsed.has(key)?'Expand':'Collapse'}</button>}</div>;
          })}
        </div></div></div>}
      </div>
      <aside ref={detailPane} aria-label="Selected job details" className="tree-details" tabIndex={0} hidden={phone && !phoneDetails}>
        {phoneDetails && <button ref={backButton} type="button" className="tree-phone-back" onClick={closeDetails}><ArrowLeftOutlined aria-hidden /> Back to graph</button>}
        {state&&!state.error&&<div className="tree-details-header"><h2 ref={detailHeading} tabIndex={-1}>Selected job</h2>
          {detail&&<div className="tree-detail-actions" role="group" aria-label="Selected job actions">
            <JobActionIcons graph={dagPath(tenant, detail.job_id, detail.job_type)} onRefresh={() => controller?.refresh()}
              onRestart={() => setAction({job:detail, type:'restart'})} onArchive={() => setAction({job:detail, type:'archive'})}
              onCancel={cancellation.eligible(detail) ? () => cancellation.open(detail) : undefined} />
            <Tooltip title="Open thread" trigger={['hover','focus']}><Link className="tree-detail-action" aria-label="Open thread" to={jobThreadPath(tenant,detail.job_id)} state={{treeReturnTo:returnTo}}><CommentOutlined/></Link></Tooltip>
          </div>}
        </div>}
        {detail?.prompt && <TreePrompt key={detail.job_id} prompt={detail.prompt} />}
        <div className="tree-tools" role="group" aria-label="Graph tools">
          {phone && relationships && <Button onClick={() => setShowRelationships(true)}>Related jobs for opened job</Button>}
          {!embedded&&!phone&&<Tooltip title="Back to jobs"><Link className="tree-detail-action" aria-label="Back to jobs" to={`/project/${encodeURIComponent(tenant)}/jobs`}><ArrowLeftOutlined/></Link></Tooltip>}
          <Tooltip title="Refresh tree"><Button aria-label="Refresh tree" icon={<ReloadOutlined/>} onClick={()=>controller?.refresh()}/></Tooltip>
          <Tooltip title="Find opened job"><Button aria-label="Find opened job" icon={<AimOutlined/>} disabled={!byID.has(entry)} onClick={findEntry}/></Tooltip>
          {controller && (controller.interrupted || controller.canResume)&&<Button disabled={discovery?.loading} onClick={()=>{if(visibleRef.current)void controller.run();}}>Resume discovery</Button>}
          <input aria-label="Search loaded jobs" placeholder="Find a job" type="search" value={search} onChange={event=>{setSearch(event.target.value);setSelectedSearchMatch(undefined);setActionSearchReveals(new Set());}}/>
          {search&&<output>{matches.size} loaded matches</output>}
        </div>
        {!!allTargets.length&&<div className="tree-wait-actions"><button onClick={()=>showTarget(allTargets[0])}>Reveal wait targets</button><span>{drawnKeys.size} of {allTargets.length} loaded targets drawn</span></div>}
        {state&&!state.error&&<>
        {incoming.length>0&&<section aria-label="Waiting jobs"><h3>Waiting jobs</h3>{incoming.map(edge=><div key={edge.key}><p>Waiting job: {graph?.nodes.get(edge.source)?.id}{edge.previous?' · Previous observation':''}</p>{edge.rows.map(row=><p key={row.key}>Waits for · {row.condition} · Wait {row.waitID}{row.deadline?` · Deadline ${row.deadline}`:''}{row.blockedReason?` · ${row.blockedReason}`:''}</p>)}<button onClick={()=>selectRuntime(graph!.nodes.get(edge.source)!.id)}>Back to waiting job</button></div>)}</section>}
        {detail&&<>
          {state.summaries.has(selected)&&<div role="status"><p>Previous job summary · {state.summaries.get(selected)?.reason||'awaiting verification'}</p><button disabled={state.loading} onClick={()=>void controller?.retrySummary(selected)}>Retry summary</button></div>}
          <p className="tree-detail-status" role="status">{detailStatus||'Unknown status'}{cancellationState?.archivedFromInbox?' · Archived from inbox':''}</p>
          {detail.cancellation && <section aria-label="Cancellation details" className="tree-cancellation-details">
            <h3>Cancellation details</h3>
            <dl><dt>Sender</dt><dd>{detail.cancellation.sender || 'Unknown'}</dd><dt>Note</dt><dd>{detail.cancellation.note}</dd></dl>
          </section>}
          {cancellationState?.busy&&<p role="status">Checking job status…</p>}{cancellationState?.unavailable&&<p role="status">Status unavailable</p>}{cancellationState?.notice&&<p role="status">{cancellationState.notice}</p>}{cancellationState?.error&&<p role="alert">{cancellationState.error}</p>}
          {(!isFinishedJob(detail)&&!cancellation.eligible(detail)||cancellationState?.unavailable)&&<Button disabled={cancellationState?.busy} onClick={()=>void cancellation.refresh(detail.job_id)}>Refresh status</Button>}
          <TargetLink tenant={tenant} id={selected} returnTo={returnTo}/>
          <dl>{Object.entries({Tenant:detail.tenant_id,Job:detail.job_id,Title:detail.title||'Unavailable',Cell:detail.cell||'Unknown',Type:detail.job_type,Store:detail.store||'Unavailable','Cancellation requested':detail.cancel_requested?'Yes':'No',Completion:detail.completion_status||'Unknown',Submitted:detail.created_at||'Unavailable',Updated:detail.updated_at||'Unavailable','Logical termination':detail.archived_at||'Unavailable','Runtime parent':detail.parent_job_id||'No recorded parent','Recipe attribution':detail.recipe_parent_job_id||'None recorded','Child coverage':branchText(detail.job_id),'Wait coverage':waits.state.stopped||waits.state.error||state.waits.get(detail.job_id)?.state||'pending'}).map(([key,value])=><div key={key}><dt>{key}</dt><dd>{value}</dd></div>)}</dl>
          {detail.job_type!=='recipe'&&<p>Generic job summary; no recipe story available.</p>}
          {state.branches.get(detail.job_id)?.state==='failed'&&<button disabled={state.loading} onClick={()=>void controller?.run(detail.job_id)}>Retry child page</button>}
          {(controller?.viewCapped||['limited','malformed'].includes(state.branches.get(detail.job_id)?.state||''))&&<p><Link className="compact-touch-link" to={dagPath(tenant,detail.job_id,detail.job_type)}>Open branch as entry</Link></p>}
          <WaitPane key={selected} controller={waits} targets={targets} drawn={drawnKeys} selectTarget={selectTarget} showTarget={showTarget} returnTo={returnTo}/>
        </>}
        {!detail&&<><code className="tree-wait-identity">{selected}</code><p>{state.summaries.get(selected)?.state==='loading'?'Loading summary…':'Job summary unavailable. Successful incoming wait details are retained.'}</p><button disabled={state.loading} onClick={()=>void controller?.retrySummary(selected)}>Retry summary</button><TargetLink tenant={tenant} id={selected} returnTo={returnTo}/></>}
        </>}
        <section className="tree-coverage" aria-label="Discovery coverage">
          {visible && pendingDiscovery ? <p role="status">Discovering…</p> : <details>
            <summary>{pendingDiscovery?'Partial discovery':discovery?.error?'Entry unavailable':incomplete?'Partial discovery':'Discovery finished'}</summary>
            <p>{discovery?.nodes.size ?? 0} loaded jobs · Started {discovery?.started||'pending'} · Latest observation {discovery?.observed||'pending'}</p>
            {discovery?.previous&&<p>Previous observation · awaiting verification</p>}{discovery?.boundary&&<p>{discovery.boundary}</p>}{discovery?.stop&&<p>{discovery.stop}</p>}{discovery?.warnings.map(w=><p key={w}>{w}</p>)}
            {!!cycles.length&&<p>{cycles.length} cycle boundaries</p>}
          </details>}
        </section>
      </aside>
    </div>
    {relationships && <Modal title="Job relationships" open={active && showRelationships} footer={null} onCancel={() => setShowRelationships(false)} width="min(760px, 94vw)"
      styles={{ body: { maxHeight: '72dvh', overflow: 'auto' } }}>{relationships}</Modal>}
    {action?.type === 'restart' && <RestartJobDialog key={action.job.job_id} projectId={tenant} jobId={action.job.job_id} job={action.job} onClose={() => setAction(undefined)} />}
    {action?.type === 'archive' && <JobActionDialog projectId={tenant} jobIds={[action.job.job_id]} action="archive" job={action.job} immediate={canArchiveImmediately([action.job.job_id], [action.job])}
      onClose={() => setAction(undefined)} onComplete={() => { inbox?.refresh(); }}
      focusFallback={() => detailHeading.current?.focus({ preventScroll: true })}
      onSettled={(succeeded, failures) => cancellation.reconcile(action.job.job_id, 'archive', succeeded, failures)} />}
    {cancellation.target&&<JobActionDialog projectId={cancellation.target.tenant_id} jobIds={[cancellation.target.job_id]} job={cancellation.target} action="cancel" scopeText="Child jobs already submitted will not be cancelled. Running work may take time to stop, and actions already performed will not be undone." disabled={!cancellation.eligible(cancellation.overlay(cancellation.target))&&!cancellation.state(cancellation.target.job_id)?.busy} onBusyChange={cancellation.busy} onSettled={cancellation.settled} onClose={cancellation.close} onComplete={()=>{}} focusFallback={()=>detailHeading.current?.focus({preventScroll:true})}/>}
  </section>;
}
