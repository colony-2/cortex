import { forwardRef, useCallback, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type ClipboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { Alert, Button } from 'antd';
import { CodeOutlined, EditOutlined, FontSizeOutlined } from '@ant-design/icons';
import { $getSelection, getNearestEditorFromDOMNode, PASTE_TAG } from 'lexical';
import {
  MDXEditor, type MDXEditorMethods, BoldItalicUnderlineToggles, BlockTypeSelect, ListsToggle,
  CodeToggle, CreateLink, UndoRedo, InsertTable, InsertCodeBlock, InsertThematicBreak, headingsPlugin, listsPlugin,
  quotePlugin, thematicBreakPlugin, tablePlugin, linkPlugin, linkDialogPlugin, codeBlockPlugin, codeMirrorPlugin,
  imagePlugin, toolbarPlugin,
  realmPlugin, createRootEditorSubscription$,
} from '@mdxeditor/editor';
import '@mdxeditor/editor/style.css';
import type { DraftImages } from '../utils/promptImages';

export type MessageEditorHandle = { getMarkdown(): string; composing(): boolean; focus(options?: FocusOptions, afterFocus?: () => void): void };
export type MessageEditorMode = 'rich' | 'source';

type Props = {
  id: string;
  controlsTarget: HTMLElement | null;
  value?: string;
  onChange?(value: string, mode: MessageEditorMode): void;
  placeholder?: string;
  showCount?: boolean;
  disabled?: boolean;
  readOnly?: boolean;
  images?: DraftImages;
  locked?(): boolean;
  'aria-label'?: string;
  'aria-labelledby'?: string;
  'aria-describedby'?: string;
  'aria-invalid'?: boolean;
  'aria-required'?: boolean;
};

const messageFieldPlugin = realmPlugin<(input: HTMLElement) => void>({
  init(realm, sync) {
    if (!sync) return;
    realm.pub(createRootEditorSubscription$, editor => editor.registerRootListener(input => {
      if (input) sync(input);
    }));
  },
});

function isRichTextInput(target: EventTarget | null) {
  return target instanceof HTMLElement && target.isContentEditable && target.dataset.lexicalEditor === 'true';
}

const MessageEditor = forwardRef<MessageEditorHandle, Props>(function MessageEditor(props, ref) {
  const { id, value = '', onChange, placeholder, disabled, readOnly, images, locked } = props;
  const unavailable = disabled || readOnly;
  const [sourceSession, setSourceSession] = useState<{ baseline?: string }>();
  const source = sourceSession !== undefined;
  const [richRevision, setRichRevision] = useState(0);
  const [notice, setNotice] = useState('');
  const rich = useRef<MDXEditorMethods>(null);
  const root = useRef<HTMLDivElement>(null);
  const raw = useRef<HTMLTextAreaElement>(null);
  const markdown = useRef(value);
  const composing = useRef(false);
  const pendingFocus = useRef<{ options?: FocusOptions; afterFocus?: () => void }>();
  const controlsId = useId();
  const [showTools, setShowTools] = useState(false);
  const tools = useRef<HTMLDivElement | null>(null);
  const formattingToggle = useRef<HTMLButtonElement>(null);
  const focusToolsOnOpen = useRef(false);
  const toolsVisible = showTools && !source && !unavailable;
  const bindToolbar = useCallback((items: HTMLDivElement | null) => {
    items?.parentElement?.setAttribute('aria-label', 'Text formatting');
    tools.current = items;
  }, []);
  useLayoutEffect(() => {
    if (toolsVisible && focusToolsOnOpen.current) {
      focusToolsOnOpen.current = false;
      tools.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
    }
  }, [toolsVisible]);
  const richField = () => root.current?.querySelector<HTMLElement>('.message-editor-input');
  const field = () => raw.current ?? richField();
  const previewRevision = JSON.stringify([...images?.previews() ?? []]);
  const preview = useMemo(() => {
    const previews = new Map<string, string>(JSON.parse(previewRevision));
    return async (src: string) => previews.get(src) ?? '';
  }, [previewRevision]);

  useLayoutEffect(() => {
    const container = root.current;
    const preventUnderline = (event: InputEvent) => {
      if (event.inputType !== 'formatUnderline' || !isRichTextInput(event.target)) return;
      event.preventDefault();
      event.stopPropagation();
    };
    container?.addEventListener('beforeinput', preventUnderline, true);
    return () => container?.removeEventListener('beforeinput', preventUnderline, true);
  }, []);

  useImperativeHandle(ref, () => ({
    getMarkdown: () => markdown.current,
    composing: () => composing.current,
    focus: (options, afterFocus) => {
      const input = field();
      if (input) {
        input.focus(options);
        afterFocus?.();
      } else pendingFocus.current = { options, afterFocus };
    },
  }), []);

  useLayoutEffect(() => {
    if (markdown.current !== value) {
      markdown.current = value;
      if (!source) rich.current?.setMarkdown(value);
    }
  }, [value, source]);

  const syncField = (input: HTMLElement) => {
    const active = !source || input === raw.current;
    if (active) input.id = id;
    else input.removeAttribute('id');
    if (!(input instanceof HTMLTextAreaElement)) { input.setAttribute('role', 'textbox'); input.setAttribute('aria-multiline', 'true'); }
    if (disabled) input.setAttribute('aria-disabled', 'true');
    else input.removeAttribute('aria-disabled');
    for (const name of ['aria-label', 'aria-labelledby', 'aria-describedby', 'aria-invalid', 'aria-required'] as const) {
      const attribute = active ? props[name] : undefined;
      if (attribute) input.setAttribute(name, String(attribute));
      else input.removeAttribute(name);
    }
    input.setAttribute('aria-readonly', String(!!unavailable));
    if (active && pendingFocus.current) {
      const { options, afterFocus } = pendingFocus.current;
      pendingFocus.current = undefined;
      input.focus(options);
      afterFocus?.();
    }
  };
  const syncFieldRef = useRef(syncField);
  useLayoutEffect(() => {
    syncFieldRef.current = syncField;
    const input = richField();
    if (input) syncField(input);
    if (raw.current) syncField(raw.current);
  });

  const change = (next: string) => {
    if (next === markdown.current || unavailable || locked?.()) return;
    markdown.current = next;
    onChange?.(next, source ? 'source' : 'rich');
  };
  const switchMode = () => {
    if (unavailable || composing.current || locked?.()) return;
    pendingFocus.current = { options: { preventScroll: true } };
    setNotice('');
    if (sourceSession) {
      if (sourceSession.baseline !== markdown.current) setRichRevision(revision => revision + 1);
      setSourceSession(undefined);
    } else setSourceSession({ baseline: markdown.current });
  };
  const replaceSourceSelection = (text: string) => {
    const input = raw.current;
    if (!input) return;
    const { selectionStart, selectionEnd, value } = input;
    change(value.slice(0, selectionStart) + text + value.slice(selectionEnd));
    requestAnimationFrame(() => input.setSelectionRange(selectionStart + text.length, selectionStart + text.length));
  };
  const paste = (event: ClipboardEvent) => {
    if (unavailable || locked?.()) { event.preventDefault(); event.stopPropagation(); return; }
    const data = event.clipboardData;
    const files = Array.from(data.files);
    const hasFile = files.length || Array.from(data.items).some(item => item.kind === 'file') || data.types.includes('Files');
    const text = data.getData('text/plain');
    if (images && files.some(file => file.type.startsWith('image/'))) {
      event.preventDefault();
      event.stopPropagation();
      try {
        const batch = images.stage(files.filter(file => file.type.startsWith('image/')));
        if ('reject' in batch) return;
        let inserted = false;
        try {
          const snippet = batch.images.map(({ src, alt }) => `![${alt.replace(/[\\\[\]]/g, '\\$&')}](${src})`).join('\n\n');
          if (source) replaceSourceSelection(snippet);
          else rich.current?.insertMarkdown(snippet);
          inserted = true;
        } finally { images.finish({ inserted }); }
        setNotice(text || data.types.includes('text/html') ? 'Pasted images only; accompanying text and HTML were omitted.' : '');
      } catch (error) { setNotice((error as Error).message); }
    } else if (hasFile || data.types.includes('text/html')) {
      event.preventDefault();
      event.stopPropagation();
      if (!text) return;
      if (source) replaceSourceSelection(text);
      else {
        const target = event.target;
        const editor = target instanceof Element && isRichTextInput(target.closest('[contenteditable]'))
          ? getNearestEditorFromDOMNode(target)
          : null;
        if (editor) editor.update(() => $getSelection()?.insertRawText(text), { tag: PASTE_TAG });
        else document.execCommand('insertText', false, text);
      }
    }
  };

  const modeLabel = source ? 'Rich text' : 'Markdown source';
  return <div ref={root} className="message-editor" onPasteCapture={paste}
    onCompositionStartCapture={() => { composing.current = true; }} onCompositionEndCapture={() => { composing.current = false; }}>
    {source && <textarea ref={raw} className="message-editor-source" value={value} placeholder={placeholder} disabled={disabled} readOnly={readOnly}
      onChange={event => change(event.target.value)} />}
    {(!sourceSession || sourceSession.baseline !== undefined) && <div className="message-editor-rich-pane" hidden={source}
      data-formatting-open={toolsVisible ? '' : undefined}
      onKeyDownCapture={event => {
        const input = richField();
        if (event.key === 'Tab' && !event.ctrlKey && !event.metaKey && !event.altKey && event.target === input) {
          const anchor = event.currentTarget.ownerDocument.getSelection()?.anchorNode;
          const item = (anchor instanceof Element ? anchor : anchor?.parentElement)?.closest('li');
          if (!item || !input.contains(item)) event.stopPropagation();
          return;
        }
        if (event.ctrlKey === event.metaKey || event.altKey || event.shiftKey || event.nativeEvent.isComposing ||
          event.key.toLowerCase() !== 'u' || !isRichTextInput(event.target)) return;
        event.preventDefault();
        event.stopPropagation();
      }}>
      <MDXEditor key={richRevision} ref={rich} className="message-rich-editor" markdown={value} trim={false} readOnly={unavailable} spellCheck
        contentEditableClassName="message-editor-input" placeholder={placeholder} suppressHtmlProcessing
        onChange={(next, initial) => { if (!source && !initial) change(next); }}
        onError={() => {
          setNotice('This draft contains Markdown that cannot be shown as rich text. You can continue editing the source.');
          setSourceSession({});
        }}
        plugins={[
          messageFieldPlugin(input => syncFieldRef.current(input)),
          headingsPlugin(), listsPlugin(), quotePlugin(), thematicBreakPlugin(), tablePlugin(),
          linkPlugin({ validateUrl: url => /^(https?:|mailto:)/i.test(url) }), linkDialogPlugin(),
          codeBlockPlugin(), codeMirrorPlugin({ codeBlockLanguages: { '': 'Plain text', bash: 'Shell', javascript: 'JavaScript', json: 'JSON', python: 'Python', typescript: 'TypeScript' }, autoLoadLanguageSupport: false }),
          imagePlugin({ disableImageResize: true, disableImageSettingsButton: true, imagePreviewHandler: preview }),
          toolbarPlugin({ toolbarPosition: 'bottom', toolbarClassName: 'message-editor-toolbar', toolbarContents: () =>
            <div id={controlsId} className="message-editor-toolbar-items" ref={bindToolbar} onKeyDown={event => {
              if (event.key !== 'Escape' || event.defaultPrevented || !event.currentTarget.contains(event.target as Node)) return;
              event.preventDefault();
              event.stopPropagation();
              setShowTools(false);
              formattingToggle.current?.focus();
            }}>
              <BoldItalicUnderlineToggles options={['Bold', 'Italic']} /><BlockTypeSelect /><ListsToggle />
              <CodeToggle /><CreateLink /><InsertCodeBlock /><InsertTable /><InsertThematicBreak /><UndoRedo />
            </div> }),
        ]} />
    </div>}
    {props.controlsTarget && createPortal(<div className="message-editor-controls">
      <Button ref={formattingToggle} type="text" size="small" icon={<FontSizeOutlined aria-hidden />} title="Formatting options" aria-label="Formatting options"
        aria-expanded={toolsVisible} aria-controls={controlsId} disabled={source || unavailable}
        onMouseDown={event => event.preventDefault()} onClick={event => {
          focusToolsOnOpen.current = !toolsVisible && event.detail === 0;
          setShowTools(!toolsVisible);
        }} />
      <Button type="text" size="small" icon={source ? <EditOutlined aria-hidden /> : <CodeOutlined aria-hidden />}
        title={modeLabel} aria-label={modeLabel} disabled={unavailable} onClick={switchMode} />
    </div>, props.controlsTarget)}
    {props.showCount && <span className="message-editor-count">{value.length}</span>}
    {notice && <Alert role="status" type="info" message={notice} />}
  </div>;
});

export default MessageEditor;
