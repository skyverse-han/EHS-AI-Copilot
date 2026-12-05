import { translate } from '@/i18n/translate';
import React from 'react';
import { RegulationFile } from '@/types';
import { LoadingSpinner } from '@/components/ui';
import RegulationFileCard from './RegulationFileCard';
import { Presence } from '../ui/Presence';

interface RegulationListProps {
  files: RegulationFile[];
  currentFile: RegulationFile | null;
  selectedFileIds: Set<string>;
  isTabOpen: (id: string) => string | null;
  isLoading: boolean;
  onFileClick: (file: RegulationFile) => void;
  onContextMenu: (e: React.MouseEvent, fileId: string) => void;
  onToggleSelect: (id: string, e: React.MouseEvent) => void;
  onToggleSelectAll: () => void;
  onBatchDelete: () => void;
  onBatchReport: () => void;
}

const RegulationList: React.FC<RegulationListProps> = ({
  files,
  currentFile,
  selectedFileIds,
  isTabOpen,
  isLoading,
  onFileClick,
  onContextMenu,
  onToggleSelect,
  onToggleSelectAll,
  onBatchDelete,
  onBatchReport,
}) => {
  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-12">
        <LoadingSpinner size="md" text={translate('加载法规文件...')} />
      </div>
    );
  }

  if (files.length === 0) {
    return (
      <div className="motion-feedback text-center text-text-muted py-12">
        <div className="mb-3 opacity-40">
          <svg className="w-12 h-12 mx-auto" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.2">
            <path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z"/><polyline points="14,2 14,8 20,8"/>
          </svg>
        </div>
        <p className="text-sm font-medium">{translate("暂无法规文件")}</p>
        <p className="text-xs mt-1.5 text-text-muted">{translate("上传 PDF/Word 开始合规体检")}</p>
      </div>
    );
  }

  return (
    <>
      {/* 批量操作栏 */}
      {files.length > 0 && (
        <div className={`flex flex-wrap items-center gap-2 px-2 py-1.5 mb-1 rounded-lg border text-xs transition-colors ${
          selectedFileIds.size > 0 ? 'bg-accent-primary/10 border-accent-primary/20' : 'border-transparent'
        }`}>
          <label className="flex items-center gap-1.5 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={selectedFileIds.size > 0 && selectedFileIds.size === files.length}
              ref={el => { if (el) el.indeterminate = selectedFileIds.size > 0 && selectedFileIds.size < files.length; }}
              onChange={onToggleSelectAll}
              className="w-3.5 h-3.5 rounded border-border text-accent-primary focus:ring-accent-primary/50 cursor-pointer"
            />
            <span className="text-text-muted">
              {selectedFileIds.size > 0 ? <>{translate("已选")} <span key={selectedFileIds.size} className="motion-number">{selectedFileIds.size}</span> {translate("项")}</> : translate('全选')}
            </span>
          </label>
          <Presence show={selectedFileIds.size > 0} className="flex items-center gap-1 ml-auto">
              <button
                onClick={onBatchReport}
                className="px-2 py-1 rounded-md bg-accent-primary/10 text-accent-primary hover:bg-accent-primary/20 transition-colors"
              >
                {translate("生成报告")}
              </button>
              <button
                onClick={onBatchDelete}
                className="px-2 py-1 rounded-md bg-danger/10 text-danger hover:bg-danger/20 transition-colors"
              >
                {translate("批量删除")}
              </button>
          </Presence>
        </div>
      )}

      {files.map(file => (
        <RegulationFileCard
          key={file.id}
          file={file}
          isSelected={selectedFileIds.has(file.id)}
          isActive={currentFile?.id === file.id}
          isOpen={isTabOpen(file.id)}
          onClick={() => onFileClick(file)}
          onContextMenu={(e) => onContextMenu(e, file.id)}
          onToggleSelect={(e) => onToggleSelect(file.id, e)}
        />
      ))}
    </>
  );
};

export default RegulationList;
