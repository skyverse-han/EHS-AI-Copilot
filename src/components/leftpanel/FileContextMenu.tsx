import React from 'react';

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
  if (!menu) return null;

  return (
    <>
      <div className="fixed inset-0 z-40" onClick={onClose} />
      <div
        className="fixed z-50 bg-bg-darkest border border-border rounded-xl shadow-claude-lg py-1.5 min-w-[170px]"
        style={{ left: menu.x, top: menu.y }}
      >
        <button
          onClick={() => onOpen(menu.fileId)}
          className="w-full text-left px-3 py-2 text-[13px] text-text-primary hover:bg-bg-hover transition-colors"
        >
          打开
        </button>
        <button
          onClick={() => onEdit(menu.fileId)}
          className="w-full text-left px-3 py-2 text-[13px] text-text-primary hover:bg-bg-hover transition-colors"
        >
          编辑信息
        </button>
        <button
          onClick={() => onGenerateReport(menu.fileId)}
          className="w-full text-left px-3 py-2 text-[13px] text-text-primary hover:bg-bg-hover transition-colors"
        >
          生成合规报告
        </button>
        <button
          onClick={() => onExportMarkdown(menu.fileId)}
          className="w-full text-left px-3 py-2 text-[13px] text-text-primary hover:bg-bg-hover transition-colors"
        >
          导出 Markdown
        </button>
        <div className="border-t border-border my-1" />
        <button
          onClick={() => onDelete(menu.fileId)}
          className="w-full text-left px-3 py-2 text-[13px] text-danger hover:bg-danger/10 transition-colors"
        >
          删除
        </button>
      </div>
    </>
  );
};

export default FileContextMenu;
