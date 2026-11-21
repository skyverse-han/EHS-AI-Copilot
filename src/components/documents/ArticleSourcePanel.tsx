import React, { useEffect, useState } from 'react';
import type { RegulationArticle } from '../../types';
import type { DocumentOriginal, ParsedDocumentCheckpoint } from '../../contracts/documents';
import { PARSED_DOCUMENT_CHECKPOINT_STAGE, parsedDocumentCheckpointSchema } from '../../contracts/documents';
import { captureCompanySession, getCompanyScopedAPI, isCompanySessionCurrent, StaleCompanySessionError } from '../../renderer/api/companySession';
import DocumentSourcePreview from './DocumentSourcePreview';

const ArticleSourcePanel: React.FC<{ article: RegulationArticle }> = ({ article }) => {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [original, setOriginal] = useState<DocumentOriginal | null>(null);
  const [checkpoint, setCheckpoint] = useState<ParsedDocumentCheckpoint | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open || original) return;
    const token = captureCompanySession();
    let mounted = true;
    setLoading(true);
    setError(null);
    (async () => {
      try {
        const api = getCompanyScopedAPI(window.electronAPI, token);
        const source = await api.getDocumentOriginal({ kind: 'regulation', id: article.regulationFileId });
        if (!mounted || !isCompanySessionCurrent(token)) return;
        setOriginal(source.data);
        const details = await api.getDocumentImport(source.data.jobId);
        if (!mounted || !isCompanySessionCurrent(token)) return;
        const savedCheckpoint = details.data?.checkpoints?.find(item => item.stage === PARSED_DOCUMENT_CHECKPOINT_STAGE && item.completed);
        const parsed = savedCheckpoint ? parsedDocumentCheckpointSchema.safeParse(savedCheckpoint.value) : null;
        setCheckpoint(parsed?.success ? parsed.data : null);
      } catch (cause) {
        if (!mounted || cause instanceof StaleCompanySessionError || !isCompanySessionCurrent(token)) return;
        setError(cause instanceof Error ? cause.message : '原文来源不可用');
      } finally {
        if (mounted && isCompanySessionCurrent(token)) setLoading(false);
      }
    })();
    return () => { mounted = false; };
  }, [open, original, article.regulationFileId]);

  return (
    <section className="px-4 pt-3">
      <button onClick={() => setOpen(value => !value)} className="text-xs text-accent-primary hover:underline">
        {open ? '收起原文来源' : article.sourceAnchor ? '查看原文来源' : '查看原文（未保存条款定位）'}
      </button>
      {open && (
        <div className="mt-2">
          {loading && <p className="py-4 text-center text-xs text-text-muted">正在读取法规原文…</p>}
          {error && <p role="alert" className="py-3 text-xs text-warning">{error}</p>}
          {!loading && !error && <DocumentSourcePreview original={original} checkpoint={checkpoint} anchor={article.sourceAnchor} />}
        </div>
      )}
    </section>
  );
};

export default ArticleSourcePanel;
