import { translate } from '@/i18n/translate';
import React from 'react';
import { LoadingSpinner } from '@/components/ui';
import { Presence } from '../ui/Presence';
import type { UploadProgress } from '@/hooks/useFileUpload';

interface RegulationToolbarProps {
  isUploading: boolean;
  uploadProgress: UploadProgress[];
  fileInputRef: React.RefObject<HTMLInputElement>;
  onFileSelect: (files: FileList | null) => void;
  isImporting: boolean;
  importResult: any;
  showImportResult: boolean;
  setShowImportResult: (v: boolean) => void;
  onImport: () => Promise<void>;
  onDownloadTemplate: () => Promise<void>;
  exporting: string | null;
  onExportInventory: () => Promise<void>;
  onExportFileClauses: () => Promise<void>;
  regulationFilesCount: number;
}

const RegulationToolbar: React.FC<RegulationToolbarProps> = ({
  isUploading,
  uploadProgress,
  fileInputRef,
  onFileSelect,
  isImporting,
  importResult,
  showImportResult,
  setShowImportResult,
  onImport,
  onDownloadTemplate,
  exporting,
  onExportInventory,
  onExportFileClauses,
  regulationFilesCount,
}) => {
  return (
    <>
      <button type="button" disabled={isUploading} onClick={() => fileInputRef.current?.click()} className={`motion-control flex items-center justify-center gap-1.5 w-full px-3 py-2 rounded-xl border text-sm font-medium group ${
        isUploading
          ? 'border-accent-primary/40 bg-accent-primary/5 text-accent-primary'
          : 'border-border text-text-secondary hover:bg-bg-hover hover:text-text-primary hover:border-accent-primary/40'
      }`}>
        {isUploading ? (
          <LoadingSpinner size="sm" />
        ) : (
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="transition-colors group-hover:text-accent-primary">
            <line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>
          </svg>
        )}
        {isUploading ? translate('上传中...') : translate('上传法规文件')}
      </button>
      <input
          ref={fileInputRef}
          type="file"
          accept=".pdf,.docx"
          multiple
          onChange={(e) => onFileSelect(e.target.files)}
          disabled={isUploading}
          className="hidden"
      />

      {/* 上传进度显示 */}
      {uploadProgress.length > 0 && (
        <div className="space-y-1.5">
          {uploadProgress.map(p => (
            <div key={p.jobId} className="bg-bg-dark rounded-lg p-2 border border-border">
              <div className="flex items-center justify-between text-xs mb-1">
                <span className="text-text-primary truncate flex-1">{p.fileName}</span>
                <span key={p.status} className={`motion-feedback ml-2 min-w-0 truncate ${p.status === 'error' ? 'text-danger' : 'text-text-muted'}`}>
                  {p.status === 'queued' && translate('排队中')}
                  {p.status === 'parsing' && (p.stage || translate('解析中'))}
                  {p.status === 'needs_review' && translate('待核对')}
                  {p.status === 'done' && translate('完成')}
                  {p.status === 'error' && translate('失败')}
                  {p.status === 'cancelled' && translate('已取消')}
                </span>
                <span key={p.progress} className="motion-number ml-2 shrink-0 text-text-muted">{p.progress}%</span>
              </div>
              <div className="h-1 bg-bg-darkest rounded-full overflow-hidden" role="progressbar" aria-label={translate(`${p.fileName} 导入进度`)} aria-valuenow={p.progress}>
                <div
                  className={`motion-meter h-full rounded-full ${
                    p.status === 'error' ? 'bg-danger' : p.status === 'needs_review' ? 'bg-warning' : 'bg-accent-primary'
                  }`}
                  style={{ transform: `scaleX(${p.progress / 100})` }}
                />
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Excel 导入 */}
      <div className="flex gap-1.5">
        <button
          onClick={onImport}
          disabled={isImporting}
          className="flex-1 flex items-center justify-center gap-1 px-2 py-1.5 rounded-lg border border-border text-xs text-text-secondary hover:bg-bg-hover hover:text-text-primary hover:border-accent-primary/40 transition-all disabled:opacity-40 disabled:cursor-not-allowed"
          title={translate("从 Excel 导入法规数据")}
        >
          {isImporting ? (
            <LoadingSpinner size="sm" />
          ) : (
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4"/><polyline points="17,8 12,3 7,8"/><line x1="12" y1="3" x2="12" y2="15"/>
            </svg>
          )}
          {isImporting ? translate('导入中...') : translate('导入 Excel')}
        </button>
        <button
          onClick={onDownloadTemplate}
          className="flex items-center justify-center gap-1 px-2 py-1.5 rounded-lg border border-border text-xs text-text-secondary hover:bg-bg-hover hover:text-text-primary hover:border-accent-primary/40 transition-all"
          title={translate("下载导入模板")}
        >
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4"/><polyline points="7,10 12,15 17,10"/><line x1="12" y1="15" x2="12" y2="3"/>
          </svg>
          {translate("模板")}
        </button>
      </div>

      {/* 导入结果 */}
      <Presence show={showImportResult && Boolean(importResult)} className="bg-bg-dark rounded-lg p-2.5 border border-border text-xs space-y-1">
        {importResult && <>
          <div className="flex items-center justify-between">
            <span className="font-medium text-text-primary">{translate("导入结果")}</span>
            <button onClick={() => setShowImportResult(false)} aria-label={translate("关闭导入结果")} className="text-text-muted hover:text-text-primary">✕</button>
          </div>
          <div className="text-text-secondary">
            {translate("成功")} <span className="motion-number text-success">{importResult.successCount}</span> ·
            跳过 <span className="motion-number text-warning">{importResult.skipCount}</span> ·
            失败 <span className="motion-number text-danger">{importResult.failCount}</span>
          </div>
          {importResult.errors?.length > 0 && (
            <div className="max-h-24 overflow-y-auto text-danger space-y-0.5">
              {importResult.errors.slice(0, 10).map((err: any, i: number) => (
                <div key={i}>{translate("行")} {err.row}: {err.field} - {err.message}</div>
              ))}
              {importResult.errors.length > 10 && <div>{translate("...共")} {importResult.errors.length} {translate("个错误")}</div>}
            </div>
          )}
          {importResult.regulations?.filter((r: any) => r.skipped).length > 0 && (
            <div className="text-warning">
              跳过: {importResult.regulations.filter((r: any) => r.skipped).map((r: any) => r.regulationName).join(', ')}
            </div>
          )}
        </>}
      </Presence>

      {/* 导出按钮 */}
      <div className="flex gap-1.5">
        <button
          onClick={onExportInventory}
          disabled={regulationFilesCount === 0 || exporting !== null}
          className="flex-1 flex items-center justify-center gap-1 px-2 py-1.5 rounded-lg border border-border text-xs text-text-secondary hover:bg-bg-hover hover:text-text-primary hover:border-accent-primary/40 transition-all disabled:opacity-40 disabled:cursor-not-allowed"
          title={translate("导出法规清单 Excel")}
        >
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/><polyline points="10 9 9 9 8 9"/>
          </svg>
          {exporting === 'inventory' ? translate('导出中...') : translate('法规清单')}
        </button>
        <button
          onClick={onExportFileClauses}
          disabled={regulationFilesCount === 0 || exporting !== null}
          className="flex-1 flex items-center justify-center gap-1 px-2 py-1.5 rounded-lg border border-border text-xs text-text-secondary hover:bg-bg-hover hover:text-text-primary hover:border-accent-primary/40 transition-all disabled:opacity-40 disabled:cursor-not-allowed"
          title={translate("导出所有法规及条款 Excel")}
        >
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/><line x1="10" y1="9" x2="8" y2="9"/><line x1="16" y1="9" x2="12" y2="9"/>
          </svg>
          {exporting === 'clauses' ? translate('导出中...') : translate('法规条款')}
        </button>
      </div>
    </>
  );
};

export default RegulationToolbar;
