import { useRef, useState, type FormEvent } from 'react';
import { Button, Tag } from 'antd';
import { APIError, editJobLabel, getJob, getJobLabelState, type JobLabel, type JobLabelColor, type RecipeJob } from '@colony2/shared';
import './JobLabels.css';

type LabelProjection = Pick<RecipeJob, 'labels' | 'labels_projection'>;
const colors: JobLabelColor[] = ['gray', 'red', 'orange', 'yellow', 'green', 'blue', 'purple'];

function projected(job: LabelProjection) {
  return job.labels_projection === 'projected' && Array.isArray(job.labels);
}

export function JobLabelChips({ job, inline = false, remove, disabled }: {
  job: LabelProjection; inline?: boolean; remove?: (label: JobLabel) => void; disabled?: boolean;
}) {
  if (!projected(job)) return <span className="job-label-note" title={inline ? 'Labels unavailable' : undefined}>Labels unavailable</span>;
  if (!job.labels?.length) return inline ? null : <span className="job-label-note">No labels</span>;
  return <span className="job-label-chips" role="group" aria-label="Job labels">
    {job.labels.map(label => <span className="job-label-chip" key={label.key}>
      <Tag color={label.color === 'gray' ? 'default' : label.color} title={inline ? `${label.key}=${label.value}` : undefined}>{label.key}={label.value}</Tag>
      {remove && <Button size="small" type="text" disabled={disabled} aria-label={`Remove label ${label.key}`} onClick={() => remove(label)}>×</Button>}
    </span>)}
  </span>;
}

export function ThreadJobLabels({ projectId, jobId, job, onRefreshLists }: {
  projectId: string; jobId: string; job: RecipeJob; onRefreshLists: () => void;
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
  const current = latest?.source === job ? latest.detail : job;
  const editable = current.can_edit_labels === true && projected(current) && !unsupported && !refreshNeeded;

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
    try {
      if (remove) {
        attempted = true;
        await editJobLabel(projectId, jobId, { action: 'remove', key: remove.key, expected_version: remove.version });
        notice = 'Label removed.';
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
          setOpen(false);
          notice = 'Label added.';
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
    setMessage(notice);
    inFlight.current = false;
    setBusy(false);
  }

  return <section className="thread-job-labels" aria-label="Thread labels">
    <JobLabelChips job={refreshNeeded ? {} : current} remove={editable ? label => void submit(undefined, label) : undefined} disabled={busy} />
    {editable && <Button size="small" disabled={busy} aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Close label editor' : 'Add label'}</Button>}
    {editable && open && <form className="job-label-editor" onSubmit={submit}>
      <label>Key<input required pattern="[a-z][a-z0-9_\-]{0,62}" value={key} onChange={event => setKey(event.target.value)} disabled={busy} /></label>
      <label>Value<input required maxLength={256} value={value} onChange={event => setValue(event.target.value)} disabled={busy} /></label>
      <label>Color<select value={color} onChange={event => setColor(event.target.value as JobLabelColor)} disabled={busy}>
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
