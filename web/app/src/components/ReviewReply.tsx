import { Component, lazy, Suspense, useEffect, useLayoutEffect, useRef, useState, useId, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { Alert, Button, Dropdown, Modal, Tooltip, message } from 'antd';
import { CheckCircleOutlined, DownOutlined, EditOutlined, ExportOutlined, ImportOutlined, PaperClipOutlined, QuestionCircleOutlined, SettingOutlined } from '@ant-design/icons';
import { useLocation, useNavigate } from 'react-router-dom';
import { changedReviewSettings, createSubmissionId, getUserEmail, inputActivityService, reviewV2ContributionError, reviewV2DirectionPolicy, useInputActivity, validateReviewScalar, type ReviewV2Direction, type ReviewV2Request } from '@colony2/shared';
import { retireReviewRequestDraft, useReviewDraft, useReviewDraftRef, type ReviewDestinationDraft } from '../hooks/useReviewDraft';
import { useReviewV2 } from '../hooks/useReviewV2';
import { useCompact } from '../hooks/useCompact';
import { useComposerViewport } from '../hooks/useComposerViewport';
import { reviewReplyKey, type ReviewReplyTarget } from '../hooks/useReviewReplyDock';
import { reviewInboxPath, reviewThreadPath } from '../utils/reviewDocumentLocation';
import { fileDropHandlers } from '../utils/fileDrop';
import { planningAnswerDraft, planningInterview, reachableQuestions, updateAnswers, type PlanningQuestion } from '../utils/planningInterview';
import QuickReviewAction from './QuickReviewAction';
import ComposerWindow from './ComposerWindow';
import MessageEditor, { type MessageEditorHandle, type MessageEditorMode } from './MessageEditor';
import MessageEditorFooterTools from './MessageEditorFooterTools';
import ReviewV2Settings from './ReviewV2Settings';
import './reviewV2.css';
import { reviewDraftRecipient } from './conversationPresentation';
import './planningInterview.css';

function responseIcon(direction: ReviewV2Direction) {
  const label = direction.label.trim();
  if (/^(approve|accept)\b/i.test(label)) return <CheckCircleOutlined aria-hidden />;
  if (/^request changes\b/i.test(label)) return <EditOutlined aria-hidden />;
  if (direction.continues_review && /\b(question|clarification)\b/i.test(label)) return <QuestionCircleOutlined aria-hidden />;
}

type Controller = ReturnType<typeof useReviewV2>;
type Interview = { requestId: string; questions: PlanningQuestion[]; focused: boolean };
const PlanningInterview = lazy(() => import('./PlanningInterview'));

class PlanningCardBoundary extends Component<{ fallback: ReactNode; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() { return this.state.failed ? this.props.fallback : this.props.children; }
}

function PlanningQuestionsDialog({ open, sending, onClose, onShown, children }: {
  open: boolean;
  sending: boolean;
  onClose: () => void;
  onShown: (shown: boolean) => void;
  children: ReactNode;
}) {
  const viewport = useComposerViewport('.planning-interview-modal');
  return <Modal className="planning-interview-modal" wrapClassName="planning-interview-modal-wrap"
    open={open} title="Planning questions" footer={null} width="100%" style={viewport}
    transitionName="" keyboard={!sending} closable={!sending} maskClosable={false}
    onCancel={onClose} afterOpenChange={onShown}>
    {children}
  </Modal>;
}

export function ReviewReplyWindow({ target, active, onActivate, onClose, onSendingChange }: {
  target: ReviewReplyTarget; active: boolean; onActivate: () => void; onClose: () => void; onSendingChange:(sending:boolean)=>void;
}) {
  const {tenant,job,reviewId,title,cellName} = target;
  const compact = useCompact();
  const controller = useReviewV2(tenant,job,reviewId);
  const { currentProjectId } = useInputActivity();
  const navigate = useNavigate();
  const location = useLocation();
  const sending = controller.view?.phase === 'sending';
  useEffect(() => { onSendingChange(sending); }, [sending]);
  useEffect(() => {
    if (tenant === currentProjectId) return;
    queueMicrotask(() => { void inputActivityService.getPendingInputs(tenant, true).catch(() => {}); });
  }, [tenant,currentProjectId]);
  const popIn = () => {
    onClose();
    navigate(reviewThreadPath(tenant,job,reviewId), {state:{openReviewDraft:true,inboxReturnTo:target.returnTo}});
  };
  return <ComposerWindow label="Popped-out review reply" title={title} busy={sending} active={active} onActivate={onActivate} onClose={onClose}
    extra={<Tooltip title="Return reply to thread"><Button type="text" icon={<ImportOutlined aria-hidden />} aria-label="Return reply to thread" disabled={sending} onClick={popIn} /></Tooltip>}>
    {collapsed => <div hidden={collapsed} className="review-reply-window-body" onPointerDown={onActivate}>
      <ReviewReply tenant={tenant} job={job} reviewId={reviewId} controller={controller} cellName={cellName} docked
        onBack={compact ? onClose : undefined} onSubmitted={() => {
          message.success('Response submitted');
          onClose();
          const threadPath = reviewThreadPath(tenant,job,reviewId).split('?')[0];
          if (location.pathname === threadPath || location.pathname === `/project/${encodeURIComponent(tenant)}/reviews/${encodeURIComponent(job)}`) {
            navigate(target.returnTo ?? reviewInboxPath(tenant,location.search), {replace:true});
          }
        }} />
    </div>}
  </ComposerWindow>;
}

type ReplyProps = {
  tenant:string; job:string; reviewId:string; controller:Controller; onPopout?:()=>void; docked?:boolean;
  cellName?:string; restoreDraft?:()=>boolean; onBack?:()=>void; onSubmitted?:()=>void;
  questions?: 'thread' | { requestId: string };
};

export default function ReviewReply({ questions, ...props }: ReplyProps) {
  const { view, error, refresh } = props.controller;
  const currentId = view?.current?.form.request_id;
  const {tenant,job,reviewId} = props;
  useEffect(() => {
    const retire = (requestId: unknown) => {
      if (requestId !== currentId) retireReviewRequestDraft(tenant,job,reviewId,requestId);
    };
    if (view?.history?.accepted_response.present) retire(view.history.request_id);
    retire(view?.output?.receipt.request_id);
    for (const turn of view?.conversation ?? []) if (turn.role === 'human') retire(turn.receipt?.request_id);
  }, [tenant,job,reviewId,currentId,view]);
  const matched = view && (questions || view.request.question_dependencies) && planningInterview(view.request);
  const last = useRef<Interview>();
  const lastCurrent = useRef<string>();
  if (currentId) lastCurrent.current = currentId;
  const separateDrafts = view?.request.directions.some(direction => direction.draft !== undefined) || view?.request.settings?.some(setting => setting.document_id);
  const draftRequest = separateDrafts ? lastCurrent.current : undefined;
  const expected = typeof questions === 'object' ? questions.requestId : undefined;
  if (currentId) last.current = matched && (!expected || currentId === expected)
    ? { requestId: currentId, questions: matched, focused: expected !== undefined } : undefined;
  if (expected && (!last.current || (currentId && currentId !== expected))) {
    const status = view?.output?.receipt.request_id === expected ? 'Response sent' :
      error ? 'This questions link is unavailable or is no longer open.' :
      view ? 'These questions are no longer open.' : 'Checking whether these questions are open…';
    return <><p role="status">{status}</p>{error && <Button onClick={() => void refresh()}>Refresh</Button>}</>;
  }
  const interview = last.current;
  return <ReviewReplyForm key={JSON.stringify([getUserEmail(), props.tenant, props.job, props.reviewId, interview?.requestId, draftRequest])} {...props} interview={interview} draftRequest={draftRequest} />;
}

function ReviewReplyForm({ tenant,job,reviewId,controller,onPopout,docked=false,cellName,restoreDraft,onBack,onSubmitted,interview,draftRequest }: ReplyProps & { interview?: Interview; draftRequest?: string }) {
  const {view,error,refresh,sending,accepted,failed} = controller;
  const navigate = useNavigate();
  const location = useLocation();
  const fieldSuffix = useId();
  const feedbackId = docked ? `review-v2-feedback-${fieldSuffix}` : 'review-v2-feedback';
  const filesId = docked ? `review-v2-files-${fieldSuffix}` : 'review-v2-files';
  const only = view?.request.directions.length === 1 ? view.request.directions[0] : undefined;
  const inline = !interview && view && only && reviewV2DirectionPolicy(view.request, only).mode === 'required';
  const [settingsOpen,setSettingsOpen]=useState(false);
  const draftIdentity=draftRequest || interview ? JSON.stringify([tenant,job,reviewId,draftRequest ?? interview?.requestId]) : reviewReplyKey({tenant,job,reviewId});
  useReviewDraft(interview ? undefined : draftIdentity, 'review-kind', 'review_id');
  const [drafts,setDrafts]=useReviewDraft<Record<string,unknown>>(draftIdentity,'settings',{});
  const [draftNotice,setDraftNotice]=useState('');
  const [direction,setDirection]=useReviewDraft<string|undefined>(draftIdentity,'direction',undefined);
  const [unsent,setUnsent]=useReviewDraft<Record<string, ReviewDestinationDraft>>(draftRequest ? draftIdentity : undefined,'destinations',{});
  const [feedback,setFeedback]=useReviewDraft(draftIdentity,'feedback',inline && draftRequest ? only?.draft ?? '' : '');
  const [feedbackMode,setFeedbackMode]=useReviewDraft<MessageEditorMode | undefined>(draftIdentity,'feedback-mode',undefined);
  const [files,setFiles]=useReviewDraft<File[]>(draftIdentity,'files',[]);
  const [step,setStep]=useReviewDraft(draftIdentity,'planning-step',0);
  const launchButton=useRef<HTMLButtonElement>(null);
  const [questionsOpen, setQuestionsOpen] = useState(false);
  const [questionsShown, setQuestionsShown] = useState(false);
  const [composerOpen,setComposerOpen]=useReviewDraft(draftIdentity,'composer',false);
  const [openWindow, setOpenWindow] = useState(false);
  const afterSubmit = useRef(onSubmitted);
  afterSubmit.current = onSubmitted;
  const compact = useCompact();
  const selected=view?.request.directions.find(d=>d.id===direction);
  const policy=view&&selected?reviewV2DirectionPolicy(view.request,selected):undefined;
  const opensInWindow = compact && !!onPopout && !interview && !inline;
  useEffect(() => {
    if (inline && only && view?.phase === 'actionable' && direction !== only.id) {
      setDirection(only.id);
      setComposerOpen(true);
    }
  }, [inline, only, view?.phase, direction]);
  const composing = composerOpen && selected && !opensInWindow;
  useLayoutEffect(() => {
    if (view?.phase === 'actionable' && restoreDraft?.()) {
      setComposerOpen(true);
      setOpenWindow(true);
    }
  }, [restoreDraft, view?.phase]);
  // Draft fields are written by their layout effects before the dock mounts.
  useLayoutEffect(() => {
    if (opensInWindow && openWindow && composerOpen && selected && view?.phase === 'actionable') onPopout?.();
  }, [opensInWindow, openWindow, composerOpen, selected, view?.phase, onPopout]);
  const feedbackInput=useRef<MessageEditorHandle>(null);
  const [editorControls, setEditorControls] = useState<HTMLDivElement | null>(null);
  const sendButton=useRef<HTMLButtonElement>(null);
  const revealSendOnOpen = useRef(false);
  useEffect(() => {
    if (!composing || view?.phase !== 'actionable' || (policy?.mode === 'forbidden' && ['launch', 'merge'].includes(selected.id))) return;
    const send = sendButton.current;
    const composer = send?.closest<HTMLElement>('.review-v2-composer');
    if (!send || !composer) return;
    // Inline replies stay open as focus moves between the reply and the thread.
    const scope = (docked ? null : composer.closest<HTMLElement>('[role="tabpanel"]')) ?? composer;
    const sendOnShortcut = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || event.isComposing || event.key !== 'Enter' || !(event.ctrlKey || event.metaKey)) return;
      if (send.matches(':disabled') || send.closest('[hidden], [inert], details:not([open])')) return;
      const target = event.target;
      if (target instanceof Element && !composer.contains(target) && target.closest('input, textarea, select, [contenteditable], [role="menu"], [role="dialog"]')) return;
      event.preventDefault();
      event.stopPropagation();
      send.click();
    };
    scope.addEventListener('keydown', sendOnShortcut, true);
    return () => scope.removeEventListener('keydown', sendOnShortcut, true);
  }, [composing, docked, policy?.mode, view?.phase]);
  const actionButtons=useRef(new Map<string,HTMLButtonElement|HTMLAnchorElement>());
  const [submitError,setSubmitError]=useReviewDraft(draftIdentity,'error','');
  const submitBusy=useReviewDraftRef(draftIdentity,'sending',false);
  const requestRef=useRef<ReviewV2Request>();
  const submissionAttempt=useReviewDraftRef<{requestId:string;submissionId:string}|undefined>(draftIdentity,'attempt',undefined);
  const pendingContribution=useReviewDraftRef<{requestId:string;submissionId:string;direction:string;feedback:string;files:File[];settings:Record<string,unknown>}|undefined>(draftIdentity,'contribution',undefined);
  const gear=useRef<HTMLButtonElement>(null);
  const fileInput=useRef<HTMLInputElement>(null);
  const current=view?.phase==='actionable'?view.current:undefined;
  const restoreInterviewFocus = location.state?.focusPlanningReply === interview?.requestId && !!interview;
  useLayoutEffect(() => {
    if (!interview || interview.focused || current?.form.request_id !== interview.requestId || !restoreInterviewFocus) return;
    launchButton.current?.focus();
  }, [current?.form.request_id, interview?.requestId, interview?.focused, restoreInterviewFocus]);
  useEffect(() => {
    if (view?.phase === 'actionable' || view?.phase === 'sending') return;
    setQuestionsOpen(false);
    setQuestionsShown(false);
  }, [view?.phase]);
  const latestDraft=useRef({feedback,files});
  latestDraft.current={feedback,files};
  const confirmContribution=(receipt?:Record<string,unknown>, owner = getUserEmail())=>{
    const pending=pendingContribution.current;
    if(!pending||receipt?.request_id!==pending.requestId||receipt.submission_id!==pending.submissionId)return;
    pendingContribution.current=undefined;
    if (draftRequest && !interview) {
      retireReviewRequestDraft(tenant,job,reviewId,pending.requestId,owner);
      return;
    }
    // Clear only the confirmed contribution, preserving edits made after an
    // ambiguous response and settings that did not apply to this direction.
    setFeedback(previous=>previous===pending.feedback?'':previous);
    setFiles(previous=>previous.filter(file=>!pending.files.includes(file)));
    if(fileInput.current&&Array.from(fileInput.current.files??[]).every(file=>pending.files.includes(file)))fileInput.current.value='';
    setDrafts(previous=>Object.fromEntries(Object.entries(previous).filter(([id,value])=>!Object.prototype.hasOwnProperty.call(pending.settings,id)||value!==pending.settings[id])));
    const newer=latestDraft.current.feedback!==pending.feedback||latestDraft.current.files.some(file=>!pending.files.includes(file));
    if(!newer){setDirection(previous=>previous===pending.direction?undefined:previous);setComposerOpen(false);setStep(0);}
    setSubmitError('');
  };
  useEffect(()=>{
    confirmContribution(view?.output?.receipt);
    for(const turn of view?.conversation??[])if(turn.role==='human')confirmContribution(turn.receipt);
  },[view]);
  useEffect(()=>{
    if(opensInWindow || !composerOpen || !direction || view?.phase !== 'actionable') return;
    const revealSend = revealSendOnOpen.current;
    revealSendOnOpen.current = false;
    const scrollToSend = revealSend ? () => requestAnimationFrame(() => sendButton.current?.scrollIntoView({block:'nearest', inline:'nearest'})) : undefined;
    if (policy?.mode !== 'forbidden') feedbackInput.current?.focus({preventScroll:revealSend}, scrollToSend);
    else {
      sendButton.current?.focus({preventScroll:revealSend});
      scrollToSend?.();
    }
  },[composerOpen,direction,opensInWindow,policy?.mode,view?.phase]);
  useEffect(()=>{
    if(!view||requestRef.current===view.request)return;
    if(requestRef.current){
      const notices:string[]=[];
      setDrafts(previous=>{
        const next={...previous};
        for(const [id,value] of Object.entries(previous)){
          const setting=view.request.settings?.find(s=>s.id===id);
          if(!setting || validateReviewScalar(value,setting.schema) || (setting.control==='choice'&&!setting.choices?.some(c=>c.value===value)&&!(value===null&&setting.default===null))){delete next[id];notices.push(`${setting?.label??id} changed or was removed; please inspect its new declaration.`);}
          else if(value===setting.value)delete next[id];
        }
        if(notices.length)setDraftNotice(notices.join(' '));return next;
      });
      if(direction&&!view.request.directions.some(d=>d.id===direction))setDirection(undefined);
    }
    requestRef.current=view.request;
  },[view?.request]);
  if(!view) return <div className="review-v2-response" role="status">{error || 'Loading review reply…'}</div>;
  const {request,phase}=view;
  const branchQuestions = request.question_dependencies ? interview?.questions : undefined;
  const branchSettings = branchQuestions && planningAnswerDraft(branchQuestions, drafts);
  const settingsRequest = {
    ...request,
    settings: (request.settings ?? []).filter(setting => !setting.document_id &&
      (!branchSettings || Object.prototype.hasOwnProperty.call(branchSettings, setting.id))),
  };
  const updateInterviewDraft = (changes: Record<string, unknown>) => {
    setDrafts(previous => interview ? updateAnswers(interview.questions, previous, changes) : {...previous, ...changes});
    setSubmitError('');
  };
  const allowUploads=policy?.allowAttachments??request.directions.some(d=>reviewV2DirectionPolicy(request,d).allowAttachments);
  const validateContribution = (direction: ReviewV2Direction, note: string, fileCount: number) => {
    const validationNote = feedbackMode === 'rich' && reviewV2DirectionPolicy(request,direction).mode === 'required'
      ? note.replace(/&#x(?:20|9);/g, ' ') : note;
    return reviewV2ContributionError(request,direction,validationNote,fileCount);
  };
  const updateFeedback = (text: string, mode: MessageEditorMode) => {
    setFeedback(text);
    setFeedbackMode(mode);
    setSubmitError('');
  };
  const contributionError=selected?validateContribution(selected,feedback,files.length):undefined;
  const draftConflict=(policy?.mode==='forbidden'&&feedback!=='')||(!allowUploads&&files.length>0)?contributionError:undefined;
  const ready=phase==='actionable';
  const addFiles = (attached: File[]) => {
    if (!allowUploads || !ready || submitBusy.current || !attached.length) return;
    setFiles(previous=>[...previous,...attached]);
    setSubmitError('');
  };
  const check=(id:string,note:string,uploads:File[],settings:Record<string,unknown>)=>{
    const selected=request.directions.find(d=>d.id===id);
    const contributionError=selected?validateContribution(selected,note,uploads.length):undefined;
    let settingsError='';try{changedReviewSettings(request,id,settings);}catch(e){settingsError=e instanceof Error?e.message:String(e);}
    if(!selected){setSubmitError('Choose a direction.');return false;}
    if(contributionError){setSubmitError(contributionError);return false;}
    if(settingsError){setSubmitError(settingsError);return false;}
    return true;
  };
  const submit=async(id:string,note=feedbackInput.current?.getMarkdown() ?? feedback,uploads=files,settings=drafts)=>{
    if(!current?.form.request_id || (interview && current.form.request_id !== interview.requestId) || submitBusy.current || feedbackInput.current?.composing())return;
    const applicable = branchQuestions ? planningAnswerDraft(branchQuestions, settings) : settings;
    if(!check(id,note,uploads,applicable))return;
    const sourcePath = window.location.pathname;
    const owner = getUserEmail();
    const changed=changedReviewSettings(request,id,applicable);
    submitBusy.current=true;setSubmitError('');sending();
    let contribution:typeof pendingContribution.current;
    try{
      if(submissionAttempt.current?.requestId!==current.form.request_id)submissionAttempt.current={requestId:current.form.request_id,submissionId:createSubmissionId()};
      contribution={...submissionAttempt.current,direction:id,feedback:note,files:uploads,settings:interview ? {...drafts} : changed};
      pendingContribution.current=contribution;
      const output=await inputActivityService.submitReviewV2(tenant,job,current.form.request_id,{direction:id,feedback:note,attachments:[],settings:changed},uploads,submissionAttempt.current.submissionId);
      // The server receipt is the acceptance evidence. An invalid response stays ambiguous.
      if(output.receipt?.request_id!==contribution.requestId||output.receipt.submission_id!==contribution.submissionId)throw new Error('Submission receipt is unavailable. Refresh to reconcile acceptance.');
      // Persist the acknowledged draft changes before navigation unmounts the editor.
      flushSync(() => confirmContribution(output.receipt, owner));
      accepted(request,output);
      if (docked || sourcePath === window.location.pathname) afterSubmit.current?.();
    }catch(e){failed();if(!contribution||pendingContribution.current===contribution)setSubmitError(`${e instanceof Error?e.message:String(e)} Check the refreshed request before retrying.`);await refresh();}
    finally{submitBusy.current=false;}
  };
  const status=phase==='waiting'?'Response accepted':phase==='sending'?'Sending response…':phase==='sent'?'Response sent':phase==='terminal'?view.message:phase==='other'?view.message:phase==='unavailable'?'Review state unavailable':undefined;
  const choose=(id:string)=>{
    if(!ready||!current||submitBusy.current)return;
    revealSendOnOpen.current = !docked && !opensInWindow && !composing;
    if (draftRequest && id !== direction) {
      const documentIds = new Set(request.settings?.filter(setting => setting.document_id).map(setting => setting.id));
      if (direction) {
        const documents = Object.fromEntries(Object.entries(drafts).filter(([key]) => documentIds.has(key)));
        setUnsent(previous => ({...previous, [direction]: {text: feedback, mode: feedbackMode, documents, files}}));
      }
      setFeedback(unsent[id]?.text ?? request.directions.find(d => d.id === id)?.draft ?? '');
      setFeedbackMode(unsent[id]?.mode);
      setDrafts(previous => ({
        ...Object.fromEntries(Object.entries(previous).filter(([key]) => !documentIds.has(key))),
        ...unsent[id]?.documents,
      }));
      setFiles(unsent[id]?.files ?? []);
    }
    setDirection(id);setSubmitError('');setComposerOpen(true);setOpenWindow(true);
  };
  const icon = selected && responseIcon(selected);
  const recipient = reviewDraftRecipient(selected);
  const sharedDocuments = request.settings?.filter(setting => setting.document_id && selected && setting.applies_to.includes(selected.id)) ?? [];
  const confirmation = selected && policy?.mode === 'forbidden' && ['launch', 'merge'].includes(selected.id);
  const sendLabel = confirmation ? selected.label : 'Send';
  const settingsButton = !!settingsRequest.settings.length && <Tooltip title="Review settings"><Button ref={gear} type="text" icon={<SettingOutlined aria-hidden />} aria-label="Review settings" disabled={!ready} onClick={()=>setSettingsOpen(true)}/></Tooltip>;
  const notices=<>
    {status ? <div role="status">{status}</div> : ready && view.conversation[view.conversation.length - 1]?.role==='agent' && <span className="sr-only" role="status">New review answer available.</span>}
    {view.message&&phase==='unavailable'&&<p>{view.message}</p>}
    {error&&<Alert type="warning" message={error}/>}
    {(submitError||(composing&&draftConflict))&&<Alert type="error" message={submitError||draftConflict}/>}
    {draftNotice&&<Alert type="warning" message={draftNotice} closable onClose={()=>setDraftNotice('')}/>}
    {phase==='other'&&<Button onClick={()=>navigate(reviewInboxPath(tenant,location.search))}>Open pending reviews</Button>}
  </>;
  const draftAnswers = Object.entries(branchSettings ?? drafts).filter(([id,value]) => {
    const setting = request.settings?.find(item => item.id === id);
    return !setting?.document_id && setting?.value !== value;
  });
  const draftAnswerList = draftAnswers.map(([id,value])=>{
    const setting=request.settings?.find(s=>s.id===id);
    return <div key={id}>{setting?.label??id}: <code>{JSON.stringify(value)}</code> · {direction&&setting?.applies_to.includes(direction)?'Will be sent with this action':`Retained locally; applies to ${setting?.applies_to.map(id=>request.directions.find(d=>d.id===id)?.label??id).join(', ')}`}</div>;
  });
  const standardForm=<>
    <fieldset disabled={!ready} hidden={!ready && phase !== 'unavailable'} style={{border:0,padding:0,margin:0,minWidth:0}}>
      <div hidden={inline || !!composing} className="review-v2-directions" role="group" aria-label="Review actions">
        {request.directions.map(d=><QuickReviewAction key={d.id} label={d.label} disabled={!ready}
          send={!interview && !draftRequest && reviewV2DirectionPolicy(request,d).mode === 'optional' ? () => void submit(d.id,'',[]) : undefined}>
          <Button ref={element=>{if(element)actionButtons.current.set(d.id,element);else actionButtons.current.delete(d.id);}} icon={responseIcon(d)} onClick={()=>choose(d.id)}>{d.label}</Button>
        </QuickReviewAction>)}
        {!composing && settingsButton}
      </div>
      {!!draftAnswers.length && (interview
        ? <details><summary>Draft answers</summary>{draftAnswerList}</details>
        : draftAnswerList)}
      {!composing&&(feedback!==''||files.length>0)&&<p>Unsent feedback draft retained. Choose a feedback action to edit it.</p>}
      {composing && <section aria-label="Response composer" className="review-v2-composer" {...fileDropHandlers(addFiles, allowUploads && ready)}>
        <header className={`review-v2-composer-header${docked ? ' inbox-compose-fields' : ''}`}>
          {!inline && <Dropdown trigger={['click']} disabled={!ready} menu={{
            selectable:true, selectedKeys:[selected.id],
            items:request.directions.map(d=>({key:d.id,label:d.label,icon:responseIcon(d)})),
            onClick: ({key})=>choose(key),
          }}>
            <Button type="text" icon={icon} aria-haspopup="menu" aria-label={`Change response type: ${selected.label}`} title={selected.label}>
              {selected.label}<DownOutlined aria-hidden />
            </Button>
          </Dropdown>}
          {recipient ? <span className="review-reply-recipient">To: <strong>{recipient}</strong></span>
            : selected.draft !== undefined ? <span className="review-reply-recipient">{selected.label}</span>
            : !inline && !confirmation && (docked ? <span className="review-reply-recipient">Cell <strong>{cellName || view.job?.cell_name || 'Unknown'}</strong></span>
            : <span>{getUserEmail() || 'Unknown'}</span>)}
          {onPopout && !interview && <Tooltip title="Pop out reply"><Button type="text" icon={<ExportOutlined aria-hidden />} aria-label="Pop out reply" onClick={onPopout} /></Tooltip>}
        </header>
        <div className={docked ? 'inbox-compose-body' : undefined}>
        {(policy?.mode !== 'forbidden' || feedback !== '') && <div className="review-v2-feedback">
          <label id={`${feedbackId}-label`} htmlFor={feedbackId} onClick={() => { if (ready) feedbackInput.current?.focus(); }}>
            {request.feedback.label}{policy?.mode==='forbidden'?' (not allowed)':policy?.mode==='required'?' (required)':' (optional)'}</label>
          <MessageEditor controlsTarget={editorControls} ref={feedbackInput} id={feedbackId} aria-labelledby={`${feedbackId}-label`} value={feedback}
            disabled={!ready} readOnly={policy?.mode==='forbidden'} locked={() => submitBusy.current} onChange={updateFeedback} />
        </div>}
        {!!sharedDocuments.length && <fieldset className="review-share-files"><legend>Files to share</legend>
          {sharedDocuments.map(setting => <label key={setting.id}><input type="checkbox" checked={drafts[setting.id] === true}
            onChange={event => {
              const checked = event.target.checked;
              setDrafts(previous => {
                const next = {...previous};
                if (checked) next[setting.id] = true;
                else delete next[setting.id];
                return next;
              });
              setSubmitError('');
            }} /> {setting.label}</label>)}
        </fieldset>}
        {files.length > 0 && <div className="review-v2-upload">{files.map((file,i)=><div key={i}><span>{file.name} ({file.size} bytes)</span> <Button size="small" type="text" aria-label={`Remove ${file.name} (${i+1})`} onClick={()=>{setFiles(previous=>previous.filter((_,index)=>index!==i));if(fileInput.current)fileInput.current.value='';setSubmitError('');}}>Remove</Button></div>)}</div>}
        </div>
        <div className={`review-v2-composer-actions ${docked ? 'inbox-compose-actions review-reply-footer' : 'review-v2-directions'}`}>
          <Tooltip title={confirmation ? sendLabel : `${sendLabel} (Ctrl or ⌘ + Enter)`}><Button ref={sendButton} type="primary" shape={docked ? 'round' : undefined}
            aria-label={inline || confirmation ? sendLabel : `Send · ${selected.label}`} aria-keyshortcuts={confirmation ? undefined : "Control+Enter Meta+Enter"} onClick={()=>void submit(selected.id)}>{sendLabel}</Button></Tooltip>
          {allowUploads && <input ref={fileInput} aria-label="Attach notes" id={filesId} type="file" multiple hidden onChange={event=>{
            addFiles(Array.from(event.currentTarget.files??[]));
            event.currentTarget.value='';
          }} />}
          {(!inline || onBack) && <Button type="text" onClick={()=>{
            if (onBack) { onBack(); return; }
            setComposerOpen(false);
            requestAnimationFrame(()=>actionButtons.current.get(selected.id)?.focus({preventScroll:true}));
          }}>Back</Button>}
          <MessageEditorFooterTools
            attach={allowUploads && <Tooltip title="Attach notes"><Button type="text" icon={<PaperClipOutlined aria-hidden />} aria-label="Attach files to response" onClick={()=>fileInput.current?.click()} /></Tooltip>}
            controlsRef={policy?.mode !== 'forbidden' || feedback !== '' ? setEditorControls : undefined}
            settings={settingsButton}
          />
          {feedback!==''&&<Button className="review-v2-discard-draft" size="small" type="text" onClick={()=>{setFeedback('');setSubmitError('');}}>Discard draft</Button>}
        </div>
      </section>}
    </fieldset>
    <ReviewV2Settings request={settingsRequest} drafts={drafts} setDraft={(id,value)=>{
      if (branchQuestions) updateInterviewDraft({[id]: value});
      else setDrafts(previous => ({...previous, [id]: value}));
    }} open={settingsOpen} direction={direction} onClose={()=>{setSettingsOpen(false);gear.current?.focus();}}/>
  </>;
  let editor = interview ? null : standardForm;
  const availableInterview = !!interview && ready && current?.form.request_id === interview.requestId;
  const dialogOpen = questionsOpen && (availableInterview || phase === 'sending');
  if (interview && (availableInterview || phase === 'sending')) {
    const visible = reachableQuestions(interview.questions, drafts);
    const currentStep = Math.min(step, visible.length);
    const branching = !!request.question_dependencies;
    const board = <PlanningCardBoundary fallback={<div className="planning-interview-fallback"><Alert type="warning" message="Question card unavailable. Use the standard response form below." />{standardForm}</div>}>
          <Suspense fallback={<p role="status">Loading questions…</p>}>
            <PlanningInterview draftIdentity={draftIdentity} questions={visible} step={currentStep} setStep={setStep} drafts={drafts}
              updateDraft={updateInterviewDraft}
              feedbackLabel={request.feedback.label} feedback={feedback} setFeedback={updateFeedback}
              focusOnMount={interview.focused || (dialogOpen && questionsShown)}
              focusBoardOnOpen={!interview.focused} disabled={!ready || (!interview.focused && !dialogOpen)} branching={branching}
              submit={note => { void submit(request.directions[0].id,note,[],planningAnswerDraft(interview.questions,drafts)); }} />
          </Suspense>
        </PlanningCardBoundary>;
    editor = interview.focused ? board : <>
      <Button className="planning-interview-launch" ref={launchButton} aria-haspopup="dialog" disabled={!ready}
        onClick={() => setQuestionsOpen(true)}>Open questions</Button>
      <PlanningQuestionsDialog open={dialogOpen} sending={phase === 'sending'}
        onClose={() => setQuestionsOpen(false)} onShown={setQuestionsShown}>
        {dialogOpen && notices}
        {board}
      </PlanningQuestionsDialog>
    </>;
  }
  return <section className="review-v2-response" aria-label="Your response">
    <div className="review-v2-response-inner">{!dialogOpen && notices}{editor}</div>
  </section>;
}
