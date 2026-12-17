import { useEffect, useId, useRef, useState, type ClipboardEvent } from 'react';
import { Alert, Modal, message } from 'antd';
import { APIError, cancelJob, archiveJob, getJob, DEFAULT_CANCELLATION_REASON, cancellationSizeError } from '@colony2/shared/api';

import { isFinishedJob, type JobStatusInput } from '../utils/jobStatus';
import { useComposerViewport } from '../hooks/useComposerViewport';
import { useCompact } from '../hooks/useCompact';
import { threadTitle } from '../utils/jobInbox';
import ComposerWindow from './ComposerWindow';
import ComposerSend, { handleComposerShortcut } from './ComposerSend';

export type JobAction = 'cancel' | 'archive';
export type JobActionJob = JobStatusInput & { title?: string; prompt?: string; cell_name?: string; cell?: string };
export type JobActionTarget = { id: string; title: string; status: string };

interface Props {
  projectId: string;
  scopeText?: string;
  onSettled?: (succeeded: string[], failures: { id: string; error: string }[]) => Promise<boolean>;
  focusFallback?: () => void;
  jobIds: string[];
  action: JobAction;
  onClose: () => void;
  onComplete: (succeeded: string[]) => void | Promise<void>;
  onFailure?: (failures: { id: string; error: string }[]) => void;
  immediate?: boolean;
  disabled?: boolean;
  job?: JobActionJob;
  targets?: JobActionTarget[];
  excluded?: number;
  onBusyChange?: (busy: boolean) => void;
}

// Mount a fresh dialog for each action so its confirmed IDs cannot change with
// filtering, selection, or a background list refresh.
export default function JobActionDialog({ projectId: project, jobIds, action: requestedAction, onClose, onComplete, onFailure, onBusyChange, scopeText, onSettled, focusFallback, disabled = false, immediate = false, job, targets, excluded = 0 }: Props) {
  const viewportStyle = useComposerViewport('.job-action-dialog');
  const compact = useCompact();
  const trigger = useRef(document.activeElement as HTMLElement | null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      queueMicrotask(() => {
        if (mounted.current) return;
        if (trigger.current?.isConnected) trigger.current.focus({ preventScroll: true });
        if (!trigger.current || document.activeElement !== trigger.current) focusFallback?.();
      });
    };
  }, []);
  const started = useRef(false);
  const submitting = useRef(false);
  const [pending, setPending] = useState([...jobIds]);
  const [busy, setBusy] = useState(false);
  const [retryBlocked, setRetryBlocked] = useState(false);
  const [failures, setFailures] = useState<{ id: string; error: string }[]>([]);
  const [snapshot] = useState(() => ({ ids: [...jobIds], targets: new Map(targets?.map(target => [target.id, target])), excluded, immediate, projectId: project, action: requestedAction }));
  const { projectId, action } = snapshot;
  const single = snapshot.ids.length === 1;
  const [identity, setIdentity] = useState<JobActionJob | undefined>(job);
  const [reason, setReason] = useState('');
  const [accepted, setAccepted] = useState(!!job?.status && (isFinishedJob(job) ? job.completion_status === 'cancelled' : !!job.cancel_requested));
  const [needsReason, setNeedsReason] = useState(action === 'cancel' || !job?.status || !isFinishedJob(job));
  const [resolving, setResolving] = useState(single && action === 'archive' && !job?.status);
  const [statusError, setStatusError] = useState<string>();
  const resolveStatus = async () => {
    setResolving(true);
    setStatusError(undefined);
    try {
      const detail = await getJob(projectId, snapshot.ids[0]);
      if (!mounted.current) return;
      if (!detail.status) throw new Error('Job status is unavailable. Retry before archiving.');
      setIdentity(detail);
      setNeedsReason(!isFinishedJob(detail));
      setAccepted(isFinishedJob(detail) ? detail.completion_status === 'cancelled' : !!detail.cancel_requested);
    } catch (error) { if (mounted.current) setStatusError(error instanceof Error ? error.message : String(error)); }
    finally { if (mounted.current) setResolving(false); }
  };
  useEffect(() => { if (single && action === 'archive' && !job?.status) void resolveStatus(); }, []);
  const showReason = single && needsReason && !resolving && !statusError;
  const normalizedReason = reason.trim() || DEFAULT_CANCELLATION_REASON;
  const editable = showReason && !(action === 'archive' && accepted);
  const sizeError = showReason ? cancellationSizeError(normalizedReason) : undefined;
  const verb = action === 'cancel' ? 'Cancel' : 'Archive';
  const count = `${pending.length} ${pending.length === 1 ? 'job' : 'jobs'}`;
  const label = `${verb} ${single ? 'job' : count}`;
  const title = identity ? threadTitle(identity) : snapshot.ids[0];
  const subject = single ? `${action === 'archive' && !needsReason ? 'archive' : 'cancel'}: ${title}` : `${action}: ${count}`;
  const fieldId = useId();
  const editor = useRef<HTMLTextAreaElement>(null);
  const notice = useRef<HTMLParagraphElement>(null);
  const visible = !snapshot.immediate || failures.length > 0;
  const caret = useRef<number>();
  useEffect(() => {
    if (visible) ((editable ? editor.current : null) ?? notice.current)?.focus({ preventScroll: true });
  }, [visible, resolving]);
  useEffect(() => {
    if (caret.current !== undefined) {
      editor.current?.setSelectionRange(caret.current, caret.current);
      caret.current = undefined;
    }
  }, [reason]);

  const pasteTextOnly = (event: ClipboardEvent<HTMLFormElement>) => {
    const data = event.clipboardData;
    const text = data.getData('text/plain');
    const hasFile = data.files.length || Array.from(data.items).some(item => item.kind === 'file' || item.type.startsWith('image/')) || data.types.includes('Files');
    if (!hasFile && text) return;
    event.preventDefault();
    const field = editor.current;
    if (!text || !field || event.target !== field || !editable || submitting.current) return;
    const { selectionStart, selectionEnd, value } = field;
    const inserted = text.replace(/\r\n?/g, '\n');
    const next = value.slice(0, selectionStart) + inserted + value.slice(selectionEnd);
    if (next === value) field.setSelectionRange(selectionStart + inserted.length, selectionStart + inserted.length);
    else {
      caret.current = selectionStart + inserted.length;
      setReason(next);
    }
  };

  const submit = async () => {
    if (disabled || retryBlocked || submitting.current || !pending.length || resolving || statusError || !!sizeError) return;
    submitting.current = true;
    setBusy(true);
    onBusyChange?.(true);
    const succeeded: string[] = [];
    const failed: { id: string; error: string }[] = [];
    let uncertain = false;
    try {
      // Bound concurrency and settle every request: one failed job must not
      // disguise successful operations or prevent the rest from being tried.
      for (let offset = 0; offset < pending.length; offset += 5) {
        const ids = pending.slice(offset, offset + 5);
        const results = await Promise.allSettled(ids.map(id =>
          (action === 'cancel' ? cancelJob : archiveJob)(projectId, id, showReason ? normalizedReason : undefined)));
        if (!mounted.current) return;
        results.forEach((result, index) => {
          if (result.status === 'fulfilled') succeeded.push(ids[index]);
          else {
            if (result.reason instanceof APIError && result.reason.code === 'archive_failed_after_cancel') setAccepted(true);
            const detail = result.reason instanceof Error ? result.reason.message : String(result.reason);
            const unconfirmed = action === 'cancel' && !(result.reason instanceof APIError);
            uncertain ||= unconfirmed;
            failed.push({ id: ids[index], error: unconfirmed ? `We couldn’t confirm the cancellation. ${detail}` : detail });
          }
        });
      }
      setFailures(failed);
      if (failed.length) onFailure?.(failed);
      setPending(failed.map(result => result.id));
      const resolved = await onSettled?.(succeeded, failed);
      if (mounted.current && uncertain && resolved) setRetryBlocked(true);
      if (succeeded.length) {
        message.success(action === 'cancel'
          ? `Cancellation requested for ${succeeded.length} job${succeeded.length === 1 ? '' : 's'}`
          : `Archived ${succeeded.length} job${succeeded.length === 1 ? '' : 's'}`);
        await onComplete(succeeded);
      }
      if (mounted.current && (!failed.length || (resolved && !uncertain))) onClose();
    } finally {
      submitting.current = false;
      if (mounted.current) { setBusy(false); onBusyChange?.(false); }
    }
  };

  useEffect(() => {
    if (snapshot.immediate && !started.current) {
      started.current = true;
      void submit();
    }
  }, []); // The mounted operation is an immutable click-time snapshot.

  if (!visible) return <span role="status" aria-live="polite">Archiving jobs…</span>;

  const effect = action === 'cancel'
    ? (single ? 'Request to stop this job. It stays in the inbox.' : 'Request to stop these jobs. They stay in the inbox.')
    : (!single ? 'Remove the listed jobs from the inbox and cancel unfinished work.'
      : needsReason && !accepted ? 'Remove this job from the inbox and cancel unfinished work.' : 'Remove this job from the inbox. Its recorded outcome stays unchanged.');
  return <Modal open zIndex={1100} width={470} className="job-action-dialog" wrapClassName="job-action-dialog-wrap" style={viewportStyle}
    transitionName={compact ? '' : undefined} title={label} footer={null} closable={false} focusTriggerAfterClose={false}
    onCancel={() => { if (!submitting.current) onClose(); }} maskClosable={!busy} keyboard={!busy}>
    <ComposerWindow label={label} title={label} active busy={busy} resizable={false} onClose={() => { if (!submitting.current) onClose(); }}
      onKeyDownCapture={event => handleComposerShortcut(event, () => { void submit(); })}>
      {() => <form aria-describedby={`${fieldId}-effect`} onSubmit={event => { event.preventDefault(); void submit(); }}
        onPasteCapture={pasteTextOnly} onDragOver={event => event.preventDefault()} onDrop={event => event.preventDefault()}>
        <dl className="inbox-compose-fields job-action-fields">
          <div><dt>To</dt><dd>{single ? identity?.cell_name || identity?.cell || 'Unknown cell' : `${pending.length} selected ${pending.length === 1 ? 'job' : 'jobs'}`}</dd></div>
          <div><dt>Subject</dt><dd><span>{subject}</span>{single && !scopeText && <small>{snapshot.ids[0]}</small>}</dd></div>
        </dl>
        <div className="inbox-compose-body job-action-body">
          <p id={`${fieldId}-effect`} ref={notice} tabIndex={-1}>{effect}</p>
          {action === 'archive' && <p className="job-action-help">History and artifacts remain available in Archive. Jobs cannot currently be restored to the inbox.</p>}
          {scopeText && <p>{scopeText}<br />Tenant: {projectId}<br />Job: {snapshot.ids[0]}</p>}
          {resolving && <p role="status">Checking job status…</p>}
          {statusError && <Alert type="error" message={statusError} action={<button type="button" onClick={resolveStatus}>Retry status check</button>} />}
          {showReason && <div className="job-action-note">
            <label htmlFor={`${fieldId}-note`}>Cancellation message (optional)</label>
            <textarea ref={editor} id={`${fieldId}-note`} aria-describedby={`${fieldId}-help`} value={reason}
              onChange={event => setReason(event.target.value)} disabled={busy || !editable} rows={4} />
            <p id={`${fieldId}-help`} className="job-action-help">{action === 'archive' ? 'Used if this action cancels the job. ' : ''}Leave blank to use the default message.</p>
          </div>}
          {sizeError && <Alert type="error" message={sizeError} />}
          {single && action === 'archive' && accepted && <Alert type="info" message="Cancellation has already been accepted. Its saved message is retained; only archiving remains." />}
          {!single && <div>
            <h3 id={`${fieldId}-targets`}>Jobs to {action}</h3>
            <ul className="job-action-targets" aria-labelledby={`${fieldId}-targets`}>
              {pending.map(id => {
                const target = snapshot.targets.get(id);
                return <li key={id}>{target && <div><strong>{target.title}</strong><span>{target.status}</span></div>}<small>{id}</small></li>;
              })}
            </ul>
          </div>}
          {snapshot.excluded > 0 && <p className="job-action-help">{snapshot.excluded} selected finished {snapshot.excluded === 1 ? 'job' : 'jobs'} will not be cancelled.</p>}
          {failures.length > 0 && <Alert type="error" showIcon message={`${failures.length} job operation${failures.length === 1 ? '' : 's'} failed`}
            description={<><p>{action === 'cancel' && onSettled ? 'Status was checked again. Retry is available only while the job is unfinished and no cancellation is recorded.' : 'Only failed jobs will be retried.'}</p>
              {failures.map(failure => <div key={failure.id}><strong>{failure.id}:</strong> {failure.error}</div>)}
            </>} />}
        </div>
        <footer className="inbox-compose-actions">
          <ComposerSend busy={busy} disabled={disabled || retryBlocked || resolving || !!statusError || !!sizeError || !pending.length} />
          <span className="job-action-help job-action-shortcut" aria-hidden="true">Ctrl/⌘+Enter</span>
        </footer>
      </form>}
    </ComposerWindow>
  </Modal>;
}
