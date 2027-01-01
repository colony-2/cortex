import { forwardRef, useImperativeHandle, useRef, type ComponentProps } from 'react';
import type MessageEditor from '../components/MessageEditor';
import type { MessageEditorHandle } from '../components/MessageEditor';

export default forwardRef<MessageEditorHandle, ComponentProps<typeof MessageEditor>>(function MessageEditorDouble(props, ref) {
  const textarea = useRef<HTMLTextAreaElement>(null);
  useImperativeHandle(ref, () => ({ getMarkdown: () => textarea.current?.value ?? props.value ?? '',
    composing: () => false, focus: (options, afterFocus) => { textarea.current?.focus(options); afterFocus?.(); } }));
  return <><textarea ref={textarea} id={props.id} aria-label={props['aria-label']} aria-labelledby={props['aria-labelledby']}
    aria-describedby={props['aria-describedby']} aria-invalid={props['aria-invalid']} aria-required={props['aria-required']} value={props.value ?? ''}
    placeholder={props.placeholder} disabled={props.disabled} readOnly={props.readOnly} onChange={event => props.onChange?.(event.target.value, 'source')} />
    {props.showCount && <span className="message-editor-count">{props.value?.length ?? 0}</span>}</>;
});
