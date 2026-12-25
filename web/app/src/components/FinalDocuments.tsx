import { useRef, useState } from 'react';
import { Alert, Button, Card, Modal } from 'antd';
import { finalDocumentURL, stringifyJobJSON, type FinalDocuments as Manifest, type ResultDocument } from '@colony2/shared';
import ReviewDocuments, { type ReaderDocument } from './ReviewDocuments';

type Props = {tenant:string;job:string;terminal:boolean;manifest?:Manifest;error?:string;stale?:boolean;onRetry:()=>void;inline?:boolean;selection?:ResultDocument[]};
export default function FinalDocuments(props: Props) { return <FinalDocumentsReader key={JSON.stringify([props.tenant,props.job,props.manifest?.manifest_id,props.manifest?.attempt_ordinal])} {...props}/>; }
function FinalDocumentsReader({tenant,job,terminal,manifest,error,stale,onRetry,inline,selection}: Props) {
 const [selected,setSelected] = useState<string>();
 const activating = useRef<HTMLElement>();
 const byAlias = new Map(manifest?.documents?.map(doc => [doc.alias, doc]));
 const rows = selection?.map(doc => ({alias:doc.document_id, doc:byAlias.get(doc.document_id), title:doc.title || doc.document_id, description:doc.description, diagnostic:doc.diagnostic}))
  ?? (manifest?.documents ?? []).map(doc => ({alias:doc.alias, doc, title:doc.alias, description:undefined, diagnostic:undefined}));
 if(!terminal || (inline && !rows.length))return null;
 const documents:Record<string,ReaderDocument> = Object.create(null);
 for(const {alias,doc} of rows) if(doc?.resolution==='stored' && doc.producer) documents[alias]={name:alias,sizeBytes:doc.producer.sizeBytes};
 const documentURL = (alias: string) => documents[alias] && manifest?.manifest_id
  ? finalDocumentURL(tenant,job,manifest.manifest_id,alias) : '';
 const labels: Record<string,string> = {pending:'Returned documents pending',empty:'No returned documents',absent:'Returned document declaration not recorded',null:'Returned document declaration is null',malformed:'Returned document declaration is malformed',unsupported:'Returned document declaration is unsupported'};
 const identity=stringifyJobJSON([tenant,job,manifest]) ?? '';
 if(inline && manifest && !error) {
  const attachments = Object.fromEntries(rows.map(({alias,doc,description,diagnostic}) => {
   const linkHref = documentURL(alias) || undefined;
   const unavailableReason = linkHref ? undefined : doc && doc.resolution !== 'stored' ? doc.resolution : 'Unavailable';
   return [alias, {
    ...documents[alias], name:alias, hideIdentifier:true, linkHref, unavailableReason,
    listDetails: <>
     {description && <p>{description}</p>}
     {diagnostic && <p>{diagnostic}</p>}
     {doc?.diagnostic && <p>{doc.diagnostic}</p>}
     {unavailableReason && <small>{unavailableReason}</small>}
    </>,
   }];
  }));
  return <ReviewDocuments attachmentLayout="attachments" attachmentsLabel="Attachments" previewTitle="Attachment viewer"
   projectId={tenant} jobId={job} requestId={identity} documents={attachments}
   documentMetadata={Object.fromEntries(rows.map(({alias,title,description},order)=>[alias,{title,description,order}]))}
   source={{identity,url:documentURL}} />;
 }
 return <Card className="conversation-final-documents" aria-label="Returned documents">
  <strong>Returned documents</strong>
  {stale && <p role="status">Returned documents stale — conversation could not be refreshed.</p>}
  {error ? <Alert type="warning" message="Returned documents unavailable" description={error} action={<Button onClick={onRetry}>Retry</Button>}/> : !manifest ? <p role="status">Loading returned documents…</p> : <>
   {manifest.state!=='present' && <p>{labels[manifest.state] || 'Returned document status unavailable'}</p>}
   {manifest.diagnostic && <p>{manifest.diagnostic}</p>}
   <ul>{rows.map(({alias,doc,title,description,diagnostic})=><li key={alias}>
    {documentURL(alias) ? <a href={documentURL(alias)} onClick={event=>{if(event.button || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey)return;event.preventDefault();activating.current=event.currentTarget;setSelected(alias);}}>{title}</a> : <span>{title} — {doc?.resolution || 'unavailable'}</span>}
    {description && <p>{description}</p>}
    {diagnostic && <p>{diagnostic}</p>}
    {doc?.diagnostic && <p>{doc.diagnostic}</p>}
    {doc && <details><summary>Document details</summary><pre>{stringifyJobJSON(doc.producer ?? doc.ref,2)}</pre></details>}
   </li>)}</ul>
  </>}
  <Modal open={selected!==undefined} title="Returned document viewer" footer={null} width="90vw" destroyOnHidden onCancel={()=>setSelected(undefined)} afterClose={()=>activating.current?.focus({preventScroll:true})}>
   {selected!==undefined && manifest?.manifest_id && <ReviewDocuments projectId={tenant} jobId={job} requestId={identity} documents={documents} overviewDocumentId={selected} documentMetadata={Object.fromEntries(rows.map(({alias,title,description})=>[alias,{title,description}]))} source={{identity,url:documentURL}}/>}
  </Modal>
 </Card>;
}
