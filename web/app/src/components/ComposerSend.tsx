import type { KeyboardEvent } from 'react';
import { Button, Tooltip } from 'antd';

export function handleComposerShortcut(event: KeyboardEvent, send: () => void) {
  if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey) || event.nativeEvent.isComposing) return;
  event.preventDefault();
  event.stopPropagation();
  if (!event.repeat) send();
}

export default function ComposerSend({ busy, disabled }: { busy: boolean; disabled?: boolean }) {
  return <Tooltip title="Send (Ctrl or ⌘ + Enter)"><Button type="primary" shape="round" htmlType="submit"
    aria-label="Send" aria-keyshortcuts="Control+Enter Meta+Enter" aria-busy={busy} loading={busy} disabled={busy || disabled}>Send</Button></Tooltip>;
}
