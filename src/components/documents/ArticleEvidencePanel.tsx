import { translate } from '@/i18n/translate';
import React, { useEffect, useRef, useState } from 'react';
import { toast } from '../ui';
import { StaleDocumentRequestError, useDocumentImportStore } from '../../store/documentImportStore';
import { captureCompanySession, isCompanySessionCurrent, StaleCompanySessionError } from '../../renderer/api/companySession';

const safeDownloadName = (name: string) => name.replace(/[\\/:*?"<>|]/g, '_');
const formatBytes = (size: number) => size < 1024 * 1024 ? `${(size / 1024).toFixed(1)} KB` : `${(size / 1024 / 1024).toFixed(2)} MB`;

const ArticleEvidencePanel: React.FC<{ articleId: string }> = ({ articleId }) => {
  const fileRef = useRef<HTMLInputElement>(null);
  const articleIdRef = useRef(articleId);
  articleIdRef.current = articleId;
  const evidence = useDocumentImportStore(state => state.evidenceArticleId === articleId
    ? state.evidence.filter(item => item.articleId === articleId)
    : []);
  const error = useDocumentImportStore(state => state.error);
  const loadEvidence = useDocumentImportStore(state => state.loadEvidence);
  const addEvidence = useDocumentImportStore(state => state.addEvidence);
  const readEvidence = useDocumentImportStore(state => state.readEvidence);
  const deleteEvidence = useDocumentImportStore(state => state.deleteEvidence);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => { void loadEvidence(articleId); }, [articleId, loadEvidence]);

  const handleAdd = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    if (!file.size || file.size > 100 * 1024 * 1024) {
      toast('证据文件需大于 0 且不超过 100 MB', 'error');
      event.target.value = '';
      return;
    }
    const token = captureCompanySession();
    setBusy(true);
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (!isCompanySessionCurrent(token)) return;
      await addEvidence({ articleId, fileName: file.name, bytes, mimeType: file.type || undefined, note: note.trim() || undefined });
      if (!isCompanySessionCurrent(token)
        || articleIdRef.current !== articleId
        || useDocumentImportStore.getState().evidenceArticleId !== articleId) return;
      setNote('');
      toast('证据附件已保存', 'success');
    } catch (cause) {
      if (cause instanceof StaleCompanySessionError || cause instanceof StaleDocumentRequestError || !isCompanySessionCurrent(token) || articleIdRef.current !== articleId) return;
      toast(`保存证据失败：${cause instanceof Error ? cause.message : '未知错误'}`, 'error');
    } finally {
      if (isCompanySessionCurrent(token)) setBusy(false);
      if (event.target) event.target.value = '';
    }
  };

  const handleDownload = async (id: string, fileName: string, mimeType: string | null) => {
    const token = captureCompanySession();
    try {
      const result = await readEvidence(articleId, id);
      if (!isCompanySessionCurrent(token) || articleIdRef.current !== articleId) return;
      const bytes = new Uint8Array(result.bytes.byteLength);
      bytes.set(result.bytes);
      const url = URL.createObjectURL(new Blob([bytes.buffer], { type: mimeType || 'application/octet-stream' }));
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = safeDownloadName(fileName);
      anchor.click();
      URL.revokeObjectURL(url);
    } catch (cause) {
      if (cause instanceof StaleCompanySessionError || cause instanceof StaleDocumentRequestError || !isCompanySessionCurrent(token) || articleIdRef.current !== articleId) return;
      toast(`读取证据失败：${cause instanceof Error ? cause.message : '未知错误'}`, 'error');
    }
  };

  const handleDelete = async (id: string) => {
    const token = captureCompanySession();
    try {
      await deleteEvidence(articleId, id);
      if (isCompanySessionCurrent(token)
        && articleIdRef.current === articleId
        && useDocumentImportStore.getState().evidenceArticleId === articleId) toast('证据附件已删除', 'success');
    } catch (cause) {
      if (cause instanceof StaleCompanySessionError || cause instanceof StaleDocumentRequestError || !isCompanySessionCurrent(token) || articleIdRef.current !== articleId) return;
      toast(`删除证据失败：${cause instanceof Error ? cause.message : '未知错误'}`, 'error');
    }
  };

  return (
    <section className="mt-4 rounded-xl border border-border bg-bg-darkest/60 p-3" aria-label="条款证据附件">
      <div className="flex items-center justify-between gap-3 mb-2">
        <div>
          <h4 className="text-xs font-semibold text-text-primary">{translate("企业证据")}</h4>
          <p className="text-[10px] text-text-muted">{translate("附件只作为人工核对材料保存，不会自动改变合规状态。")}</p>
        </div>
        <button type="button" onClick={() => fileRef.current?.click()} disabled={busy} className="px-2.5 py-1.5 rounded-lg bg-accent-primary/15 text-accent-primary text-[11px] disabled:opacity-50">
          {busy ? '保存中…' : '添加附件'}
        </button>
        <input ref={fileRef} type="file" className="hidden" onChange={handleAdd} />
      </div>
      <div className="flex gap-2 mb-3">
        <input value={note} onChange={event => setNote(event.target.value)} maxLength={4000} placeholder="附件备注（可选）" className="flex-1 min-w-0 px-2.5 py-1.5 rounded-lg bg-bg-dark border border-border text-xs text-text-primary" />
      </div>
      {error && <p role="alert" className="mb-2 text-[11px] text-danger">{error}</p>}
      {evidence.length === 0 ? <p className="text-[11px] text-text-muted py-2">{translate("暂无证据附件")}</p> : (
        <ul className="space-y-2">
          {evidence.map(item => (
            <li key={item.id} className="flex items-start gap-3 rounded-lg border border-border/70 bg-bg-card/50 p-2">
              <div className="min-w-0 flex-1">
                <div className="text-xs text-text-primary truncate" title={item.fileName}>{item.fileName}</div>
                <div className="mt-1 text-[10px] text-text-muted">{formatBytes(item.byteSize)} · {new Date(item.createdAt).toLocaleString()}</div>
                <div className="text-[10px] font-mono text-text-muted truncate">SHA-256 {item.sha256}</div>
                {item.note && <p className="mt-1 text-[11px] text-text-secondary break-words">{item.note}</p>}
              </div>
              <button type="button" onClick={() => void handleDownload(item.id, item.fileName, item.mimeType)} className="text-[10px] text-accent-primary hover:underline">{translate("下载")}</button>
              <button type="button" onClick={() => void handleDelete(item.id)} className="text-[10px] text-danger hover:underline">{translate("删除")}</button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
};

export default ArticleEvidencePanel;
