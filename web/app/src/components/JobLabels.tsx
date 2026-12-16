import { useId, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Button, Tag, Tooltip } from 'antd';
import { APIError, editJobLabel, getJob, getJobLabelState, type JobLabel, type JobLabelColor, type RecipeJob } from '@colony2/shared';
import './JobLabels.css';

type LabelProjection = Pick<RecipeJob, 'labels' | 'labels_projection'>;
const colors: JobLabelColor[] = ['gray', 'red', 'orange', 'yellow', 'green', 'blue', 'purple'];

function projected(job: LabelProjection) {
  return job.labels_projection === 'projected' && Array.isArray(job.labels);
}

export function JobLabelChips({ job, inline = false, remove, disabled, afterLast }: {
  job: LabelProjection; inline?: boolean; remove?: (label: JobLabel) => void; disabled?: boolean; afterLast?: ReactNode;
}) {
  if (!projected(job)) return <span className="job-label-note" title={inline ? 'Labels unavailable' : undefined}>Labels unavailable</span>;
  const labels = job.labels;
  if (!labels?.length) return inline ? null : <span className="job-label-note">No labels</span>;
  return <span className="job-label-chips" role="group" aria-label="Job labels">
    {labels.map((label, index) => <span className="job-label-anchor" key={label.key}>
      <span className="job-label-chip">
        <Tag color={label.color === 'gray' ? 'default' : label.color} title={inline ? `${label.key}=${label.value}` : undefined}>{label.key}={label.value}</Tag>
        {remove && <Tooltip title={`Remove label ${label.key}`} trigger={['hover', 'focus']}>
          <button type="button" className="job-label-icon" data-remove-label={label.key}
            aria-label={`Remove label ${label.key}`} aria-disabled={disabled} onClick={() => remove(label)}>
            <span aria-hidden="true">×</span>
          </button>
        </Tooltip>}
      </span>
      {index === labels.length - 1 && afterLast}
    </span>)}
  </span>;
}

export function ThreadJobLabels({ projectId, jobId, job, statusTag, children, onRefreshLists }: {
  projectId: string; jobId: string; job: RecipeJob; statusTag: ReactNode; children: ReactNode; onRefreshLists: () => void;
}) {
  const [latest, setLatest] = useState<{ source: RecipeJob; detail: RecipeJob }>();
  const [open, setOpen] = useState(false);
  const [key, setKey] = useState('');
  const [value, setValue] = useState('');
  const [color, setColor] = useState<JobLabelColor>('blue');
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const [refreshNeeded, setRefreshNeeded] = useState(false);
  const [unsupported, setUnsupported] = useState(false);
  const [message, setMessage] = useState('');
  const editorId = useId();
  const editorRef = useRef<HTMLFormElement>(null);
  const keyRef = useRef<HTMLInputElement>(null);
  const addRef = useRef<HTMLButtonElement>(null);
  const labelsRef = useRef<HTMLElement>(null);
  const [restoreFocus, setRestoreFocus] = useState<{ removeIndex?: number }>();
  const current = latest?.source === job ? latest.detail : job;
  const editable = current.can_edit_labels === true && projected(current) && !unsupported && !refreshNeeded;

  useLayoutEffect(() => {
    if (editable && open) keyRef.current?.focus();
  }, [editable, open]);

  useLayoutEffect(() => {
    if (!restoreFocus) return;
    const buttons = labelsRef.current?.querySelectorAll<HTMLButtonElement>('[data-remove-label]');
    const index = restoreFocus.removeIndex;
    const next = index !== undefined && buttons?.length ? buttons[Math.min(index, buttons.length - 1)] : addRef.current;
    next?.focus();
    setRestoreFocus(undefined);
  }, [restoreFocus]);

  function closeEditor() {
    setOpen(false);
    setRestoreFocus({});
  }

  async function refresh() {
    try {
      const detail = await getJob(projectId, jobId);
      if (detail.tenant_id !== projectId || detail.job_id !== jobId) throw new Error('Job identity changed');
      setLatest({ source: job, detail });
      setRefreshNeeded(false);
      return true;
    } catch {
      setRefreshNeeded(true);
      return false;
    }
  }

  async function submit(event?: FormEvent<HTMLFormElement>, remove?: JobLabel) {
    event?.preventDefault();
    if (!editable || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    let attempted = false;
    let notice = '';
    let refreshRequired = false;
    let saved = false;
    const focused = document.activeElement;
    const removeIndex = remove && focused?.getAttribute('data-remove-label') === remove.key
      ? current.labels?.findIndex(label => label.key === remove.key) : undefined;
    try {
      if (remove) {
        attempted = true;
        await editJobLabel(projectId, jobId, { action: 'remove', key: remove.key, expected_version: remove.version });
        notice = 'Label removed.';
        saved = true;
      } else {
        const before = await getJobLabelState(projectId, jobId, key);
        if (before.status === 'unknown' || before.version === undefined) {
          notice = 'The recorded label version is unavailable. No edit was sent.';
          refreshRequired = true;
        } else if (before.status !== 'absent' && before.status !== 'tombstone') {
          notice = 'This key is already in use. No edit was sent.';
          refreshRequired = true;
        } else {
          attempted = true;
          await editJobLabel(projectId, jobId, { action: 'set', key, expected_version: before.version, value, color });
          setKey('');
          setValue('');
          notice = 'Label added.';
          saved = true;
        }
      }
    } catch (error) {
      if (error instanceof APIError && error.code === 'job_label_unsupported') {
        setUnsupported(true);
        notice = 'This JobDB does not support label edits.';
      } else if (error instanceof APIError && error.status === 409) {
        notice = 'The label changed before your edit was saved.';
      } else if (attempted && (!(error instanceof APIError) || error.status >= 500)) {
        notice = 'Could not confirm whether the label edit was saved.';
      } else {
        notice = error instanceof Error ? error.message : 'The label edit failed.';
      }
    }
    if (attempted || refreshRequired) {
      const refreshed = await refresh();
      onRefreshLists();
      notice += refreshed ? ' Recorded labels refreshed.' : ' Could not refresh recorded labels.';
    }
    if (saved && !remove) {
      setOpen(false);
      if (editorRef.current?.contains(document.activeElement) || document.activeElement === document.body) setRestoreFocus({});
    } else if (saved && removeIndex !== undefined && removeIndex >= 0 &&
        (document.activeElement === focused || document.activeElement === document.body)) {
      setRestoreFocus({ removeIndex });
    }
    setMessage(notice);
    inFlight.current = false;
    setBusy(false);
  }

  const besideStatus = editable && !current.labels?.length;
  const add = editable && <Tooltip title="Add label" trigger={['hover', 'focus']}>
    <button ref={addRef} type="button" className="job-label-icon job-label-add" aria-label="Add label"
      aria-expanded={open} aria-controls={editorId} aria-disabled={busy} onClick={() => {
        if (inFlight.current) return;
        if (open) closeEditor(); else setOpen(true);
      }}><span aria-hidden="true">+</span></button>
  </Tooltip>;

  return <section ref={labelsRef} className="thread-job-labels" aria-label="Thread labels">
    <div className="inbox-story-meta">
      <span className="job-label-anchor">{statusTag}{besideStatus && add}</span>
      {!besideStatus && <JobLabelChips job={refreshNeeded ? {} : current} afterLast={add}
        remove={editable ? label => void submit(undefined, label) : undefined} disabled={busy} />}
      {children}
    </div>
    {editable && <form id={editorId} ref={editorRef} hidden={!open} className="job-label-editor" onSubmit={submit}
      onKeyDown={event => {
        if (event.key === 'Escape' && !inFlight.current) {
          event.stopPropagation();
          closeEditor();
        }
      }}>
      <label>Key<input ref={keyRef} required pattern="[a-z][a-z0-9_\-]{0,62}" value={key} onChange={event => setKey(event.target.value)} readOnly={busy} /></label>
      <label>Value<input required maxLength={256} value={value} onChange={event => setValue(event.target.value)} readOnly={busy} /></label>
      <label>Color<select value={color} aria-disabled={busy} onChange={event => {
        if (!inFlight.current) setColor(event.target.value as JobLabelColor);
      }}>
        {colors.map(option => <option key={option}>{option}</option>)}
      </select></label>
      <Button size="small" htmlType="submit" loading={busy} type="primary">Save label</Button>
    </form>}
    {refreshNeeded && <Button size="small" loading={busy} onClick={async () => {
      if (inFlight.current) return;
      inFlight.current = true;
      setBusy(true);
      setMessage(await refresh() ? 'Recorded labels refreshed.' : 'Could not refresh recorded labels.');
      inFlight.current = false;
      setBusy(false);
    }}>Refresh labels</Button>}
    {message && <span className="job-label-message" role="status">{message}</span>}
  </section>;
}
