import type { DragEventHandler } from 'react';

export function fileDropHandlers(addFiles: (files: File[]) => void, enabled: boolean): {
  onDragOverCapture: DragEventHandler<HTMLElement>;
  onDropCapture: DragEventHandler<HTMLElement>;
} {
  return {
    onDragOverCapture(event) {
      if (!event.dataTransfer.types.includes('Files')) return;
      event.preventDefault();
      event.stopPropagation();
      event.dataTransfer.dropEffect = enabled ? 'copy' : 'none';
    },
    onDropCapture(event) {
      if (!event.dataTransfer.types.includes('Files')) return;
      event.preventDefault();
      event.stopPropagation();
      if (enabled && event.dataTransfer.files.length) addFiles(Array.from(event.dataTransfer.files));
    },
  };
}
