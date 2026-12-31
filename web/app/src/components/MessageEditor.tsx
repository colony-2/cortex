import { forwardRef, useId, useImperativeHandle, useLayoutEffect, useRef, useState, type AriaAttributes } from 'react';
import { createPortal } from 'react-dom';
import { Alert, Button, Tooltip } from 'antd';
import { BoldOutlined, CodeOutlined, FontSizeOutlined, ItalicOutlined, LinkOutlined, OrderedListOutlined, RedoOutlined, UnorderedListOutlined, UndoOutlined } from '@ant-design/icons';
import { defaultKeymap, history, historyKeymap, isolateHistory, redo, undo } from '@codemirror/commands';
import { markdown } from '@codemirror/lang-markdown';
import { defaultHighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { Compartment, EditorSelection, EditorState, Text, Transaction } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { useCompact } from '../hooks/useCompact';
import { type DraftImages } from '../utils/promptImages';

export type MessageEditorHandle = { getMarkdown(): string; composing(): boolean };
type Props = { id: string; value: string; onChange: (value: string) => void; disabled: boolean; images: DraftImages; locked: () => boolean;
  formatting: { visible: boolean; container: HTMLElement | null } } & Pick<AriaAttributes, 'aria-label' | 'aria-describedby' | 'aria-invalid'>;

const formats = [
  { label: 'Heading', icon: FontSizeOutlined, prefix: '## ', line: true },
  { label: 'Bold', icon: BoldOutlined, prefix: '**', suffix: '**' },
  { label: 'Italic', icon: ItalicOutlined, prefix: '*', suffix: '*' },
  { label: 'Bullet list', icon: UnorderedListOutlined, prefix: '- ', line: true },
  { label: 'Numbered list', icon: OrderedListOutlined, prefix: '1. ', line: true },
  { label: 'Quote', prefix: '> ', line: true },
  { label: 'Inline code', icon: CodeOutlined, prefix: '`', suffix: '`' },
  { label: 'Code block', prefix: '```', block: true },
  { label: 'Link', icon: LinkOutlined, prefix: '[', suffix: '](https://example.com)', link: true },
];
const primaryFormats = new Set(['Bold', 'Italic', 'Bullet list']);
const pasteHistory = [isolateHistory.of('full'), Transaction.userEvent.of('input.paste')];
const escapeLabel = (text: string) => text.replace(/([\\[\]])/g, '\\$1').replace(/\r?\n/g, ' ');

function format(editor: EditorView, input: typeof formats[number]) {
  editor.dispatch({ ...editor.state.changeByRange(range => {
    if (input.line) {
      const first = editor.state.doc.lineAt(range.from);
      const last = editor.state.doc.lineAt(Math.max(range.from, range.to - 1));
      const changes = Array.from({ length: last.number - first.number + 1 }, (_, index) => ({
        from: editor.state.doc.line(first.number + index).from,
        insert: input.prefix === '1. ' ? `${index + 1}. ` : input.prefix,
      }));
      const shift = (position: number) => changes.reduce((count, change) => count + (change.from <= position ? change.insert.length : 0), 0);
      return { changes, range: EditorSelection.range(range.anchor + shift(range.anchor), range.head + shift(range.head)) };
    }
    const { doc } = editor.state;
    const selection = doc.sliceString(range.from, range.to, '\n');
    const text = input.link ? escapeLabel(selection || 'link text') : selection;
    let prefix = input.prefix;
    let suffix = input.suffix ?? '';
    if (input.block) {
      const fenceLength = (text.match(/`{3,}/g) ?? []).reduce((length, run) => Math.max(length, run.length + 1), prefix.length);
      const fence = '`'.repeat(fenceLength);
      prefix = `${range.from > doc.lineAt(range.from).from ? '\n' : ''}${fence}\n`;
      suffix = `${text.endsWith('\n') ? '' : '\n'}${fence}${range.to < doc.lineAt(range.to).to ? '\n' : ''}`;
    }
    const from = range.from + prefix.length;
    const to = from + text.length;
    return { changes: { from: range.from, to: range.to, insert: Text.of((prefix + text + suffix).split('\n')) },
      range: input.link && selection ? EditorSelection.range(to + 2, to + suffix.length - 1) : EditorSelection.range(from, to) };
  }), annotations: isolateHistory.of('full'), scrollIntoView: true });
  editor.focus();
  return true;
}

const MessageEditor = forwardRef<MessageEditorHandle, Props>(function MessageEditor(props, ref) {
  const { disabled, formatting, images } = props;
  const target = useRef<HTMLDivElement>(null);
  const editor = useRef<EditorView>();
  const access = useRef(new Compartment()).current;
  const latest = useRef(props); latest.current = props;
  const [preview, setPreview] = useState<string>();
  const [notice, setNotice] = useState('');
  const [expanded, setExpanded] = useState(false);
  const compact = useCompact();
  const formatsId = useId();
  const previewRef = useRef<HTMLElement>(null);
  const isPreview = preview !== undefined;
  useImperativeHandle(ref, () => ({ getMarkdown: () => editor.current?.state.sliceDoc() ?? latest.current.value,
    composing: () => editor.current?.composing ?? false }), []);

  useLayoutEffect(() => {
    if (!target.current) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const initial = latest.current.value;
    const separator = initial.includes('\r\n') && !/(^|[^\r])\n/.test(initial) ? '\r\n' : '\n';
    const view = new EditorView({ parent: target.current, state: EditorState.create({ doc: initial, extensions: [
      EditorState.lineSeparator.of(separator), EditorState.changeFilter.of(() => !latest.current.locked()),
      access.of([]), history(), markdown(), syntaxHighlighting(defaultHighlightStyle), EditorView.lineWrapping,
      keymap.of([
        { key: 'Mod-b', run: current => !latest.current.locked() && format(current, formats[1]) },
        { key: 'Mod-i', run: current => !latest.current.locked() && format(current, formats[2]) },
        ...defaultKeymap, ...historyKeymap,
      ]),
      EditorView.updateListener.of(update => {
        if (!update.docChanged) return;
        clearTimeout(timer);
        timer = setTimeout(() => latest.current.onChange(view.state.sliceDoc()), 120);
      }),
      EditorView.domEventHandlers({ paste(event, current) {
        if (latest.current.locked()) return true;
        const clipboard = event.clipboardData;
        if (!clipboard) return false;
        const files = Array.from(clipboard.files);
        if (!files.length) {
          const text = clipboard.getData('text/plain');
          if (text) current.dispatch({ ...current.state.replaceSelection(text.replace(/\r\n?|\n/g, separator)), annotations: Transaction.userEvent.of('input.paste'), scrollIntoView: true });
          return true;
        }
        const pool = latest.current.images;
        try {
          const batch = pool.stage(files);
          if ('reject' in batch) return true;
          const before = current.state.doc;
          try {
            const inserted = batch.images.map(({ src, alt }) => `![${escapeLabel(alt)}](${src})`).join(separator);
            current.dispatch({ ...current.state.replaceSelection(inserted), annotations: pasteHistory, scrollIntoView: true });
          } finally { pool.finish({ inserted: current.state.doc !== before }); }
          setNotice(clipboard.types.some(type => type === 'text/plain' || type === 'text/html') ? 'Pasted images only; accompanying text and HTML were omitted.' : '');
        } catch (error) { setNotice((error as Error).message); }
        return true;
      } }),
    ] }) });
    editor.current = view;
    return () => { clearTimeout(timer); view.destroy(); editor.current = undefined; };
  }, [access]);

  useLayoutEffect(() => {
    editor.current?.dispatch({ effects: access.reconfigure([
      EditorState.readOnly.of(disabled || isPreview), EditorView.editable.of(!disabled && !isPreview),
      EditorView.contentAttributes.of({ id: props.id, 'aria-label': props['aria-label'] ?? 'Message',
        ...(props['aria-describedby'] ? { 'aria-describedby': props['aria-describedby'] } : {}),
        ...(props['aria-invalid'] ? { 'aria-invalid': 'true' } : {}),
        ...(disabled ? { 'aria-disabled': 'true' } : {}), spellcheck: 'true' }),
    ]) });
  }, [access, disabled, isPreview, props.id, props['aria-label'], props['aria-describedby'], props['aria-invalid']]);

  const togglePreview = () => {
    const current = editor.current;
    if (!current || props.locked() || current.composing) return;
    if (isPreview) setPreview(undefined);
    else {
      const text = current.state.sliceDoc();
      setPreview(text);
      props.onChange(text);
    }
    requestAnimationFrame(() => { if (isPreview) current.focus(); else previewRef.current?.focus(); });
  };
  const button = (label: string, action: () => void, Icon?: typeof BoldOutlined) => {
    const control = <Button size="small" type="text" disabled={disabled || isPreview} aria-label={Icon ? label : undefined}
      icon={Icon && <Icon aria-hidden />} onMouseDown={event => event.preventDefault()}
      onClick={() => { if (!props.locked() && !editor.current?.composing) action(); }}>{!Icon && label}</Button>;
    return Icon ? <Tooltip key={label} title={label} styles={{ root: { pointerEvents: 'none' } }}>{control}</Tooltip> : <span key={label}>{control}</span>;
  };
  const formatButton = (input: typeof formats[number]) => button(input.label, () => { if (editor.current) format(editor.current, input); }, input.icon);
  const historyAction = (command: typeof undo) => { const current = editor.current; if (current) { command(current); current.focus(); } };

  return <div className="message-editor">
    <div ref={target} hidden={isPreview} className="message-editor-write" />
    {isPreview && <section ref={previewRef} aria-label="Message preview" tabIndex={-1} className="message-editor-preview job-prompt-markdown">
      <Markdown skipHtml remarkPlugins={[remarkGfm]} components={{
        img: ({ src, alt }) => {
          const url = typeof src === 'string' ? images.entries.get(src)?.preview : undefined;
          return url ? <img src={url} alt={alt ?? ''} /> : <span className="prompt-image-placeholder">Image unavailable: {alt || 'unbound image'}</span>;
        },
        a: ({ href, children }) => /^(https?:|mailto:)/i.test(href || '') ? <a href={href} target="_blank" rel="noopener noreferrer">{children}</a> : <span>{children}</span>,
        input: ({ checked }) => <input type="checkbox" checked={checked ?? false} disabled />,
      }}>{preview}</Markdown>
    </section>}
    {notice && <Alert role="status" type="info" message={notice} />}
    {formatting.visible && formatting.container && createPortal(<div className="message-editor-controls">
      <div role="toolbar" aria-label="Text formatting" className="message-editor-toolbar">
        <Button size="small" type="text" disabled={disabled} onClick={togglePreview}>{isPreview ? 'Write' : 'Preview'}</Button>
        {formats.filter(input => !compact || primaryFormats.has(input.label)).map(formatButton)}
        {compact && <Button size="small" type="text" disabled={disabled || isPreview} aria-expanded={expanded} aria-controls={formatsId}
          onMouseDown={event => event.preventDefault()} onClick={() => setExpanded(value => !value)}>More formats</Button>}
        {button('Undo', () => historyAction(undo), UndoOutlined)}
        {button('Redo', () => historyAction(redo), RedoOutlined)}
      </div>
      {compact && <div id={formatsId} role="group" aria-label="More text formats" className="message-editor-toolbar" hidden={!expanded || isPreview}>
        {formats.filter(input => !primaryFormats.has(input.label)).map(formatButton)}
      </div>}
    </div>, formatting.container)}
  </div>;
});
export default MessageEditor;
