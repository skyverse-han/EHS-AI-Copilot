import { translate } from '@/i18n/translate';
import React, { useRef } from 'react';
import { useDocumentImportStore } from '../store/documentImportStore';
import DragOverlay from './leftpanel/DragOverlay';
import { useFileDrop } from './leftpanel/useFileDrop';

const EmptyState: React.FC = () => {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const submitFiles = useDocumentImportStore(state => state.submitFiles);
  const setWorkspaceOpen = useDocumentImportStore(state => state.setWorkspaceOpen);

  const acceptFiles = async (files: File[]) => {
    if (!files.length) return;
    setWorkspaceOpen(true);
    await submitFiles(files);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const handleFileUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    await acceptFiles(Array.from(event.target.files || []));
  };

  const { isDragging, dropHandlers } = useFileDrop(acceptFiles);

  return (
    <div
      className="relative h-full overflow-y-auto flex"
      {...dropHandlers}
    >
      <div className="m-auto max-w-md p-5 text-center sm:p-10">
        <div className="w-20 h-20 mx-auto mb-6 rounded-2xl flex items-center justify-center" style={{ background: 'var(--brand-gradient)', opacity: 0.15 }}>
          <svg className="w-10 h-10" style={{ color: 'var(--accent-primary)' }} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
            <path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z"/><polyline points="14,2 14,8 20,8"/>
            <line x1="12" y1="18" x2="12" y2="12"/><polyline points="9,15 12,12 15,15"/>
          </svg>
        </div>
        <h3 className="text-base font-semibold text-text-heading mb-2">{translate("上传法规文件开始合规体检")}</h3>
        <p className="text-sm text-text-muted mb-8 leading-relaxed">{translate("支持 PDF 和 Word 格式；解析结果会先进入人工核对，不会直接写入法规库。")}</p>
        <div className="flex flex-wrap justify-center gap-2">
        <button type="button" onClick={() => fileInputRef.current?.click()} className="motion-control inline-flex items-center gap-2 px-4 py-3 rounded-xl text-sm font-medium text-white shadow-sm" style={{ background: 'var(--brand-gradient)' }}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4"/><polyline points="17,8 12,3 7,8"/><line x1="12" y1="3" x2="12" y2="15"/>
          </svg>
          {translate("选择文件上传")}
        </button>
        <input ref={fileInputRef} type="file" accept=".pdf,.docx" multiple onChange={handleFileUpload} className="hidden" />
        <button onClick={() => setWorkspaceOpen(true)} className="motion-control px-4 py-3 rounded-xl text-sm border border-border text-text-secondary hover:text-text-primary hover:bg-bg-hover">
          {translate("查看导入任务")}
        </button>
        </div>
        <p className="mt-5 text-xs text-text-muted">{translate("也可以将文件拖拽到此处")}</p>
      </div>
      <DragOverlay show={isDragging} />
    </div>
  );
};

export default EmptyState;
