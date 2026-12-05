import { translate } from '@/i18n/translate';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { DocumentDraft, DraftClause, ImportJob, ParsedDocumentCheckpoint, ParsedDocumentTextBlock, SourceAnchor } from '../../contracts/documents';
import { PARSED_DOCUMENT_CHECKPOINT_STAGE, parsedDocumentCheckpointSchema } from '../../contracts/documents';
import { useDocumentImportStore } from '../../store/documentImportStore';
import DocumentSourcePreview from './DocumentSourcePreview';
import { toast } from '../ui';
import { ModalSurface } from '../ui/ModalSurface';
import { captureCompanySession, isCompanySessionCurrent, StaleCompanySessionError } from '../../renderer/api/companySession';
import { StaleDocumentRequestError } from '../../store/documentImportStore';

const emptyDraft = (job: ImportJob): DocumentDraft => ({
  metadata: { regulationName: job.fileName.replace(/\.(pdf|docx)$/i, ''), publishOrg: null, publishDate: null, effectiveDate: null },
  clauses: [],
  parserVersion: 'manual-review-v1',
  warnings: [translate('该任务没有已保存的解析草稿，请从原文添加条款并核对。')],
});

const newClause = (): DraftClause => ({ id: crypto.randomUUID(), articleNumber: '', title: '', content: '' });

const DocumentReview: React.FC<{ job: ImportJob; onBack: () => void }> = ({ job, onBack }) => {
  const selectedJob = useDocumentImportStore(state => state.selectedJob);
  const original = useDocumentImportStore(state => state.original);
  const error = useDocumentImportStore(state => state.error);
  const loadOriginal = useDocumentImportStore(state => state.loadOriginal);
  const saveDraft = useDocumentImportStore(state => state.saveDraft);
  const commitJob = useDocumentImportStore(state => state.commitJob);
  const committingJobIds = useDocumentImportStore(state => state.committingJobIds);
  const [draft, setDraft] = useState<DocumentDraft>(() => job.draft || emptyDraft(job));
  const [activeClauseId, setActiveClauseId] = useState<string | null>(job.draft?.clauses[0]?.id || null);
  const [selectedClauseIds, setSelectedClauseIds] = useState<Set<string>>(new Set());
  const [showCommitConfirm, setShowCommitConfirm] = useState(false);
  const [reviewView, setReviewView] = useState<'draft' | 'source'>('draft');
  const [saving, setSaving] = useState(false);
  const reviewIdentity = useRef(0);
  const saveRequest = useRef(0);

  const checkpoint = useMemo<ParsedDocumentCheckpoint | null>(() => {
    const record = (selectedJob?.id === job.id ? selectedJob : job).checkpoints?.find(item => item.stage === PARSED_DOCUMENT_CHECKPOINT_STAGE && item.completed);
    const parsed = record ? parsedDocumentCheckpointSchema.safeParse(record.value) : null;
    return parsed?.success ? parsed.data : null;
  }, [job, selectedJob]);
  const activeClause = draft.clauses.find(clause => clause.id === activeClauseId) || null;
  const isCommitting = committingJobIds.includes(job.id);

  useEffect(() => {
    const identity = ++reviewIdentity.current;
    saveRequest.current += 1;
    setDraft(job.draft || emptyDraft(job));
    setActiveClauseId(job.draft?.clauses[0]?.id || null);
    setSelectedClauseIds(new Set());
    void loadOriginal({ kind: 'job', id: job.id });
    return () => {
      if (reviewIdentity.current === identity) reviewIdentity.current += 1;
    };
  }, [job.id, job.attempt, loadOriginal]);

  const updateMetadata = (field: keyof DocumentDraft['metadata'], value: string) => {
    setDraft(current => ({
      ...current,
      metadata: { ...current.metadata, [field]: field === 'regulationName' ? value : value || null },
    }));
  };

  const updateClause = (id: string, patch: Partial<DraftClause>) => {
    setDraft(current => ({
      ...current,
      clauses: current.clauses.map(clause => clause.id === id
        ? { ...clause, ...patch, ...(Object.prototype.hasOwnProperty.call(patch, 'content') ? { sourceAnchor: undefined } : {}) }
        : clause),
      ...(Object.prototype.hasOwnProperty.call(patch, 'content')
        ? { warnings: Array.from(new Set([...(current.warnings || []), translate(`${current.clauses.find(clause => clause.id === id)?.articleNumber || '条款'} 内容已人工修改，原来源定位已清除。`)])) }
        : {}),
    }));
  };

  const addClause = () => {
    const clause = newClause();
    setDraft(current => ({
      ...current,
      clauses: [...current.clauses, clause],
      warnings: Array.from(new Set([...(current.warnings || []), translate('人工新增条款没有来源定位，需从左侧原文页/段中手动选择。')])),
    }));
    setActiveClauseId(clause.id);
  };

  const removeClause = (id: string) => {
    const remaining = draft.clauses.filter(clause => clause.id !== id);
    setDraft(current => ({ ...current, clauses: current.clauses.filter(clause => clause.id !== id) }));
    setSelectedClauseIds(current => { const next = new Set(current); next.delete(id); return next; });
    if (activeClauseId === id) setActiveClauseId(remaining[0]?.id || null);
  };

  const splitClause = (clause: DraftClause) => {
    const delimiter = '\n---\n';
    const index = clause.content.indexOf(delimiter);
    if (index < 0) {
      toast(translate('请先在要拆分的位置插入独立一行 ---，再选择拆分。'), 'info');
      return;
    }
    const firstContent = clause.content.slice(0, index).trim();
    const secondContent = clause.content.slice(index + delimiter.length).trim();
    if (!firstContent || !secondContent) {
      toast(translate('拆分标记两侧都需要有条款内容。'), 'error');
      return;
    }
    const second: DraftClause = { ...newClause(), articleNumber: '', content: secondContent };
    setDraft(current => ({
      ...current,
      clauses: current.clauses.flatMap(item => item.id === clause.id
        ? [{ ...item, content: firstContent, sourceAnchor: undefined }, second]
        : [item]),
      warnings: Array.from(new Set([...(current.warnings || []), translate('人工拆分的条款已清除来源定位，请重新核对定位。')])),
    }));
    setActiveClauseId(second.id);
  };

  const mergeSelected = () => {
    const selected = draft.clauses.filter(clause => selectedClauseIds.has(clause.id));
    if (selected.length < 2) return;
    const firstIndex = draft.clauses.findIndex(clause => clause.id === selected[0].id);
    const merged: DraftClause = {
      ...selected[0],
      title: selected.map(clause => clause.title).filter(Boolean).join(' / '),
      content: selected.map(clause => `${clause.articleNumber} ${clause.content}`).join('\n\n'),
      sourceAnchor: undefined,
    };
    const keep = selected[0].id;
    const remaining = draft.clauses.filter(clause => !selectedClauseIds.has(clause.id));
    remaining.splice(Math.min(firstIndex, remaining.length), 0, merged);
    setDraft(current => ({
      ...current,
      clauses: remaining,
      warnings: Array.from(new Set([...(current.warnings || []), translate('人工合并条款已清除来源定位，请重新核对定位。')])),
    }));
    setSelectedClauseIds(new Set());
    setActiveClauseId(keep);
  };

  const chooseSourceBlock = (block: ParsedDocumentTextBlock) => {
    if (!activeClause) {
      toast(translate('请先选择一条草稿条款，再指定来源页/段。'), 'info');
      return;
    }
    const anchor: SourceAnchor = block.kind === 'pdf'
      ? { kind: 'pdf', pageStart: block.page, pageEnd: block.page, textStart: block.textStart, textEnd: block.textEnd }
      : { kind: 'docx', paragraphStart: block.paragraph, paragraphEnd: block.paragraph, textStart: block.textStart, textEnd: block.textEnd };
    updateClause(activeClause.id, { sourceAnchor: anchor });
    toast(translate(`已将「${activeClause.articleNumber || '新条款'}」定位到原文页/段。`), 'success');
  };

  const handleSave = async () => {
    const session = captureCompanySession();
    const identity = reviewIdentity.current;
    const request = ++saveRequest.current;
    if (!isCompanySessionCurrent(session)) return;
    setSaving(true);
    try {
      await saveDraft(job.id, draft, job.attempt);
      const currentJob = useDocumentImportStore.getState().selectedJob;
      if (!isCompanySessionCurrent(session)
        || reviewIdentity.current !== identity
        || saveRequest.current !== request
        || currentJob?.id !== job.id
        || currentJob.attempt !== job.attempt) return;
      toast(translate('核对稿已保存，可稍后继续。'), 'success');
    } catch (cause) {
      if (cause instanceof StaleCompanySessionError || cause instanceof StaleDocumentRequestError || !isCompanySessionCurrent(session)
        || reviewIdentity.current !== identity || saveRequest.current !== request) return;
      // The store displays the persisted failure message; a rejected save never emits success.
    } finally {
      if (isCompanySessionCurrent(session) && reviewIdentity.current === identity && saveRequest.current === request) setSaving(false);
    }
  };

  const handleCommit = async () => {
    const session = captureCompanySession();
    const identity = reviewIdentity.current;
    const currentJob = useDocumentImportStore.getState().selectedJob;
    if (!isCompanySessionCurrent(session) || currentJob?.id !== job.id || currentJob.attempt !== job.attempt) return;
    setShowCommitConfirm(false);
    if (reviewIdentity.current !== identity || !isCompanySessionCurrent(session)) return;
    await commitJob(job.id, draft);
  };

  return (
    <div className="motion-content h-full min-h-0 flex flex-col">
      <header className="flex shrink-0 items-center justify-between gap-3 px-4 py-2 sm:py-3 border-b border-border bg-bg-card/50">
        <div className="min-w-0">
          <div className="text-sm font-semibold text-text-heading">{translate("核对法规草稿")}</div>
          <div className="text-xs text-text-muted truncate" title={job.fileName}>{job.fileName} · <span className="motion-number" key={draft.clauses.length}>{draft.clauses.length}</span> {translate("条待核对")}</div>
        </div>
        <button onClick={onBack} className="shrink-0 px-3 py-1.5 rounded-lg border border-border text-xs text-text-secondary hover:bg-bg-hover">{translate("返回任务")}</button>
      </header>

      {(error || draft.warnings?.length) && (
        <div className="motion-feedback px-4 py-2 border-b border-border bg-warning/5 max-h-16 overflow-y-auto">
          {error && <p role="alert" className="text-xs text-danger mb-1">{error}</p>}
          {draft.warnings?.map((warning, index) => <p key={`${index}-${warning}`} className="text-[11px] text-warning">{warning}</p>)}
        </div>
      )}

      <nav aria-label={translate("核对视图")} className="document-review-views shrink-0 gap-1 border-b border-border px-3 py-1">
        <button type="button" aria-pressed={reviewView === 'draft'} onClick={() => setReviewView('draft')} className="document-tab">{translate("核对稿")}</button>
        <button type="button" aria-pressed={reviewView === 'source'} onClick={() => setReviewView('source')} className="document-tab">{translate("原文来源")}</button>
      </nav>
      <div className="document-review-layout flex-1 min-h-0 gap-3 p-2 sm:p-3" data-view={reviewView}>
        <div className="document-review-source min-w-0 min-h-0 overflow-y-auto [&>section]:min-h-full">
          <DocumentSourcePreview original={original} checkpoint={checkpoint} anchor={activeClause?.sourceAnchor} onChooseBlock={chooseSourceBlock} />
        </div>
        <div className="document-review-draft min-w-0 min-h-0 overflow-y-auto rounded-xl border border-border bg-bg-darkest/50 p-3 space-y-4">
          <section className="space-y-2">
            <h3 className="text-xs font-semibold text-text-primary">{translate("法规信息")}</h3>
            <input value={draft.metadata.regulationName} onChange={event => updateMetadata('regulationName', event.target.value)} placeholder={translate("法规名称 *")} className="w-full px-3 py-2 rounded-lg bg-bg-dark border border-border text-xs text-text-primary" />
            <div className="grid grid-cols-2 gap-2">
              <input value={draft.metadata.publishOrg || ''} onChange={event => updateMetadata('publishOrg', event.target.value)} placeholder={translate("发布机构")} className="min-w-0 px-3 py-2 rounded-lg bg-bg-dark border border-border text-xs text-text-primary" />
              <input value={draft.metadata.publishDate || ''} onChange={event => updateMetadata('publishDate', event.target.value)} placeholder={translate("发布日期")} className="min-w-0 px-3 py-2 rounded-lg bg-bg-dark border border-border text-xs text-text-primary" />
              <input value={draft.metadata.effectiveDate || ''} onChange={event => updateMetadata('effectiveDate', event.target.value)} placeholder={translate("生效日期")} className="min-w-0 px-3 py-2 rounded-lg bg-bg-dark border border-border text-xs text-text-primary" />
              <input value={draft.metadata.sourceUrl || ''} onChange={event => updateMetadata('sourceUrl', event.target.value)} placeholder={translate("来源 URL")} className="min-w-0 px-3 py-2 rounded-lg bg-bg-dark border border-border text-xs text-text-primary" />
            </div>
          </section>

          <section>
            <div className="flex items-center justify-between gap-2 mb-2">
              <h3 className="text-xs font-semibold text-text-primary">{translate("条款核对")}</h3>
              <div className="flex gap-2">
                {selectedClauseIds.size >= 2 && <button onClick={mergeSelected} className="text-[11px] text-accent-primary hover:underline">{translate("合并所选")}</button>}
                <button onClick={addClause} className="text-[11px] text-accent-primary hover:underline">{translate("+ 人工新增")}</button>
              </div>
            </div>
            <div className="space-y-2">
              {draft.clauses.map((clause, index) => (
                <article key={clause.id} className={`rounded-xl border p-3 transition-colors ${activeClauseId === clause.id ? 'border-accent-primary/60 bg-accent-primary/5' : 'border-border bg-bg-dark/50'}`}>
                  <div className="flex flex-wrap items-center gap-2 mb-2">
                    <input type="checkbox" checked={selectedClauseIds.has(clause.id)} onChange={event => setSelectedClauseIds(current => { const next = new Set(current); event.target.checked ? next.add(clause.id) : next.delete(clause.id); return next; })} aria-label={translate(`选择第 ${index + 1} 条合并`)} />
                    <button aria-pressed={activeClauseId === clause.id} onClick={() => setActiveClauseId(clause.id)} className="text-[11px] text-text-muted">#{index + 1} {clause.sourceAnchor ? translate('· 有来源定位') : translate('· 未定位')}</button>
                    <button onClick={() => splitClause(clause)} className="ml-auto text-[10px] text-text-muted hover:text-text-primary">{translate("按 --- 拆分")}</button>
                    <button onClick={() => removeClause(clause.id)} className="text-[10px] text-danger hover:underline">{translate("删除")}</button>
                  </div>
                  <input value={clause.articleNumber} onFocus={() => setActiveClauseId(clause.id)} onChange={event => updateClause(clause.id, { articleNumber: event.target.value })} placeholder={translate("条款编号")} className="w-full px-2.5 py-1.5 mb-2 rounded-lg bg-bg-dark border border-border text-xs text-text-primary" />
                  <input value={clause.title || ''} onFocus={() => setActiveClauseId(clause.id)} onChange={event => updateClause(clause.id, { title: event.target.value })} placeholder={translate("标题（可选）")} className="w-full px-2.5 py-1.5 mb-2 rounded-lg bg-bg-dark border border-border text-xs text-text-primary" />
                  <textarea value={clause.content} onFocus={() => setActiveClauseId(clause.id)} onChange={event => updateClause(clause.id, { content: event.target.value })} rows={4} placeholder={translate("条款内容")} className="w-full px-2.5 py-2 rounded-lg bg-bg-dark border border-border text-xs leading-relaxed text-text-primary resize-y" />
                  {clause.sourceAnchor && <p className="mt-1 break-words text-[10px] text-text-muted">{clause.sourceAnchor.kind === 'pdf' ? translate(`PDF 第 ${clause.sourceAnchor.pageStart}${clause.sourceAnchor.pageEnd === clause.sourceAnchor.pageStart ? '' : `–${clause.sourceAnchor.pageEnd}`} 页`) : translate(`DOCX 提取段 ${clause.sourceAnchor.paragraphStart}${clause.sourceAnchor.paragraphEnd === clause.sourceAnchor.paragraphStart ? '' : `–${clause.sourceAnchor.paragraphEnd}`} 段`)} {translate('· 文本')} [{clause.sourceAnchor.textStart}, {clause.sourceAnchor.textEnd}]</p>}
                </article>
              ))}
              {!draft.clauses.length && <div className="p-6 rounded-xl border border-dashed border-border text-center text-xs text-text-muted">{translate("尚无条款。可手动新增，再从左侧原文中指定来源。")}</div>}
            </div>
          </section>
        </div>
      </div>

      <footer className="flex shrink-0 items-center justify-between gap-3 px-4 py-2 sm:py-3 border-t border-border bg-bg-card/40">
        <span className="document-review-footer-note text-[11px] text-text-muted">{translate("确认入库前，所有条款、元数据和来源定位均可编辑。")}</span>
        <div className="ml-auto flex shrink-0 gap-2">
          <button onClick={handleSave} disabled={saving || isCommitting} className="px-3 py-2 rounded-lg border border-border text-xs text-text-secondary disabled:opacity-50">{saving ? translate('保存中…') : translate('保存核对稿')}</button>
          <button onClick={() => setShowCommitConfirm(true)} disabled={isCommitting || !draft.clauses.length || !draft.metadata.regulationName.trim()} className="px-4 py-2 rounded-lg text-xs font-medium text-white disabled:opacity-40" style={{ background: 'var(--brand-gradient)' }}>{isCommitting ? translate('入库中…') : translate('确认入库')}</button>
        </div>
      </footer>

      <ModalSurface
        show={showCommitConfirm}
        onCancel={() => setShowCommitConfirm(false)}
        labelledBy="document-commit-title"
        backdropClassName="z-[70] p-3"
        className="max-h-[calc(100dvh-1.5rem)] w-full max-w-md overflow-y-auto rounded-2xl border border-border bg-bg-card p-5 shadow-2xl"
      >
            <h2 id="document-commit-title" className="text-sm font-semibold text-text-heading">{translate("确认加入法规库？")}</h2>
            <p className="mt-2 text-xs leading-relaxed text-text-secondary">「{draft.metadata.regulationName}{translate("」及其")} {draft.clauses.length} {translate("条核对稿将保存到当前企业。确认前不会成为正式法规。")}</p>
            <div className="mt-5 flex justify-end gap-2">
              <button data-dialog-autofocus onClick={() => setShowCommitConfirm(false)} className="px-3 py-2 rounded-lg border border-border text-xs text-text-secondary">{translate("继续核对")}</button>
              <button onClick={() => void handleCommit()} className="px-3 py-2 rounded-lg text-xs text-white" style={{ background: 'var(--brand-gradient)' }}>{translate("确认入库")}</button>
            </div>
      </ModalSurface>
    </div>
  );
};

export default DocumentReview;
