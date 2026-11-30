import { forwardRef, useState } from 'react';
import { Link, useLocation, type LinkProps } from 'react-router-dom';
import { Button, Input, Tooltip } from 'antd';
import { EditOutlined, InboxOutlined, FolderOutlined, ClockCircleOutlined, FileTextOutlined, PlusOutlined, SearchOutlined, ThunderboltOutlined, AuditOutlined, CloseCircleOutlined, CheckCircleOutlined, DownOutlined, UpOutlined } from '@ant-design/icons';
import { useJobInbox } from '../hooks/useJobInbox';
import { inboxFolder, inboxPendingBadge, visibleInboxCells, type InboxSelection } from '../utils/jobInbox';
import CreateCellDialog from './CreateCellDialog';

const InboxLink = forwardRef<HTMLAnchorElement, LinkProps>(function InboxLink(props, ref) {
  return <Link {...props} ref={ref} aria-describedby={undefined} />;
});

export default function InboxNavigation({ rail, onCompose, onNavigate, onExpand, draftCount }: {
  draftCount: number; rail: boolean; onCompose: () => void; onNavigate: () => void; onExpand: () => void;
}) {
  const inbox = useJobInbox();
  const location = useLocation();
  const query = new URLSearchParams(location.search);
  const folder = inboxFolder(query.get('inbox')), selectedId = query.get('cellId') ?? undefined;
  const [expanded, setExpanded] = useState(false);
  const [search, setSearch] = useState('');
  const [creating, setCreating] = useState(false);
  const showingAllCells = expanded && !rail;
  const searchLabel = showingAllCells ? 'Close cell search' : 'Search all cells';
  const expandLabel = showingAllCells ? 'Show fewer cells' : 'Expand cells list';
  const toggleCells = () => {
    if (showingAllCells) setSearch('');
    if (rail) onExpand();
    setExpanded(!showingAllCells);
  };
  const cells = showingAllCells ? inbox.ranked.filter(cell => cell.name.toLowerCase().includes(search.toLowerCase())) : visibleInboxCells(inbox.ranked, selectedId);
  const href = (selection: InboxSelection) => `/project/${encodeURIComponent(inbox.tenant)}/jobs${selection.kind === 'all' ? '' : selection.kind === 'cell' ? `?inbox=cell&cellId=${encodeURIComponent(selection.cellId)}` : `?inbox=${selection.kind}`}`;
  const item = (selection: InboxSelection, label: string, icon: React.ReactNode) => {
    const selected = folder === selection.kind && (selection.kind !== 'cell' || selectedId === selection.cellId);
    const badge = selection.kind === 'drafts' ? draftCount || undefined
      : selection.kind === 'archive' || selection.kind === 'all' ? undefined
      : selection.kind === 'cell' || selection.kind === 'reviews' ? inboxPendingBadge(inbox.counts, selection)
      : inbox.statusCounts ? inbox.statusCounts[selection.kind] || undefined : '?';
    const badgeLabel = badge === undefined ? undefined
      : badge === '?' ? selection.kind === 'cell' ? 'Pending count unavailable' : 'Job count unavailable'
      : selection.kind === 'cell' ? `${badge} pending ${badge === 1 ? 'response' : 'responses'}` : `${badge} ${badge === 1 ? 'job' : 'jobs'}`;
    return <Tooltip key={selection.kind === 'cell' ? selection.cellId : selection.kind} title={rail ? label : undefined} placement="right" trigger={['hover', 'focus']}>
      <InboxLink className={`inbox-navigation-item${selected ? ' selected' : ''}`} to={href(selection)} aria-label={label} aria-description={badgeLabel} aria-current={selected ? 'page' : undefined} onClick={onNavigate}>
        <span className="inbox-navigation-icon" aria-hidden>{icon}</span><span className="inbox-navigation-name">{label}</span>
        {badge !== undefined && <span className="inbox-badge" aria-label={badgeLabel}>{badge}</span>}
      </InboxLink>
    </Tooltip>;
  };
  return <nav className={`inbox-navigation${showingAllCells ? ' cells-expanded' : ''}${rail ? ' rail' : ''}`} aria-label="Inboxes">
    <Tooltip title={rail ? 'New message' : undefined} placement="right"><Button className="inbox-compose" type="primary" icon={<EditOutlined />} aria-label="New message" onClick={() => { onCompose(); onNavigate(); }}><span className="inbox-navigation-name">New message</span></Button></Tooltip>
    {!showingAllCells && <>
      {item({ kind: 'reviews' }, 'Reviews', <AuditOutlined />)}
      {item({ kind: 'drafts' }, 'Drafts', <FileTextOutlined />)}
      {item({ kind: 'active' }, 'Active', <ThunderboltOutlined />)}
      {item({ kind: 'waiting' }, 'Waiting', <ClockCircleOutlined />)}
      {item({ kind: 'failed' }, 'Failed', <CloseCircleOutlined />)}
      {item({ kind: 'successful' }, 'Successful', <CheckCircleOutlined />)}
    </>}
    <div className="inbox-cell-heading"><span className="inbox-navigation-name">Cells</span>
      <div className="inbox-cell-controls">
        <Button type="text" size="small" title={searchLabel} aria-label={searchLabel} aria-expanded={showingAllCells} onClick={toggleCells} icon={<SearchOutlined />} />
        <Button type="text" size="small" title={expandLabel} aria-label={expandLabel} aria-expanded={showingAllCells} onClick={toggleCells} icon={showingAllCells ? <UpOutlined /> : <DownOutlined />} />
      </div>
    </div>
    {showingAllCells && <Input aria-label="Search cells" placeholder="Find a cell" allowClear value={search} onChange={event => setSearch(event.target.value)} />}
    <div className="inbox-cell-scroll">
      {cells.map(cell => item({ kind: 'cell', cellId: cell.id }, cell.name, <span className="inbox-cell-initials">{cell.name.slice(0, 2).toUpperCase()}</span>))}
      {!rail && !inbox.registry.loading && !cells.length && <p className="inbox-nav-notice">No matching cells</p>}
    </div>
    {inbox.registry.error && <p role="status" className="inbox-nav-notice">Cells unavailable <button onClick={inbox.registry.reload}>Retry</button></p>}
    {showingAllCells && <div className="inbox-cell-actions">
      <Link className="inbox-navigation-item" to={`/project/${encodeURIComponent(inbox.tenant)}/cells`} onClick={onNavigate}>All Cells</Link>
      <Tooltip title="Add cell"><Button type="text" aria-label="Add cell" icon={<PlusOutlined />} onClick={() => setCreating(true)} /></Tooltip>
    </div>}
    {!showingAllCells && <>
      <hr className="inbox-navigation-divider" />
      {item({ kind: 'all' }, 'All', <InboxOutlined />)}
      {item({ kind: 'archive' }, 'Archive', <FolderOutlined />)}
    </>}
    {creating && <CreateCellDialog projectId={inbox.tenant} onClose={() => setCreating(false)} onCreated={() => { setCreating(false); inbox.registry.reload(); }} />}
  </nav>;
}
