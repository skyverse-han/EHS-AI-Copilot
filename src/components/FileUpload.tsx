import { translate } from '@/i18n/translate';
import React, { useRef } from 'react';
import { useDocumentImportStore } from '../store/documentImportStore';

const FileUpload: React.FC = () => {
  const inputRef = useRef<HTMLInputElement>(null);
  const submitFiles = useDocumentImportStore(state => state.submitFiles);
  const setWorkspaceOpen = useDocumentImportStore(state => state.setWorkspaceOpen);

  const handleFileUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files || []);
    if (!files.length) return;
    setWorkspaceOpen(true);
    await submitFiles(files);
    if (inputRef.current) inputRef.current.value = '';
  };

  return (
    <section className="rounded-2xl border border-border bg-bg-card p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-text-heading">{translate("法规导入任务")}</h3>
          <p className="mt-1 text-xs text-text-muted">{translate("上传后先解析并进入人工核对，确认前不会写入法规库。")}</p>
        </div>
        <button type="button" onClick={() => inputRef.current?.click()} className="motion-control px-4 py-2 rounded-xl text-xs font-medium text-white" style={{ background: 'var(--brand-gradient)' }}>
          {translate("选择 PDF / DOCX")}
        </button>
        <input ref={inputRef} type="file" accept=".pdf,.docx" multiple onChange={handleFileUpload} className="hidden" />
        <button onClick={() => setWorkspaceOpen(true)} className="px-3 py-2 rounded-xl border border-border text-xs text-text-secondary hover:bg-bg-hover">{translate("打开任务中心")}</button>
      </div>
    </section>
  );
};

export default FileUpload;
