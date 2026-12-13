import { Empty, Typography } from 'antd';
import { stringifyJobJSON, type RecordedConfiguration } from '@colony2/shared';

export default function RecordedTaskConfiguration({ configuration, failed }: { configuration?: RecordedConfiguration; failed: boolean }) {
  if (!configuration) return <Empty description="No configuration was recorded for this attempt" />;
  return <section aria-label="Recorded configuration">
    <Typography.Paragraph>Base revision: <Typography.Text code>{configuration.revision}</Typography.Text></Typography.Paragraph>
    {failed && <Typography.Paragraph type="secondary">This attempt failed. The recorded evidence may be partial.</Typography.Paragraph>}
    <dl style={{ overflowWrap: 'anywhere' }}>
      {Object.entries(configuration.values).sort(([left], [right]) => left.localeCompare(right)).map(([name, value]) =>
        <div key={name}><dt><strong>{name}</strong></dt><dd style={{ marginInlineStart: 0 }}><pre style={{ whiteSpace: 'pre-wrap' }}>{stringifyJobJSON(value, 2)}</pre></dd></div>)}
      {configuration.missing?.map(name => <div key={name}><dt><strong>{name}</strong></dt><dd style={{ marginInlineStart: 0 }}>Not configured</dd></div>)}
    </dl>
  </section>;
}
