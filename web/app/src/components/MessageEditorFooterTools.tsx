import type { ReactNode, Ref } from 'react';

export default function MessageEditorFooterTools({ attach, controlsRef, settings }: {
  attach?: ReactNode;
  controlsRef?: Ref<HTMLDivElement>;
  settings?: ReactNode;
}) {
  const editorControls = controlsRef && <div className="message-editor-footer-slot" ref={controlsRef} />;
  if (!attach && !settings) return editorControls ?? null;

  return <div className="message-editor-footer-tools">
    {attach}
    {editorControls}
    {settings}
  </div>;
}
