import { useRef, useState } from 'react';
import { Alert, Button, Form, Input, Modal, Space, Typography } from 'antd';
import { parseJobJSON, stringifyJobJSON } from '@colony2/shared';

type Row = { id: number; name: string; json: string };

export default function JobSettingsEditor({ config, onApply, onCancel }: {
  config?: Record<string, unknown>;
  onApply: (config: Record<string, unknown>) => void;
  onCancel: () => void;
}) {
  const [rows, setRows] = useState<Row[]>(() => Object.entries(config ?? {}).map(([name, value], id) => ({ id, name, json: stringifyJobJSON(value, 2) ?? '' })));
  const nextID = useRef(rows.length);
  const [error, setError] = useState<string>();
  const update = (id: number, patch: Partial<Row>) => setRows(previous => previous.map(row => row.id === id ? { ...row, ...patch } : row));
  const apply = () => {
    const values = new Map<string, unknown>();
    for (const row of rows) {
      const name = row.name.trim();
      if (!name || name.startsWith('_c2j_') || name === 'git-profile-ro' || name === 'git-profile-rw') {
        setError('Enter an ordinary setting name. Git defaults and internal settings cannot be overridden here.');
        return;
      }
      if (values.has(name)) { setError('Each setting name must be unique.'); return; }
      try { values.set(name, parseJobJSON(row.json)); }
      catch { setError(`Enter valid JSON for ${name}.`); return; }
    }
    onApply(Object.fromEntries(values));
  };
  return <Modal open title="Job settings" okText="Apply" onOk={apply} onCancel={onCancel}>
    <Typography.Paragraph>Overrides apply only to this submission. Omitted settings use cell or tenant values. Do not enter credentials.</Typography.Paragraph>
    {error && <Alert type="error" message={error} showIcon />}
    <Space direction="vertical" style={{ width: '100%' }}>
      {rows.map((row, index) => <Form component="div" layout="vertical" key={row.id}>
        <Form.Item label="Setting name"><Input aria-label={`Setting name ${index + 1}`} value={row.name} onChange={event => update(row.id, { name: event.target.value })} /></Form.Item>
        <Form.Item label="Value (JSON)"><Input.TextArea aria-label={`Setting value ${index + 1}`} value={row.json} autoSize={{ minRows: 2, maxRows: 6 }} onChange={event => update(row.id, { json: event.target.value })} /></Form.Item>
        <Button aria-label={`Remove override ${index + 1}`} onClick={() => setRows(previous => previous.filter(item => item.id !== row.id))}>Remove override</Button>
      </Form>)}
      <Button onClick={() => { const id = nextID.current++; setRows(previous => [...previous, { id, name: '', json: '' }]); }}>Add setting</Button>
    </Space>
  </Modal>;
}
