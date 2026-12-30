import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Alert, Button, Checkbox, Empty, Form, Input, Modal, Space, Spin, Tabs, Tag, Typography } from 'antd';
import { AdminRequestError, getAdmin, parseJobJSON, stringifyJobJSON, updateAdmin } from '@colony2/shared';
import type { AdminEntry, AdminKind, AdminMutation, AdminSnapshot } from '@colony2/shared';

import { GitFields, GitSummary, HookFields, HookSummary } from './admin/StructuredSettings';
import { gitDraft, gitValue, hookDraft, hookValue } from './admin/models';
import type { GitProfile, HookPolicy } from './admin/models';

const labels: Record<AdminKind, string> = { hooks: 'Hook permissions', configs: 'Configs', git: 'Git', secrets: 'Secrets' };
const kinds = Object.keys(labels) as AdminKind[];
const writableTenantSecretName = /^[A-Za-z_][A-Za-z0-9_-]{0,255}$/;


export default function AdminPage({ projectId }: { projectId: string }) {
  return <div className="app-page" style={{ padding: 24 }}>
    <Typography.Title level={3}>Admin</Typography.Title>
    <Typography.Paragraph type="secondary">Manage settings for tenant {projectId}.</Typography.Paragraph>
    <AdminTabs key={projectId} projectId={projectId} />
  </div>;
}

export function AdminTabs({ projectId, cellId }: { projectId: string; cellId?: string }) {
  const [search, setSearch] = useSearchParams();
  const selected = search.get('tab');
  const active = kinds.includes(selected as AdminKind) ? selected as AdminKind : 'hooks';
  // A cell's overview makes no admin request until one of its settings tabs is opened.
  return <Tabs activeKey={active} onChange={tab => setSearch(previous => { const next = new URLSearchParams(previous); next.set('tab', tab); return next; })}
    items={kinds.map(kind => ({ key: kind, label: labels[kind], children: <AdminPanel key={`${projectId}/${cellId || ''}/${kind}`} projectId={projectId} cellId={cellId} kind={kind} /> }))} destroyOnHidden />;
}

export function AdminPanel({ projectId, cellId, kind }: { projectId: string; cellId?: string; kind: AdminKind }) {
  return <ScopedAdminPanel key={JSON.stringify([projectId, cellId, kind])} projectId={projectId} cellId={cellId} kind={kind} />;
}

function ScopedAdminPanel({ projectId, cellId, kind }: { projectId: string; cellId?: string; kind: AdminKind }) {
  const [data, setData] = useState<AdminSnapshot>();
  const [error, setError] = useState<string>();
  const [reload, setReload] = useState(0);
  const [editor, setEditor] = useState<{ entry?: AdminEntry; revision?: string }>();
  const [pending, setPending] = useState<AdminMutation>();
  const [busy, setBusy] = useState(false);
  const [success, setSuccess] = useState<string>();
  const hooks = kind === 'hooks';
  const layered = !!cellId && (kind === 'configs' || kind === 'git');
  useEffect(() => {
    let current = true;
    setError(undefined); setData(undefined);
    getAdmin(projectId, cellId, hooks || layered || kind === 'secrets' ? kind : undefined).then(value => { if (current) setData(value); }).catch(reason => { if (current) setError(reason.message); });
    return () => { current = false; };
  }, [projectId, cellId, kind, hooks, layered, reload]);
  const refresh = () => { setEditor(undefined); setPending(undefined); setData(undefined); setError(undefined); setSuccess(undefined); setReload(value => value + 1); };
  const change = async (input: AdminMutation) => {
    try {
      await updateAdmin(projectId, kind, { ...input, ...(!hooks && kind !== 'secrets' ? { revision: data!.revision } : {}) }, cellId);
    } catch (reason) {
      if (hooks && reason instanceof AdminRequestError && [403, 409, 422, 502].includes(reason.status)) {
        setEditor(undefined); setPending(undefined); setData(undefined); setSuccess(undefined);
        setError(reason.status === 409 ? 'Nothing was saved. Reload and review the current policy.' : reason.message);
        return;
      }
      throw reason;
    }
    if (hooks) setData(undefined);
    setSuccess(kind === 'secrets' ? 'Secret update accepted. Stored values are never displayed.' : 'Settings saved.');
    setReload(value => value + 1);
  };
  const remove = async () => {
    setBusy(true);
    try { await change(pending!); setPending(undefined); }
    catch (reason) { setError((reason as Error).message); }
    finally { setBusy(false); }
  };
  const profiles = data?.git.filter(entry => !entry.selector) ?? [];
  const defaults = ['git-profile-ro', 'git-profile-rw'].map(name => data?.git.find(entry => entry.selector && entry.name === name) ?? { name, selector: true });
  const secretNames = data?.secretNames;
  const entries: AdminEntry[] = data ? kind === 'secrets' ? (secretNames ?? data.secretReferences).map(name => ({ name })) : kind === 'git' ? [...defaults, ...profiles] : data[kind] : [];
  const openEditor = (entry?: AdminEntry) => setEditor({
    entry: hooks && cellId && entry ? { ...entry, value: entry.local } : entry,
    revision: data?.revision,
  });
  const confirm = (entry: AdminEntry, operation: AdminMutation['operation']) => setPending({
    name: entry.name, operation, ...(hooks ? { revision: data?.revision } : { selector: entry.selector }),
  });
  const deleteTenantEntry = hooks && pending?.operation === 'remove';
  return <Space direction="vertical" size="middle" style={{ width: '100%' }}>
    {hooks && <Typography.Paragraph type="secondary">{cellId
      ? 'Overrides belong to this cell ID, even if its repository changes. Clear saves an empty override; Inherit removes it so the editor shows the tenant default.'
      : 'Manage saved tenant defaults. Open a cell to edit its separate cell-ID overrides.'}</Typography.Paragraph>}
    {kind === 'configs' && <Typography.Paragraph type="secondary">Named JSON values available to recipes. Keep credentials in Secrets.{layered ? ' Cell overrides replace the entire tenant value.' : ''}</Typography.Paragraph>}
    {kind === 'git' && <Typography.Paragraph type="secondary">Git profiles route repository URLs and reference secrets by name. With no selection, profiles named read and write are used if present. Disabling the default also disables that fallback.</Typography.Paragraph>}
    {kind === 'secrets' && <Typography.Paragraph type="secondary">Secret values are never displayed. External providers are managed separately.</Typography.Paragraph>}
    {kind === 'secrets' && data && !secretNames && <Alert type="warning" showIcon message="Could not list stored tenant secrets" description="Only references from hook permissions and Git profiles are shown. A reference is not proof that a secret exists." />}
    {success && <Alert type="success" message={success} showIcon />}
    {error && <Alert type="error" message={error} showIcon action={<Button onClick={refresh}>Refresh settings</Button>} />}
    {!data && !error && <Spin />}
    {data && <>
      <Space wrap>
        <Button onClick={refresh}>Refresh</Button>
        <Button type="primary" disabled={kind === 'secrets' && !data.secretWrites} onClick={() => openEditor()}>{kind === 'secrets' ? 'Add or replace secret' : `Add ${hooks ? 'hook policy' : kind === 'git' ? 'Git profile' : 'config'}`}</Button>
        {kind === 'secrets' && <Button disabled={!data.secretWrites} onClick={() => setPending({ name: '', operation: 'remove' })}>Remove secret by name</Button>}
      </Space>
      {kind === 'secrets' && !data.secretWrites && <Alert type="info" message="Secret writes are unavailable on this connection." />}
      {entries.length === 0 ? <Empty description={kind === 'secrets' ? (secretNames ? 'No stored tenant secrets' : 'No referenced secret names') : 'No settings configured'} /> : entries.map(entry => <div key={`${entry.selector ? 'default' : 'entry'}:${entry.name}`} role={hooks ? 'region' : undefined} aria-label={hooks ? entry.name : undefined} style={{ border: '1px solid #d9d9d9', borderRadius: 8, padding: 16, minWidth: 0 }}>
        <Space wrap><Typography.Text strong style={{ overflowWrap: 'anywhere', whiteSpace: kind === 'secrets' ? 'break-spaces' : undefined }}>
          {entry.selector ? (entry.name === 'git-profile-ro' ? 'Read-only default' : 'Read-write default') : kind === 'secrets' && /[\s"]/.test(entry.name) ? JSON.stringify(entry.name) : entry.name}
        </Typography.Text>
          {!hooks && entry.source && <Tag>{entry.source === 'cell' ? 'Cell override' : cellId ? 'Inherited' : 'Tenant'}</Tag>}
        </Space>
        {hooks && <HookLayers entry={entry} cell={!!cellId} />}
        {layered && <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 180px), 1fr))', gap: 12, marginTop: 8 }}>
          {([['Tenant default', entry.tenant], ['Cell override', entry.local], ['Effective', entry.value]] as const).map(([label, value]) =>
            <div key={label} style={{ minWidth: 0 }}><Typography.Text type="secondary">{label}</Typography.Text>
              <SettingValue kind={kind} selector={entry.selector} value={value} fallback={label === 'Effective' ? defaultFallback(entry, profiles) : undefined} />
            </div>)}
        </div>}
        {!layered && (kind === 'git' || kind === 'configs') && <SettingValue kind={kind} selector={entry.selector} value={entry.value} fallback={defaultFallback(entry, profiles)} />}
        {kind === 'secrets' && !writableTenantSecretName.test(entry.name) ? (
          <Typography.Paragraph type="secondary" style={{ margin: '8px 0 0' }}>Read-only: Cortex cannot change secrets with this name.</Typography.Paragraph>
        ) : (
          <Space wrap style={{ marginTop: 8 }}>
            <Button disabled={kind === 'secrets' && !data.secretWrites} onClick={() => openEditor(entry)}>{entry.selector ? 'Change default' : kind === 'secrets' ? 'Replace value' : (layered || hooks && cellId) && entry.source !== 'cell' ? 'Set override' : 'Edit'}</Button>
            {hooks && <Button onClick={() => confirm(entry, 'clear')}>Clear permissions</Button>}
            {(!cellId || entry.source === 'cell') && (!entry.selector || entry.source) && <Button danger disabled={kind === 'secrets' && !data.secretWrites} onClick={() => confirm(entry, hooks && cellId ? 'inherit' : 'remove')}>{cellId ? hooks ? 'Inherit' : 'Use tenant default' : 'Remove'}</Button>}
          </Space>
        )}
      </div>)}
    </>}
    {editor && <AdminEditor kind={kind} entry={editor.entry} cell={!!cellId} onClose={() => setEditor(undefined)} onSave={async input => {
      if (!editor.entry && kind !== 'secrets' && entries.some(entry => !entry.selector && entry.name === input.name)) throw new Error('This name already exists. Edit the existing setting instead.');
      await change(hooks ? { ...input, revision: editor.revision } : input);
    }} />}
    {pending && <Modal open title={pending.operation === 'clear' ? 'Clear hook permissions' : pending.operation === 'inherit' ? 'Inherit tenant default' : cellId ? 'Use tenant default' : 'Remove setting'} okText={deleteTenantEntry ? 'Remove setting' : 'Confirm'} okButtonProps={{ danger: true, disabled: !pending.name.trim() }} confirmLoading={busy} onOk={remove} onCancel={() => { if (!busy) setPending(undefined); }} closable={!busy} maskClosable={!busy}>
      <Typography.Paragraph>{pending.operation === 'clear'
        ? `Save an explicit empty ${cellId ? 'cell override' : 'tenant entry'}. This does not delete the setting.`
        : deleteTenantEntry ? 'Delete the entire tenant entry, rather than leaving an empty entry as Clear does.'
        : cellId ? 'Remove the cell override so this setting inherits the current tenant default.' : 'Remove this setting? Jobs that depend on it may be affected.'}</Typography.Paragraph>
      {hooks && <HookSaveNotice cell={!!cellId} />}
      {kind === 'secrets' ? <Input aria-label="Secret name to remove" value={pending.name} onChange={event => setPending({ ...pending, name: event.target.value })} /> : <Typography.Text code>{pending.name}</Typography.Text>}
    </Modal>}
  </Space>;
}

function HookLayers({ entry, cell }: { entry: AdminEntry; cell: boolean }) {
  const layers: [string, unknown][] = [['Tenant default', entry.tenant]];
  if (cell) layers.push(['Cell override', entry.local], ['Editor preview — not live worker authority', entry.value]);
  return <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 180px), 1fr))', gap: 12, marginTop: 8 }}>
    {layers.map(([label, value]) => <section key={label} aria-label={label} style={{ minWidth: 0 }}>
      <Typography.Text strong>{label}</Typography.Text>
      {label.startsWith('Editor preview') && <div>{entry.source === 'cell' ? 'From cell override' : 'From tenant default'}</div>}
      {value === undefined ? <div>Not set</div> : <HookSummary value={value as HookPolicy} />}
    </section>)}
  </div>;
}

function HookSaveNotice({ cell }: { cell: boolean }) {
  return <Alert type={cell ? 'info' : 'warning'} showIcon style={{ marginBlock: 12 }} message={cell
    ? 'This cell edit does not change live worker grants while the worker switch is deferred.'
    : 'This tenant edit can affect live grants for a valid hook when a worker later reads the updated policy and no applicable legacy repository override supplies the entry.'} />;
}

function defaultFallback(entry: AdminEntry, profiles: AdminEntry[]) {
  if (!entry.selector) return undefined;
  const convention = entry.name === 'git-profile-ro' ? 'read' : 'write';
  return profiles.some(profile => profile.name === convention) ? `${convention} (conventional default)` : 'Not configured';
}

function SettingValue({ kind, value, selector, fallback }: { kind: AdminKind; value: unknown; selector?: boolean; fallback?: string }) {
  if (value === undefined) return <div>{fallback ?? 'Not set'}</div>;
  if (selector) return <div>{value === null ? 'Disabled' : String(value)}</div>;
  if (kind === 'git') return <GitSummary value={value as GitProfile} />;
  return <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', maxHeight: 240, overflow: 'auto' }}>{stringifyJobJSON(value, 2)}</pre>;
}

function AdminEditor({ kind, entry, cell, onClose, onSave }: { kind: AdminKind; entry?: AdminEntry; cell: boolean; onClose: () => void; onSave: (input: AdminMutation) => Promise<void> }) {
  const [name, setName] = useState(entry?.name || '');
  const [value, setValue] = useState(kind === 'configs' ? stringifyJobJSON(entry ? entry.value : 'value', 2) ?? '' : entry?.selector && typeof entry.value === 'string' ? entry.value : '');
  const [disabledDefault, setDisabledDefault] = useState(entry?.selector && entry.value === null);
  const [hook, setHook] = useState(() => hookDraft(kind === 'hooks' ? entry?.value as HookPolicy | undefined : undefined));
  const [git, setGit] = useState(() => gitDraft(kind === 'git' && !entry?.selector ? entry?.value as GitProfile | undefined : undefined));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const secret = kind === 'secrets';
  const save = async () => {
    let parsed: unknown;
    try { parsed = secret ? value : entry?.selector ? disabledDefault ? null : value : kind === 'hooks' ? hookValue(hook) : kind === 'git' ? gitValue(git) : parseJobJSON(value); }
    catch (reason) { setError(kind === 'configs' ? 'Enter valid JSON.' : (reason as Error).message); return; }
    setBusy(true); setError(undefined);
    // Keep secret drafts only in this mounted form, and discard after any send.
    if (secret) setValue('');
    try { await onSave({ name, operation: 'set', value: parsed, selector: entry?.selector }); onClose(); }
    catch (reason) { setError((reason as Error).message); }
    finally { setBusy(false); }
  };
  return <Modal open title={entry?.selector ? 'Edit Git default' : secret ? 'Add or replace secret' : `${entry ? 'Edit' : 'Add'} ${labels[kind].toLowerCase()}`} width={720} okText="Save" onOk={save} confirmLoading={busy} okButtonProps={{ disabled: !name.trim() || (secret && !value) || (!!entry?.selector && !disabledDefault && !value.trim()) }} onCancel={() => { if (!busy) onClose(); }} closable={!busy} maskClosable={!busy}>
    {error && <Alert type="error" showIcon message={error} />}
    {kind === 'hooks' && <HookSaveNotice cell={cell} />}
    <Form layout="vertical" disabled={busy}>
      {!entry?.selector && <Form.Item label={kind === 'hooks' ? 'Hook path' : 'Name'}><Input aria-label={kind === 'hooks' ? 'Hook path' : 'Name'} value={name} disabled={!!entry || busy} onChange={event => setName(event.target.value)} placeholder={kind === 'hooks' ? '.c2/hooks/build.yaml' : undefined} /></Form.Item>}
      {entry?.selector ? <>
        <Form.Item label="Profile name"><Input aria-label="Profile name" value={value} disabled={!!disabledDefault || busy} onChange={event => setValue(event.target.value)} /></Form.Item>
        <Checkbox checked={!!disabledDefault} onChange={event => setDisabledDefault(event.target.checked)}>Disable default</Checkbox>
      </> : kind === 'hooks' ? <HookFields value={hook} onChange={setHook} /> : kind === 'git' ? <GitFields value={git} onChange={setGit} /> : <Form.Item label={secret ? 'New secret value' : 'Value (JSON)'}>{secret
        ? <Input.Password aria-label="New secret value" autoComplete="new-password" visibilityToggle={false} value={value} disabled={busy} onChange={event => setValue(event.target.value)} />
        : <Input.TextArea aria-label="Value (JSON)" rows={12} value={value} disabled={busy} onChange={event => setValue(event.target.value)} style={{ fontFamily: 'monospace' }} />}</Form.Item>}
    </Form>
    {secret && <Typography.Paragraph type="secondary">The existing value is never retrieved. Saving replaces it. The value is discarded from this form after submission.</Typography.Paragraph>}
  </Modal>;
}
