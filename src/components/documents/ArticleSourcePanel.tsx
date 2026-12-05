import { translate } from '@/i18n/translate';
import React, { useEffect, useState } from 'react';
import type { RegulationArticle } from '../../types';
import type { DocumentOriginal, ParsedDocumentCheckpoint } from '../../contracts/documents';
import { PARSED_DOCUMENT_CHECKPOINT_STAGE, parsedDocumentCheckpointSchema } from '../../contracts/documents';
import { captureCompanySession, getCompanyScopedAPI, isCompanySessionCurrent, StaleCompanySessionError } from '../../renderer/api/companySession';
import DocumentSourcePreview from './DocumentSourcePreview';
import { Presence } from '../ui/Presence';

type SourceData = {
  fileId: string;
  original: DocumentOriginal;
  checkpoint: ParsedDocumentCheckpoint | null;
};

const ArticleSourcePanel: React.FC<{ article: RegulationArticle }> = ({ article }) => {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [sourceData, setSourceData] = useState<SourceData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const fileId = article.regulationFileId;
  const source = sourceData?.fileId === fileId ? sourceData : null;

  useEffect(() => {
    if (!open || source) return;
    const token = captureCompanySession();
    let mounted = true;
    setLoading(true);
    setError(null);
    (async () => {
      try {
        const api = getCompanyScopedAPI(window.electronAPI, token);
        const original = await api.getDocumentOriginal({ kind: 'regulation', id: fileId });
        if (!mounted || !isCompanySessionCurrent(token)) return;
        const details = await api.getDocumentImport(original.data.jobId);
        if (!mounted || !isCompanySessionCurrent(token)) return;
        const savedCheckpoint = details.data?.checkpoints?.find(item => item.stage === PARSED_DOCUMENT_CHECKPOINT_STAGE && item.completed);
        const parsed = savedCheckpoint ? parsedDocumentCheckpointSchema.safeParse(savedCheckpoint.value) : null;
        setSourceData({ fileId, original: original.data, checkpoint: parsed?.success ? parsed.data : null });
      } catch (cause) {
        if (!mounted || cause instanceof StaleCompanySessionError || !isCompanySessionCurrent(token)) return;
        setError(cause instanceof Error ? cause.message : translate('原文来源不可用'));
      } finally {
        if (mounted && isCompanySessionCurrent(token)) setLoading(false);
      }
    })();
    return () => { mounted = false; };
  }, [open, source, fileId]);

  return (
    <section className="px-4 pt-3">
      <button aria-expanded={open} onClick={() => setOpen(value => !value)} className="text-xs text-accent-primary hover:underline">
        {open ? translate('收起原文来源') : article.sourceAnchor ? translate('查看原文来源') : translate('查看原文（未保存条款定位）')}
      </button>
      <Presence show={open} className="mt-2">
        {(loading || (!source && !error)) && <p role="status" className="motion-feedback py-4 text-center text-xs text-text-muted">{translate("正在读取法规原文…")}</p>}
        {error && !loading && <p role="alert" className="motion-feedback py-3 text-xs text-warning">{error}</p>}
        {!loading && source && <div className="motion-content"><DocumentSourcePreview original={source.original} checkpoint={source.checkpoint} anchor={article.sourceAnchor} /></div>}
      </Presence>
    </section>
  );
};

export default ArticleSourcePanel;
