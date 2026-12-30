import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Alert, Button, Card, Empty, Input, Modal, Select, Space, Table, Tag, Typography } from 'antd';
import { APIError, changeCellLifecycle, listCells } from '@colony2/shared/api';
import type { CortexCell, ListCellsOptions } from '@colony2/shared/types';
import { useCompact } from '../hooks/useCompact';
import { useOptionalJobInbox } from '../hooks/useJobInbox';
import { cellInboxPath, cellPath } from '../utils/goalTarget';
import CreateCellDialog from './CreateCellDialog';

const unconfirmed = 'Cell restore support has not been verified for this deployment.';
const unknownOutcome = 'The change could not be confirmed. Refresh and check the cell before trying again.';
const stateLabel = (state: CortexCell['state']) => state === 'RETIRED' ? 'Archived' : 'Active';

function lifecycleError(error: unknown) {
  if (!(error instanceof APIError)) return unknownOutcome;
  if (error.status >= 500) {
    if (error.status === 501 && error.code === 'cell_lifecycle_unconfirmed') return unconfirmed;
    if (error.status === 501 && error.code === 'cell_restore_unsupported') return 'This deployment does not support restoring cells.';
    if (error.status === 503 && error.code === 'project_unavailable') return 'Project write admission is unavailable.';
    return unknownOutcome;
  }
  switch (error.code) {
    case 'precondition_failed': return 'This cell changed after it was loaded. Refresh and confirm again.';
    case 'cell_busy': return 'This cell has work in progress and cannot be archived.';
    case 'forbidden': return 'You do not have permission to change this cell’s state.';
    default: return error.status === 401 || error.status === 403 ? 'You do not have permission to change this cell’s state.' : error.message;
  }
}

export default function CellsList({ projectId }: { projectId: string }) {
  const compact = useCompact();
  const inbox = useOptionalJobInbox();
  const navigate = useNavigate();
  const [cells, setCells] = useState<CortexCell[]>([]);
  const [options, setOptions] = useState<ListCellsOptions>({ state: 'ACTIVE' });
  const [nextPage, setNextPage] = useState<string>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();
  const [revision, setRevision] = useState(0);
  const [creating, setCreating] = useState(false);
  const [supported, setSupported] = useState(false);
  const [target, setTarget] = useState<CortexCell>();
  const [saving, setSaving] = useState(false);
  const inFlight = useRef(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; message: string }>();
  useEffect(() => {
    let current = true;
    setLoading(true); setError(undefined); setCells([]); setNextPage(undefined); setSupported(false);
    listCells(projectId, { ...options, pageSize: 50 }).then(page => {
      if (current) { setCells(page.cells); setNextPage(page.nextPageToken); setSupported(page.lifecycleSupport === 'confirmed'); }
    }).catch(reason => { if (current) setError(reason.message); }).finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
  }, [projectId, options, revision]);
  const change = (filter: Partial<ListCellsOptions>) => setOptions(previous => ({ ...previous, ...filter, pageToken: undefined }));
  const links = (cell: CortexCell) => <Link className="compact-touch-link" to={cellInboxPath(projectId, cell.id)}>Jobs for this cell</Link>;
  const actionControl = (cell: CortexCell) => <Button disabled={!supported || saving} onClick={() => {
    setFeedback(undefined); setTarget(cell);
  }}>{cell.state === 'ACTIVE' ? 'Archive' : 'Unarchive'}</Button>;
  const action = target?.state === 'RETIRED' ? 'Unarchive' : 'Archive';
  const confirm = async () => {
    if (!target || !supported || inFlight.current) return;
    inFlight.current = true;
    setSaving(true);
    try {
      const updated = await changeCellLifecycle(projectId, target, action === 'Archive' ? 'archive' : 'unarchive');
      change({});
      inbox?.registry.reload();
      setFeedback({ type: 'success', message: `${action === 'Archive' ? 'Archived' : 'Unarchived'} ${updated.name}.` });
    } catch (reason) {
      setFeedback({ type: 'error', message: lifecycleError(reason) });
    } finally {
      setTarget(undefined);
      setSaving(false);
      inFlight.current = false;
    }
  };
  return <div className="app-page" style={{ padding: 24 }}><Space direction="vertical" size="large" style={{ width: '100%' }}>
    <div className="goal-toolbar"><div><Typography.Title level={3}>Cells</Typography.Title><Typography.Text type="secondary">Registered cells in this tenant</Typography.Text></div>
      <Button type="primary" onClick={() => setCreating(true)}>Create cell</Button></div>
    <Space wrap>
      <Input.Search aria-label="Find cell by name" placeholder="Exact name or alias" allowClear onSearch={name => change({ name: name.trim() })} />
      <Select aria-label="Cell state" style={{ minWidth: 112 }} value={options.state} onChange={state => change({ state })} options={[
        { value: 'ACTIVE', label: 'Active' }, { value: 'RETIRED', label: 'Archived' }, { value: 'ALL', label: 'All states' },
      ]} />
      <Button onClick={() => setRevision(value => value + 1)}>Refresh</Button>
    </Space>
    {error && <Alert type="error" showIcon message={error} action={<Button onClick={() => setRevision(value => value + 1)}>Retry cells</Button>} />}
    {feedback && <Alert type={feedback.type} showIcon message={feedback.message} />}
    {!loading && !error && !supported && <Typography.Text type="secondary">{unconfirmed}</Typography.Text>}
    {compact ? <div className="compact-cards" aria-label="Cells" aria-busy={loading}>{cells.map(cell => <Card key={cell.id} size="small">
      <Link to={cellPath(projectId, cell.id)}>{cell.name}</Link>  <Tag>{stateLabel(cell.state)}</Tag>
      <p>{cell.description}</p><p><Typography.Text code>{cell.repo}</Typography.Text></p><Space wrap>{links(cell)}{actionControl(cell)}</Space>
    </Card>)}{!cells.length && !loading && <Empty description="No cells found"><Button onClick={() => setCreating(true)}>Create cell</Button></Empty>}</div>
      : <Table rowKey="id" dataSource={cells} loading={loading} pagination={false} scroll={{ x: 700 }} locale={{ emptyText: 'No cells found' }} columns={[
        { title: 'Name', key: 'name', render: (_, cell) => <Space><Link to={cellPath(projectId, cell.id)}>{cell.name}</Link></Space> },
        { title: 'State', key: 'state', render: (_, cell) => stateLabel(cell.state) }, { title: 'Repository', dataIndex: 'repo' }, { title: 'Description', dataIndex: 'description' },
        { title: 'Jobs', key: 'jobs', render: (_, cell) => links(cell) },
        { title: 'Actions', key: 'actions', render: (_, cell) => actionControl(cell) },
      ]} />}
    <Space>{options.pageToken && <Button onClick={() => change({})}>First page</Button>}{nextPage && <Button disabled={loading} onClick={() => setOptions(previous => ({ ...previous, pageToken: nextPage }))}>Next cells</Button>}</Space>
    {target && <Modal open title={`${action} ${target.name}?`} okText={action} confirmLoading={saving}
      okButtonProps={{ 'aria-label': action, danger: action === 'Archive', disabled: !supported }} cancelButtonProps={{ disabled: saving }}
      closable={!saving} keyboard={!saving} maskClosable={!saving} onCancel={() => { if (!inFlight.current) setTarget(undefined); }} onOk={confirm}>
      {action === 'Archive' ? 'This cell will no longer accept new work. Its history will remain readable.' : 'This cell will be available for new work again.'}
    </Modal>}
  </Space>{creating && <CreateCellDialog projectId={projectId} onClose={() => setCreating(false)} onCreated={cell => {
    inbox?.registry.reload();
    setCreating(false); navigate(cellPath(projectId, cell.id));
  }} />}</div>;
}
