import { useEffect, useId, useRef, useState } from 'react';
import { Alert, Button, Input, Modal, Space, Spin, Typography } from 'antd';
import { CellSecretRequestError, listCellSecretOverrides, mutateCellSecretOverride } from '@colony2/shared';
import type { CellSecretMutation, CellSecretOverride } from '@colony2/shared';

type Inventory = { state: 'loading' } | { state: 'ready'; rows: CellSecretOverride[] } | { state: 'failed'; error: unknown };
type Editor = { operation: 'add' } | { operation: 'replace' | 'remove'; row: CellSecretOverride };

function hasStatus(error: unknown, status: number) {
  return error instanceof CellSecretRequestError && error.status === status;
}

function requestMessage(error: unknown, editing: boolean) {
  if (hasStatus(error, 403)) return editing ? 'You do not have permission to edit cell secret overrides.' : 'You do not have permission to list cell secret overrides.';
  if (hasStatus(error, 404)) return 'The cell or its secret override endpoint was not found.';
  if (hasStatus(error, 501)) return 'Cell secret administration is not supported by this connection.';
  if (hasStatus(error, 503)) return 'Cell secret administration is temporarily unavailable.';
  if (hasStatus(error, 413)) return 'The secret request is too large.';
  if (hasStatus(error, 400)) return 'The secret request is invalid.';
  return editing ? 'Could not update the cell secret override.' : 'Could not load cell secret overrides.';
}

export function CellSecretsPanel({ projectId, cellId }: { projectId: string; cellId: string }) {
  const [inventory, setInventory] = useState<Inventory>({ state: 'loading' });
  const [refresh, setRefresh] = useState(0);
  const [editor, setEditor] = useState<Editor>();
  const [conflict, setConflict] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    listCellSecretOverrides(projectId, cellId, controller.signal).then(rows => {
      if (!controller.signal.aborted) setInventory({ state: 'ready', rows });
    }).catch((error: unknown) => {
      if (!controller.signal.aborted) setInventory({ state: 'failed', error });
    });
    return () => controller.abort();
  }, [projectId, cellId, refresh]);

  function reload() {
    setInventory({ state: 'loading' });
    setRefresh(previous => previous + 1);
  }

  function open(next: Editor) {
    setConflict(false);
    setEditor(next);
  }

  return <Space direction="vertical" size="middle" style={{ width: '100%' }}>
    <Typography.Paragraph type="secondary">These overrides apply only to this cell. Stored secret values are never shown.</Typography.Paragraph>
    {conflict && <Alert showIcon type="warning" message="The override changed or already exists. Check the refreshed inventory before trying again." />}
    {(inventory.state === 'ready' || (inventory.state === 'failed' && hasStatus(inventory.error, 403))) &&
      <Button onClick={() => open({ operation: 'add' })}>Add override</Button>}
    {inventory.state === 'loading' && <Spin />}
    {inventory.state === 'failed' && <Alert showIcon type="error" message={requestMessage(inventory.error, false)} action={<Button onClick={reload}>Retry inventory</Button>} />}
    {inventory.state === 'ready' && (inventory.rows.length === 0 ? <Typography.Text>No explicit cell secret overrides.</Typography.Text> :
      inventory.rows.map(row => <Space wrap key={row.name} role="group" aria-label={row.name}>
        <Typography.Text code>{row.name}</Typography.Text>
        <Button onClick={() => open({ operation: 'replace', row })}>Replace value</Button>
        <Button danger onClick={() => open({ operation: 'remove', row })}>Remove override</Button>
      </Space>))}
    {editor && <CellSecretEditor editor={editor} projectId={projectId} cellId={cellId} close={() => setEditor(undefined)} onResult={changed => {
      setEditor(undefined);
      setConflict(changed);
      reload();
    }} />}
  </Space>;
}

function CellSecretEditor({ editor, projectId, cellId, close, onResult }: {
  editor: Editor; projectId: string; cellId: string; close: () => void; onResult: (conflict: boolean) => void;
}) {
  const nameId = useId();
  const valueId = useId();
  const [name, setName] = useState('');
  const [value, setValue] = useState('');
  const [rejectedMultiline, setRejectedMultiline] = useState(false);
  const [error, setError] = useState<string>();
  const pending = useRef<AbortController>();
  const [saving, setSaving] = useState(false);
  const saveDisabled = rejectedMultiline || (editor.operation !== 'remove' && value === '') ||
    (editor.operation === 'add' && name === '');
  useEffect(() => () => pending.current?.abort(), []);

  function rejectMultiline(text: string, event: { preventDefault: () => void }) {
    if (!/[\r\n]/.test(text)) return;
    event.preventDefault();
    setRejectedMultiline(true);
  }

  async function save() {
    if (pending.current || saveDisabled) return;
    const controller = new AbortController();
    pending.current = controller;
    setSaving(true);
    setError(undefined);
    const input: CellSecretMutation = editor.operation === 'add' ? { operation: 'add', name, value }
      : editor.operation === 'replace' ? { operation: 'replace', name: editor.row.name, revision: editor.row.revision, value }
      : { operation: 'remove', name: editor.row.name, revision: editor.row.revision };
    try {
      await mutateCellSecretOverride(projectId, cellId, input, controller.signal);
      if (!controller.signal.aborted) onResult(false);
    } catch (reason) {
      if (controller.signal.aborted) return;
      if (hasStatus(reason, 412)) onResult(true);
      else setError(requestMessage(reason, true));
    } finally {
      pending.current = undefined;
      if (!controller.signal.aborted) setSaving(false);
    }
  }

  return <Modal open title={editor.operation === 'add' ? 'Add cell secret override' : editor.operation === 'replace' ? 'Replace cell secret value' : 'Remove cell secret override'}
    okText={editor.operation === 'remove' ? 'Remove override' : 'Save'} onOk={save} onCancel={close}
    confirmLoading={saving} okButtonProps={{ disabled: saveDisabled, danger: editor.operation === 'remove' }}
    cancelButtonProps={{ disabled: saving }} closable={!saving} keyboard={!saving} maskClosable={false}>
    <Space direction="vertical" style={{ width: '100%' }}>
      {error && <Alert showIcon type="error" message={error} />}
      {editor.operation === 'add' ? <><label htmlFor={nameId}>Secret name</label>
        <Input id={nameId} value={name} onChange={event => setName(event.target.value)} autoComplete="off" disabled={saving} />
      </> : <Typography.Text code>{editor.row.name}</Typography.Text>}
      {editor.operation === 'remove' ? <Typography.Paragraph>This removes only this cell’s override and returns the cell to normal secret resolution.</Typography.Paragraph> :
        <><label htmlFor={valueId}>New secret value</label>
          <Input.Password id={valueId} value={value} required autoComplete="new-password" visibilityToggle={false} disabled={saving}
            onChange={event => { setValue(event.target.value); setRejectedMultiline(false); }}
            onPaste={event => rejectMultiline(event.clipboardData.getData('text/plain'), event)}
            onDrop={event => rejectMultiline(event.dataTransfer.getData('text/plain'), event)} />
          {rejectedMultiline && <Alert showIcon type="error" message="This editor accepts only single-line values. Enter a single-line value before saving." />}
        </>}
    </Space>
  </Modal>;
}
