import { translate } from '@/i18n/translate';
import React from 'react';
import { Presence } from '../ui/Presence';

interface DragOverlayProps {
  show: boolean;
}

const DragOverlay: React.FC<DragOverlayProps> = ({ show }) => {
  return (
    <Presence show={show} aria-hidden="true" className="pointer-events-none absolute inset-2 z-30 flex items-center justify-center rounded-2xl border-2 border-dashed border-accent-primary/70 bg-bg-darkest/90 p-6 text-center text-sm font-medium text-accent-primary">
      {translate("松开以导入 PDF 或 DOCX")}
    </Presence>
  );
};

export default DragOverlay;
