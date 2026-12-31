import { discardMessageDraft, getMessageDraft, messageDraftScope, saveMessageDraft } from '../hooks/useMessageDrafts';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { Alert, Button, ConfigProvider, Input, Select, Tooltip, message, type InputRef } from 'antd';
import { CloseOutlined, DeleteOutlined, PaperClipOutlined, SettingOutlined } from '@ant-design/icons';
import { APIError, getCell, submitJob } from '@colony2/shared/api';
import { useJobInbox } from '../hooks/useJobInbox';
import MessageEditor, { type MessageEditorHandle } from './MessageEditor';
import { DraftImages, markdownImages } from '../utils/promptImages';
import { hasPromptContent } from '../utils/goalPrompt';
import ComposerWindow from './ComposerWindow';
import ComposerSend, { handleComposerShortcut } from './ComposerSend';
import JobSettingsEditor from './JobSettingsEditor';
import { validateAttachmentNames } from '../utils/goalAttachments';
import { fileDropHandlers } from '../utils/fileDrop';

export default function ComposeJob({ open, onClose, id, onRemove, active = true, onActivate, onSendingChange }: {
  open: boolean;
  onClose: () => void;
  id?: string;
  onRemove?: () => void;
  active?: boolean;
  onActivate?: () => void;
  onSendingChange?: (sending: boolean) => void;
}) {
  const inbox = useJobInbox();
  const reloadRecipients = inbox.registry.reload;
  // Registry records may have changed while the shell and draft stayed mounted.
  useEffect(() => { if (open) reloadRecipients(); }, [open, reloadRecipients]);
  const fieldId = useId();
  const scope = messageDraftScope(inbox.tenant);
  const [saved] = useState(() => id ? getMessageDraft(inbox.tenant, id) : undefined);
  const [recipient, setRecipient] = useState(saved?.recipient);
  const [settings, setSettings] = useState(() => new Map(saved?.settings));
  const [settingsOpen, setSettingsOpen] = useState(false);
  const config = recipient ? settings.get(recipient) : undefined;
  const settingsCount = config ? Object.keys(config).length : 0;
  const [subject, setSubject] = useState(saved?.subject ?? ''), [body, setBody] = useState(saved?.body ?? '');
  const [files, setFiles] = useState<File[]>(saved?.files ?? []);
  const filesRef = useRef(files); filesRef.current = files;
  const [imageVersion, imagesChanged] = useState(0);
  const [images] = useState(() => new DraftImages(() => imagesChanged(value => value + 1), () => filesRef.current, {
    validate: validateAttachmentNames,
    allowWithoutPreview: true,
  }));
  const [draftRevision, setDraftRevision] = useState(0);
  const [bodyError, setBodyError] = useState(false);
  useLayoutEffect(() => {
    images.activate();
    images.restore(saved?.pasted ?? []);
    return () => images.dispose();
  }, [images, saved]);
  const editor = useRef<MessageEditorHandle>(null);
  const pastedFiles = images.files();
  const liveImages = pastedFiles.length || files.length ? markdownImages(body) : [];
  const [busy, setBusy] = useState(false);
  const [formattingOpen, setFormattingOpen] = useState(false);
  const [formattingContainer, setFormattingContainer] = useState<HTMLDivElement | null>(null);
  const [error, setError] = useState<string>();
  const [startFailed, setStartFailed] = useState(false);
  const sending = useRef(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const subjectInput = useRef<InputRef>(null);
  const removed = useRef(false);
  useLayoutEffect(() => {
    if (id && !removed.current) saveMessageDraft(scope, id, {
      recipient, subject, body, files, pasted: images.files(), settings,
    });
  }, [id, scope, recipient, subject, body, files, images, imageVersion, settings]);
  const remove = () => {
    removed.current = true;
    if (id) discardMessageDraft(scope, id);
    onRemove?.();
  };
  const reset = () => { images.dispose(); images.activate(); setDraftRevision(value => value + 1); setBodyError(false); setRecipient(undefined); setSubject(''); setBody(''); setFiles([]); setError(undefined); setFormattingOpen(false); setSettings(new Map()); setSettingsOpen(false); if (fileInput.current) fileInput.current.value = ''; };
  const send = async () => {
    if (sending.current || settingsOpen || editor.current?.composing()) return;
    const prompt = editor.current?.getMarkdown() ?? body;
    setBody(prompt);
    sending.current = true; onSendingChange?.(true); setBusy(true); setError(undefined);
    setStartFailed(false);
    try {
      setBodyError(false);
      if (!hasPromptContent(prompt)) { setBodyError(true); throw new Error('Enter a message with text or an image'); }
      if (!recipient) throw new Error('Choose a registered cell');
      const submissionFiles = images.submission(prompt, files);
      const cell = await getCell(inbox.tenant, recipient);
      if (cell.state !== 'ACTIVE') throw new Error('This cell is archived. Choose an active cell.');
      try {
        await submitJob(inbox.tenant, {
          cell: cell.name,
          title: subject.trim() || undefined,
          inputs: { prompt, type: 'build', ...(subject.trim() ? { title: subject.trim() } : {}) },
          ...(config ? { config } : {}),
        }, submissionFiles);
      } catch (reason) {
        if (settingsCount && reason instanceof APIError && reason.status === 501) setError('This server cannot send job settings yet. Your overrides are still in the draft.');
        else setStartFailed(true);
        return;
      }
      if (onRemove) remove(); else { reset(); onClose(); }
      inbox.refresh();
      message.success('Message sent');
    } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { sending.current = false; onSendingChange?.(false); setBusy(false); }
  };
  const close = () => {
    if (sending.current) return;
    setSettingsOpen(false);
    const prompt = editor.current?.getMarkdown() ?? body;
    if (onRemove && !recipient && !subject.trim() && !prompt.trim() && !files.length && !pastedFiles.length) remove();
    else {
      if (id && !removed.current) saveMessageDraft(scope, id, { recipient, subject, body: prompt, files, pasted: images.files(), settings });
      setBody(prompt);
      onClose();
    }
  };
  const focusSubject = () => {
    // The Select schedules its own focus restoration when a popup option is clicked.
    window.setTimeout(() => subjectInput.current?.focus(), 0);
  };
  const addFiles = (attached: File[]) => {
    if (sending.current || !attached.length) return;
    const next = [...files, ...attached];
    try { validateAttachmentNames([...next, ...images.files()]); setFiles(next); setError(undefined); } catch (reason) { setError((reason as Error).message); }
  };
  return <ConfigProvider tooltip={{ classNames: { root: 'inbox-composer-desktop-tooltip' } }}><ComposerWindow open={open} label="New message" title={subject.trim() || 'New message'} active={active} busy={busy} onActivate={onActivate} onClose={close}>
    {collapsed => <form hidden={collapsed} {...fileDropHandlers(addFiles, !busy)} onPointerDown={onActivate} onSubmit={event => { event.preventDefault(); void send(); }}
      onKeyDownCapture={event => handleComposerShortcut(event, () => { if (!inbox.registry.error) void send(); })}>
      <div className="inbox-compose-fields">
        <Select virtual={false} id={`${fieldId}-recipient`} aria-label="Recipient cell" placeholder="Cell" variant="borderless" autoFocus={open && active}
          showSearch optionFilterProp="label" value={recipient} disabled={busy} loading={inbox.registry.loading} options={inbox.registry.cells.filter(cell => cell.state === 'ACTIVE').map(cell => ({ value: cell.id, label: cell.name }))}
          onChange={setRecipient} onSelect={focusSubject} />
        {inbox.registry.error && <Alert type="error" message="Recipients unavailable" action={<Button onClick={inbox.registry.reload}>Retry cells</Button>} />}
        <Input ref={subjectInput} id={`${fieldId}-subject`} aria-label="Subject" placeholder="Subject" variant="borderless" value={subject} disabled={busy} onChange={event => setSubject(event.target.value)} />
      </div>
      <div className="inbox-compose-body">
        <MessageEditor ref={editor} key={draftRevision} id={`${fieldId}-message`} aria-label="Message" aria-invalid={bodyError || undefined} aria-describedby={bodyError ? `${fieldId}-error` : undefined} value={body} disabled={busy} images={images} locked={() => sending.current} onChange={setBody}
          formatting={{ visible: formattingOpen, container: formattingContainer }} />
        {error && <div id={`${fieldId}-error`}><Alert type="error" message={error} /></div>}
        {startFailed && <p role="status">request failed</p>}
        {[...images.entries].filter(([name, item]) => liveImages.includes(name) && item.status !== 'ready').map(([name, item]) => <Alert key={name} type={item.status === 'pending' ? 'info' : 'error'} message={item.status === 'pending' ? 'Checking pasted image…' : `Pasted image unavailable: ${item.error} Remove its reference to continue.`} />)}
        {files.length > 0 && <ul className="inbox-compose-attachments" aria-label="Attachments">{files.map((file, index) => <li key={file.name}><PaperClipOutlined aria-hidden /><span>{file.name}</span><Button size="small" type="text" icon={<CloseOutlined aria-hidden />} aria-label={`Remove ${file.name}`} disabled={busy || liveImages.includes(file.name)} onClick={() => setFiles(previous => previous.filter((_, i) => i !== index))} /></li>)}</ul>}
      </div>
      <footer>
        <div id={`${fieldId}-formatting`} ref={setFormattingContainer} className="inbox-compose-formatting" hidden={!formattingOpen} />
        <div className="inbox-compose-actions">
          <ComposerSend busy={busy} disabled={!!inbox.registry.error} />
          <Tooltip title={formattingOpen ? null : 'Formatting options'}><Button type="text" aria-label="Formatting options" aria-expanded={formattingOpen} aria-controls={`${fieldId}-formatting`} disabled={busy} onMouseDown={event => event.preventDefault()} onClick={() => setFormattingOpen(value => !value)}>Aa</Button></Tooltip>
          <input ref={fileInput} hidden type="file" multiple disabled={busy} aria-label="Job attachments" onChange={event => {
            addFiles(Array.from(event.currentTarget.files ?? []));
            event.currentTarget.value = '';
          }} />
          <Tooltip title="Attach files"><Button type="text" icon={<PaperClipOutlined aria-hidden />} aria-label="Attach files" disabled={busy} onClick={() => fileInput.current?.click()} /></Tooltip>
          <Tooltip title={recipient ? 'Job settings' : 'Choose a recipient to edit job settings'}><Button type="text" icon={<SettingOutlined aria-hidden />} aria-label="Job settings" aria-haspopup="dialog" disabled={busy || !recipient} onClick={() => setSettingsOpen(true)}>{settingsCount || null}</Button></Tooltip>
          <Tooltip title="Discard draft"><Button className="inbox-compose-discard" type="text" icon={<DeleteOutlined aria-hidden />} aria-label="Discard draft" disabled={busy} onClick={() => { if (onRemove) remove(); else { reset(); onClose(); } }} /></Tooltip>
        </div>
      </footer>
      {settingsOpen && recipient && <JobSettingsEditor key={recipient} config={config} onCancel={() => setSettingsOpen(false)} onApply={values => {
        setSettings(previous => {
          const next = new Map(previous);
          if (Object.keys(values).length) next.set(recipient, values);
          else next.delete(recipient);
          return next;
        });
        setSettingsOpen(false);
      }} />}
    </form>}
  </ComposerWindow></ConfigProvider>;
}
