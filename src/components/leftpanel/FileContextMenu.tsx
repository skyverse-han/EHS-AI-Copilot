import { translate } from '@/i18n/translate';
import React, { useLayoutEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { Presence } from '../ui/Presence';

interface ContextMenuState {
  x: number;
  y: number;
  fileId: string;
}

interface FileContextMenuProps {
  menu: ContextMenuState | null;
  onOpen: (fileId: string) => void;
  onEdit: (fileId: string) => void;
  onGenerateReport: (fileId: string) => void;
  onExportMarkdown: (fileId: string) => void;
  onDelete: (fileId: string) => void;
  onClose: () => void;
}

const FileContextMenu: React.FC<FileContextMenuProps> = ({
  menu,
  onOpen,
  onEdit,
  onGenerateReport,
  onExportMarkdown,
  onDelete,
  onClose,
}) => {
  const firstAction = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (!menu) return;
    const trigger = document.activeElement;
    firstAction.current?.focus({ preventScroll: true });
    return () => {
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus({ preventScroll: true });
    };
  }, [menu?.fileId, menu?.x, menu?.y]);

  return createPortal(
    <Presence show={Boolean(menu)} className="fixed inset-0 z-50"
      onClick={event => { if (event.target === event.currentTarget) onClose(); }}
      onKeyDown={event => {
        if (event.key === 'Escape') { event.stopPropagation(); onClose(); }
      }}
    >
      {menu && <div
        aria-label={translate("法规操作")}
        className="absolute max-h-[calc(100dvh-1rem)] min-w-[170px] overflow-y-auto rounded-xl border border-border bg-bg-darkest py-1.5 shadow-claude-lg"
        style={{ left: Math.max(8, Math.min(menu.x, window.innerWidth - 178)), top: Math.max(8, Math.min(menu.y, window.innerHeight - 196)) }}
      >
        <button
          ref={firstAction}
          onClick={() => onOpen(menu.fileId)}
          className="w-full text-left px-3 py-2 text-[13px] text-text-primary hover:bg-bg-hover transition-colors"
        >
          {translate("打开")}
        </button>
        <button
          onClick={() => onEdit(menu.fileId)}
          className="w-full text-left px-3 py-2 text-[13px] text-text-primary hover:bg-bg-hover transition-colors"
        >
          {translate("编辑信息")}
        </button>
        <button
          onClick={() => onGenerateReport(menu.fileId)}
          className="w-full text-left px-3 py-2 text-[13px] text-text-primary hover:bg-bg-hover transition-colors"
        >
          {translate("生成合规报告")}
        </button>
        <button
          onClick={() => onExportMarkdown(menu.fileId)}
          className="w-full text-left px-3 py-2 text-[13px] text-text-primary hover:bg-bg-hover transition-colors"
        >
          {translate("导出 Markdown")}
        </button>
        <div className="border-t border-border my-1" />
        <button
          onClick={() => onDelete(menu.fileId)}
          className="w-full text-left px-3 py-2 text-[13px] text-danger hover:bg-danger/10 transition-colors"
        >
          {translate("删除")}
        </button>
      </div>}
    </Presence>,
    document.body,
  );
};

export default FileContextMenu;
