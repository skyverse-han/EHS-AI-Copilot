import React from 'react';

interface DragOverlayProps {
  show: boolean;
}

const DragOverlay: React.FC<DragOverlayProps> = ({ show }) => {
  if (!show) return null;
  return (
    <div className="mb-2 p-6 border-2 border-dashed border-accent-primary/60 rounded-2xl text-center text-accent-primary text-sm bg-accent-primary/5">
      拖拽 PDF/Word 文件到此处上传
    </div>
  );
};

export default DragOverlay;
