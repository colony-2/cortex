import { jobThreadPath } from '../utils/jobThreadPath';
import './JobsListPage.css';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import { Alert, Button, Checkbox, Dropdown, Empty, Spin, Tag, Tooltip } from 'antd';
import { FilterOutlined, InboxOutlined, ReloadOutlined, SettingOutlined, SortAscendingOutlined } from '@ant-design/icons';
import { useJobInbox } from '../hooks/useJobInbox';
import { useCompact } from '../hooks/useCompact';
import { cellPath } from '../utils/goalTarget';
import { formatInboxUpdate, inboxDate, inboxReviewDate, type InboxJob } from '../utils/jobInboxData';
import { canFilterInbox, inboxFolder, inboxSortOptions, isInInbox, readInboxSort, readInboxStatus, threadTitle, type InboxSelection } from '../utils/jobInbox';
import { useSavedReviewDrafts } from '../hooks/useReviewDraft';
import { canArchiveImmediately, isFinishedJob, jobStatus, jobStatusOptions, jobStatusPresentation, jobStatusValue } from '../utils/jobStatus';
import { matchesSearchTerms, searchTerms } from '../utils/searchTerms';
import JobActionDialog, { type JobAction, type JobActionTarget } from './JobActionDialog';
import CopyJobId from './CopyJobId';
import JobExecutionRequirements from './JobExecutionRequirements';
import { JobLabelChips } from './JobLabels';
import InboxSelectionToolbar, { type InboxSelectionMode } from './InboxSelectionToolbar';

const byText = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true }).compare;

export default function JobsListPage({ projectId }: { projectId: string }) {
  const inbox = useJobInbox();
  const compact = useCompact();
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (location.state?.focusJobsHeading) heading.current?.focus({ preventScroll: true });
  }, [location.key, location.state]);
  const [operation, setOperation] = useState<{action: JobAction; ids: string[]; job?: InboxJob; targets: JobActionTarget[]; excluded: number; immediate: boolean}>();
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const folder = inboxFolder(params.get('inbox')), cellId = params.get('cellId');
  const draftJobs = new Set(useSavedReviewDrafts(projectId).map(draft => draft.job));
  const search = params.get('q') ?? '';
  const sort = readInboxSort(params.get('sort')) ?? 'newest';
  const statusFilter = readInboxStatus(folder, params.get('status'));
  const statusOptions = canFilterInbox(folder) ? [
    { key: 'all', label: 'All statuses' },
    ...(folder === 'archive' ? [] : [{ key: 'needs-review', label: 'Needs review' }]),
    ...jobStatusOptions(inbox.jobs, statusFilter && statusFilter !== 'needs-review' ? [statusFilter] : [])
      .map(({ value, label }) => ({ key: value, label })),
  ] : [];
  const filterLabel = statusFilter === 'needs-review' ? 'Needs review' : statusFilter ? jobStatusPresentation(statusFilter).label : undefined;
  useEffect(() => { setSelected(new Set()); }, [location.pathname, folder, cellId, search, statusFilter]);
  const folderLabels = {reviews:'Reviews',active:'Active',waiting:'Waiting',failed:'Failed',successful:'Successful',archive:'Archive',all:'All',drafts:'Drafts'};
  const label = folder === 'cell' ? inbox.ranked.find(cell => cell.id === cellId)?.name ?? 'Cell inbox' : folderLabels[folder];
  const pendingByJob = useMemo(() => new Map(inbox.pending.map(input => [input.id, input])), [inbox.pending]);
  const rows = useMemo(() => {
    const terms = searchTerms(search);
    const selection: InboxSelection = folder === 'cell' ? { kind: 'cell', cellId: cellId ?? '' }
      : { kind: folder };
    return inbox.jobs.filter(job => {
      const status = jobStatusValue(job);
      const needsReview = !job.inboxArchived && status === 'READY' && pendingByJob.has(job.job_id);
      return (!statusFilter || statusFilter === (needsReview ? 'needs-review' : status))
        && isInInbox({ archived: job.inboxArchived, cellId: job.cell_id,
          waiting: pendingByJob.has(job.job_id) || (folder === 'active' && job.status === 'READY' && inbox.counts.status !== 'current'), status }, selection)
        && [job.title, job.prompt, job.cell_name, job.job_id].some(text => matchesSearchTerms(terms, text));
    }).map(job => {
      const pending = pendingByJob.get(job.job_id);
      const date = folder === 'reviews' ? inboxReviewDate(job, pending?.requested_at) : inboxDate(job);
      const time = date === undefined ? undefined : Date.parse(date);
      return { job, date, time, title: threadTitle(job), status: jobStatus(job, !job.inboxArchived && !!pending) };
    }).sort((a, b) => {
      const dimension = sort === 'cell' ? byText(a.job.cell_name, b.job.cell_name)
        : sort === 'status' ? byText(a.status.label, b.status.label)
        : sort === 'subject' ? byText(a.title, b.title) : 0;
      const missing = Number(a.time === undefined) - Number(b.time === undefined);
      const chronological = ((b.time ?? 0) - (a.time ?? 0)) * (sort === 'oldest' ? -1 : 1);
      return dimension || missing || chronological || a.job.job_id.localeCompare(b.job.job_id);
    });
  }, [inbox.jobs, inbox.counts.status, pendingByJob, folder, cellId, search, sort, statusFilter]);
  const selectedJobs = rows.filter(({ job }) => selected.has(job.job_id)).map(({ job }) => job);
  const cancellable = selectedJobs.filter(job => !isFinishedJob(job));
  const openAction = (action: JobAction, jobs = action === 'cancel' ? cancellable : selectedJobs) => {
    const ids = jobs.map(job => job.job_id);
    const targets = jobs.map(job => ({ id: job.job_id, title: threadTitle(job), status: jobStatus(job, !job.inboxArchived && pendingByJob.has(job.job_id)).label }));
    setOperation({ action, ids, targets, job: jobs.length === 1 ? jobs[0] : undefined,
      excluded: action === 'cancel' ? selectedJobs.length - jobs.length : 0, immediate: action === 'archive' && canArchiveImmediately(ids, jobs) });
  };
  const selectJobs = (mode: InboxSelectionMode) => {
    const matching = mode === 'all' ? rows : mode === 'none' ? [] : rows.filter(({ job }) => isFinishedJob(job) === (mode === 'finished'));
    setSelected(new Set(matching.map(({ job }) => job.job_id)));
  };
  const today = new Date();
  const reviewsUnavailable = folder === 'reviews' && inbox.counts.status === 'unavailable';
  return <div className="app-page inbox-page">
    <div className="inbox-list-toolbar"><h1 tabIndex={-1} ref={heading}>{label}</h1><span className="inbox-list-count">{inbox.loaded ? `${rows.length} jobs${inbox.nextPageToken ? ' shown' : ''}` : inbox.loading ? 'Loading jobs…' : ''}</span>
      <div className="inbox-list-controls"><Dropdown trigger={['click']} menu={{ items: inboxSortOptions, selectable: true, selectedKeys: [sort], onClick: ({ key }) => {
        setParams(previous => {
          const next = new URLSearchParams(previous);
          next.set('sort', key);
          return next;
        }, { replace: true });
      } }}><Button type="text" className="inbox-sort" aria-label="Sort threads" icon={<SortAscendingOutlined aria-hidden />}>Sort</Button></Dropdown>
      {statusOptions.length > 0 && <Dropdown trigger={['click']} overlayClassName="inbox-filter-menu"
        menu={{ items: statusOptions, selectable: true, selectedKeys: [statusFilter ?? 'all'], onClick: ({ key }) => {
          setParams(previous => {
            const next = new URLSearchParams(previous);
            if (key === 'all') next.delete('status');
            else next.set('status', key);
            return next;
          }, { replace: true });
        } }}><Button type={statusFilter ? 'default' : 'text'} aria-label={filterLabel ? `Filter by status: ${filterLabel}` : 'Filter by status'}
          icon={<FilterOutlined aria-hidden />}><span>{filterLabel ?? 'Filter'}</span></Button></Dropdown>}
      {folder === 'cell' && cellId && <Tooltip title="Cell configuration" trigger={['hover', 'focus']}>
        <Link className="inbox-cell-config" aria-label="Cell configuration" to={`${cellPath(projectId, cellId)}?tab=configs`}>
          <SettingOutlined aria-hidden />
        </Link>
      </Tooltip>}
      </div>
    </div>
    {inbox.error && <Alert type="warning" showIcon message={inbox.loaded ? 'Inbox refresh failed; showing the previous result' : 'Inbox unavailable'} description={inbox.error} action={<Button onClick={inbox.retry}>Retry</Button>} />}
    {reviewsUnavailable && !!rows.length && <Alert type="warning" showIcon message="Showing last known review requests" action={<Button onClick={inbox.refresh}>Retry</Button>} />}
    <InboxSelectionToolbar items={rows.length} selected={selectedJobs.length} kind="jobs" disabled={!!operation} onSelect={selectJobs}>
      {!selectedJobs.length || folder === 'archive'
        ? <Button type="text" icon={<ReloadOutlined />} aria-label="Refresh inbox" loading={inbox.loading} onClick={inbox.refresh} />
        : <>
          {cancellable.length > 0 && <Button type="text" aria-label="Cancel selected" disabled={!!operation} onClick={() => openAction('cancel')}>
            <span>Cancel<span className="inbox-action-suffix"> selected</span></span>
          </Button>}
          <Button type="text" aria-label="Archive selected" disabled={!!operation} onClick={() => openAction('archive')}>
            <span>Archive<span className="inbox-action-suffix"> selected</span></span>
          </Button>
        </>}
    </InboxSelectionToolbar>
    <Spin spinning={inbox.loading && !inbox.loaded}>
      <ul className="inbox-job-list" aria-label="Jobs">
        {rows.map(({ job, date, status, title }) => {
          const unread = inbox.isUnread(job);
          const checked = selected.has(job.job_id);
          const statusAndLabels = <span className="inbox-job-status">
            {(!compact || folder !== 'reviews') && <Tag color={status.color}>{status.label}</Tag>}
            <JobLabelChips job={job} inline />
          </span>;
          return <li key={job.job_id} className={`inbox-job-row${unread ? ' unread' : ''}${!job.inboxArchived && pendingByJob.has(job.job_id) ? ' waiting' : ''}${checked ? ' selected' : ''}`}>
            <Checkbox className="inbox-row-select" aria-label={`Select job ${job.job_id}`} disabled={!!operation} checked={checked} onChange={event => {
              const next = new Set(selected);
              if (event.target.checked) next.add(job.job_id);
              else next.delete(job.job_id);
              setSelected(next);
            }} />
            <div className="inbox-job-body"><Link className="inbox-job-link" to={`${jobThreadPath(projectId, job.job_id)}${location.search}`} state={{ inboxReturnTo: location.pathname + location.search }} onClick={() => inbox.markRead(job)} aria-label={`${job.cell_name}: ${title}`}>
              <span className="inbox-correspondent" title={job.cell_name}>{unread && <span className="inbox-unread-dot" aria-label="Unread" />}{job.cell_name}</span>
              <span className="inbox-job-subject">
                <span className="inbox-job-title">{compact && !job.title?.trim() ? job.prompt?.trim() || title : title}</span>
                {!compact && statusAndLabels}
                {draftJobs.has(job.job_id) && <Tag color="magenta">Draft</Tag>}
                {job.title?.trim() && job.prompt?.trim() && <span className="inbox-job-snippet">{job.prompt.replace(/\s+/g, ' ')}</span>}
              </span>
              <span className="inbox-job-stamp">
                {compact && statusAndLabels}
                <Tooltip title={date ? new Date(date).toLocaleString(undefined, { timeZoneName: 'long' })
                  : folder === 'reviews' ? 'No activity or submission date was recorded' : 'No job date was recorded'}>
                  <time dateTime={date}>{date ? formatInboxUpdate(date, today) : 'Date unavailable'}</time>
                </Tooltip>
              </span>
            </Link>
            {!compact && <JobExecutionRequirements job={job} projectId={projectId} navigationState={{inboxReturnTo:location.pathname + location.search}} />}
            </div>
            {!compact && <div className="inbox-row-actions">
              <CopyJobId jobId={job.job_id} title={null} compact />
              {!job.inboxArchived && <Tooltip title="Archive"><Button size="small" type="text" aria-label={`Archive job ${job.job_id}`} icon={<InboxOutlined aria-hidden />} onClick={() => openAction('archive', [job])} /></Tooltip>}
            </div>}
          </li>;
        })}
      </ul>
      {inbox.nextPageToken && !inbox.error && <div className="inbox-more-jobs">
        <Button onClick={inbox.loadMore} loading={inbox.loading}>Load more jobs</Button>
      </div>}
      {!inbox.loading && !inbox.nextPageToken && !rows.length && <Empty description={inbox.error ? 'Jobs could not be loaded' : reviewsUnavailable ? 'Review requests unavailable' : search ? 'No jobs match this search' : 'No jobs in this inbox'} />}
    </Spin>
    {operation && <JobActionDialog projectId={projectId} action={operation.action} jobIds={operation.ids} job={operation.job}
      targets={operation.targets} excluded={operation.excluded} immediate={operation.immediate} onClose={() => setOperation(undefined)} onComplete={succeeded => {
      setSelected(previous => {
        const next = new Set(previous);
        succeeded.forEach(id => next.delete(id));
        return next;
      });
      inbox.refresh();
    }} />}

  </div>;
}

export function RepositoryLink({ repo }: { repo: string }) {
  const source = repo.replace(/^git\+/, ''), url = /^[A-Za-z0-9.-]+\/[^\s?#]+$/.test(source) ? `https://${source}` : source;
  const label = repo.replace(/\/$/, '').split('/').slice(-1)[0]?.replace(/\.git$/, '') || repo;
  return /^https?:\/\//i.test(url) ? <a href={url} target="_blank" rel="noreferrer" title={repo}>{label}</a> : <span title={repo}>{label}</span>;
}
