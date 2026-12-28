import { jobThreadPath } from '../utils/jobThreadPath';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Button, Typography } from 'antd';
import { ArrowLeftOutlined } from '@ant-design/icons';
import { useNavigate, useLocation } from 'react-router-dom';
import { storedDocumentURL, stringifyJobJSON, type RecipeJob, type UserInputDetails } from '@colony2/shared';
import { planningInterview } from '../utils/planningInterview';
import { reviewV2AnswerPending } from '../utils/reviewV2State';
import { useReviewV2 } from '../hooks/useReviewV2';
import ReviewDocuments from './ReviewDocuments';
import ReviewChanges from './ReviewChanges';
import ReviewMessageBody, { withAnswerAttachments } from './ReviewMessageBody';
import './reviewV2.css';
import ReviewV2Context from './ReviewV2Context';
import ReviewReply from './ReviewReply';
import { reviewReplyKey, useReviewReplyDock } from '../hooks/useReviewReplyDock';
import { resolveReviewDocumentLocation, reviewDocumentSearch, reviewReturnPath, startingReviewDocument } from '../utils/reviewDocumentLocation';

export default function ReviewV2({tenant,job,reviewId,initial,embedded=false,metadata}: {tenant:string;job:string;reviewId:string;initial?:UserInputDetails;embedded?:boolean;metadata?:RecipeJob}) {
  const [contextJob, setContextJob] = useState<RecipeJob>();
  const controller=useReviewV2(tenant,job,reviewId,initial,metadata ?? contextJob);
  const {view,error,busy,refresh}=controller;
  const dock=useReviewReplyDock();
  const navigate=useNavigate(); const location=useLocation();
  const reviewsPath=reviewReturnPath(tenant,location.search,location.state);
  const target={tenant,job,reviewId,returnTo:reviewsPath,title:view?.request.title || "Review reply",cellName:metadata?.cell_name ?? view?.job?.cell_name};
  const replyKey=reviewReplyKey(target);
  const restoredDraft = useRef<unknown>();
  const restoreDraft = useCallback(() => {
    if (!location.state?.openReviewDraft || restoredDraft.current === location.state) return false;
    restoredDraft.current = location.state;
    return true;
  }, [location.state]);
  const [unavailableDocument,setUnavailableDocument]=useState(false);
  const requestDocuments=useMemo(() => view && withAnswerAttachments(view.request, view.request.documents), [view?.request]);
  const primary = view && startingReviewDocument(view.request.documents, view.request.document_metadata, view.request.overview_document_id);
  const selection=view&&requestDocuments?resolveReviewDocumentLocation(location.search,reviewId,requestDocuments,view.request.document_metadata,primary,'review_id'):undefined;
  const branching = !!(view?.request.question_dependencies && planningInterview(view.request));
  const explicitDocument = new URLSearchParams(location.search).get('document_id');
  const summaryPreview = branching && explicitDocument !== null && location.state?.reviewSummaryPreview === replyKey;
  const evidenceRef = useRef<HTMLDetailsElement>(null);
  const [evidenceOpen, setEvidenceOpen] = useState(false);
  useEffect(() => {
    if (evidenceRef.current && explicitDocument !== null && !summaryPreview) evidenceRef.current.open = true;
  }, [explicitDocument, summaryPreview, branching, reviewId, selection?.kind, location.key]);
  const attachmentOnly = branching || primary === undefined;
  useEffect(()=>{
    const openedDraft = location.state?.openReviewDraft && restoredDraft.current === location.state;
    let search = location.search;
    if (selection?.kind === 'selected') {
      if (selection.unavailable) setUnavailableDocument(true);
      search = attachmentOnly && explicitDocument === null
        ? reviewDocumentSearch(location.search, reviewId, undefined, 'review_id') : selection.search;
    }
    const state = openedDraft ? {...location.state, openReviewDraft: undefined} : location.state;
    if (search !== location.search || openedDraft) navigate({pathname:location.pathname,search,hash:location.hash},{replace:true,state});
  },[selection?.kind,selection?.kind==='selected'?selection.search:undefined,attachmentOnly,explicitDocument,reviewId,location,navigate,view?.phase]);
  const validSelection=selection?.kind==='selected';
  if(!view)return <div className={`review-page review-v2${embedded?' embedded-review':''}`}>{!embedded&&<Button onClick={()=>navigate(reviewsPath)}>Back to Reviews</Button>}{error?<Alert type="error" message="Review unavailable" description={error} action={<Button loading={busy} onClick={()=>void refresh()}>Refresh</Button>}/>:<p role="status">Loading review…</p>}</div>;
  const {request}=view;
  const documents=requestDocuments!;
  const hasDocuments=Object.keys(documents).length>0;
  const documentLocation = (id?: string) => ({
    pathname: location.pathname, search: reviewDocumentSearch(location.search, reviewId, id, 'review_id'), hash: location.hash,
  });
  const source = {
    identity: reviewId,
    contentIdentity: (id: string) => stringifyJobJSON(documents[id]?.stored) ?? id,
    url: (id: string) => documents[id]?.stored ? storedDocumentURL(tenant, documents[id].stored.key) : '',
  };
  const evidence = selection?.kind === 'selected' && <ReviewDocuments attachmentLayout={summaryPreview ? 'preview' : attachmentOnly ? 'attachments' : 'primary'}
        hideAttachmentHeading={branching}
        changes={summaryPreview ? undefined : <ReviewChanges projectId={tenant} jobId={job} selection={view.diffSelection}/>} projectId={tenant} jobId={job} requestId={reviewId}
        source={source} documents={documents} documentMetadata={request.document_metadata} overviewDocumentId={primary}
        selection={{ documentId: attachmentOnly && explicitDocument === null ? undefined : selection.documentId,
          onSelect: (id, options) => navigate(documentLocation(id), { replace: summaryPreview || options?.replace, state: location.state }),
          onClosePreview: summaryPreview ? () => navigate(-1) : attachmentOnly
            ? () => navigate(documentLocation(), { replace: true, state: location.state }) : undefined }} />;
  return <div className={`review-page review-v2${embedded?' embedded-review':''}`}>
    {!embedded && <header className="review-v2-heading">
      <div className="review-v2-heading-links">
        <Button type="text" size="small" icon={<ArrowLeftOutlined aria-hidden />} onClick={()=>navigate(reviewsPath)}>Back to Reviews</Button>
        <a href={jobThreadPath(tenant, job)}>Job activity</a>
      </div>
      <Typography.Title level={4} className="review-v2-title">{request.title}</Typography.Title>
    </header>}
    {!embedded&&<ReviewV2Context tenant={tenant} job={job} metadata={view.job} onMetadata={setContextJob}/>}
    {unavailableDocument&&<Alert type="warning" message="The linked document is unavailable. Showing the starting document."/>}
    {!validSelection?<Alert type="warning" message={selection?.kind==='invalid'?'This review link is malformed':'This linked review is unavailable'} action={<Button onClick={()=>navigate({pathname:location.pathname,search:reviewDocumentSearch(location.search,reviewId,undefined,'review_id'),hash:location.hash})}>Open selected review</Button>}/>:<>
    <div className="review-v2-layout">
      <ReviewMessageBody request={request} hasDocument={primary !== undefined && !branching}
        documentLinks={{ state: branching && !evidenceOpen && explicitDocument === null
          ? { ...location.state, reviewSummaryPreview: replyKey } : location.state,
          to: id => Object.prototype.hasOwnProperty.call(request.documents, id) ? documentLocation(id) : undefined }} />
      {hasDocuments && (branching
        ? <><details className="review-evidence" ref={evidenceRef} onToggle={event => setEvidenceOpen(event.currentTarget.open)}>
            <summary>Attachments</summary>
            {!summaryPreview && (evidenceOpen || explicitDocument !== null) && evidence}
          </details>{summaryPreview && evidence}</>
        : evidence)}
    </div>
    {!error && reviewV2AnswerPending(view) && <p role="status" className="review-v2-pending">Response pending</p>}
    {dock?.has(replyKey) ? <Button type="text" onClick={()=>dock.activate(replyKey)}>Show popped-out reply</Button>
      : <ReviewReply tenant={tenant} job={job} reviewId={reviewId} controller={controller} questions={embedded ? 'thread' : undefined}
        restoreDraft={restoreDraft} onSubmitted={()=>navigate(reviewsPath,{replace:true})} onPopout={dock ? ()=>dock.open(target) : undefined} />}</>}
  </div>;
}
