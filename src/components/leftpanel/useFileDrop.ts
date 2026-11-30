import { useRef, useState } from 'react';
import type { DragEvent } from 'react';

export function useFileDrop(onFiles: (files: File[]) => unknown) {
  const [isDragging, setIsDragging] = useState(false);
  const dragDepth = useRef(0);
  const hasFiles = (event: DragEvent) => event.dataTransfer.types.includes('Files');

  return {
    isDragging,
    dropHandlers: {
      onDragEnter(event: DragEvent) {
        if (!hasFiles(event)) return;
        event.preventDefault();
        dragDepth.current += 1;
        if (dragDepth.current === 1) setIsDragging(true);
      },
      onDragOver(event: DragEvent) {
        if (!hasFiles(event)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'copy';
      },
      onDragLeave() {
        if (dragDepth.current === 0) return;
        dragDepth.current -= 1;
        if (dragDepth.current === 0) setIsDragging(false);
      },
      onDrop(event: DragEvent) {
        const files = Array.from(event.dataTransfer.files);
        if (!hasFiles(event) && files.length === 0) return;
        event.preventDefault();
        dragDepth.current = 0;
        setIsDragging(false);
        if (files.length) void onFiles(files);
      },
    },
  };
}
