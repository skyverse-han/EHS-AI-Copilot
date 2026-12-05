import { translate } from '@/i18n/translate';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { ElectronAPI, IPCResult } from '../../contracts/electronApi';
import { LEGAL_STATUSES, LEGAL_STATUS_LABELS } from '../../contracts/regulationVersions';
import type {
  RegulationLegalStatus,
  RegulationVersionArticle,
  RegulationVersionChange,
  RegulationVersionChangeKind,
  RegulationVersionComparison,
  RegulationVersionFile,
  RegulationVersionImpact,
  RegulationVersionReviewStatus,
  UpdateRegulationVersionMetadataInput,
} from '../../contracts/regulationVersions';
import { getAssessmentStatus } from '../../domain/compliance';
import { captureCompanySession, getCompanyScopedAPI, isCompanySessionCurrent } from '../../renderer/api/companySession';
import { useDocumentImportStore } from '../../store/documentImportStore';
import { useGraphStore } from '../../store/graphStore';
import { useRegulationStore } from '../../store/regulationStore';
import { useUIStore } from '../../store/uiStore';

const fieldClass = 'w-full min-w-0 rounded-lg border border-border bg-bg-darkest px-2.5 py-2 text-sm text-text-primary [color-scheme:dark] [.light_&]:[color-scheme:light] disabled:opacity-60';
const buttonClass = 'rounded-lg border border-border px-3 py-2 text-xs text-text-primary hover:bg-bg-hover disabled:opacity-50';
const primaryClass = 'rounded-lg border border-accent-primary bg-bg-card px-3 py-2 text-xs font-semibold text-accent-primary hover:bg-bg-hover disabled:opacity-50';
const sectionClass = 'rounded-xl border border-border bg-bg-card p-4';

const changeLabels: Record<RegulationVersionChangeKind, string> = {
  added: '新增', removed: '删除', changed: '修改', ambiguous: '待人工辨认',
};
const reviewLabels: Record<RegulationVersionReviewStatus, string> = {
  pending: '待复核', reviewed: '已复核',
};
const impactLabels: Record<RegulationVersionImpact['kind'], string> = {
  assessment: '条款评价', reasoning: '推理记录', risk: '风险记录',
  measure: '管控措施', inspection: '排查记录', training: '培训任务',
};
const assessmentLabels = {
  compliant: '合规', non_compliant: '不合规', not_applicable: '不适用', unassessed: '未评价',
};

function fileOption(file: RegulationVersionFile) {
  return [file.title || file.fileName, file.version?.label, file.publishDate, file.fileName !== file.title ? file.fileName : null]
    .filter(Boolean).join(' · ');
}

function requireData<T>(result: IPCResult<T>): T {
  if (!result.success) throw new Error(result.error);
  return result.data;
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : translate('操作失败，请重试。');
}

function useVersionData<T>(read: (api: ElectronAPI, id: string) => Promise<IPCResult<T>>, id = '') {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const token = captureCompanySession();
    let active = true;
    setError('');
    const load = async () => {
      try {
        const result = await read(getCompanyScopedAPI(window.electronAPI, token), id);
        if (active && isCompanySessionCurrent(token)) setData(requireData(result));
      } catch (cause) {
        if (active && isCompanySessionCurrent(token)) setError(errorMessage(cause));
      }
    };
    void load();
    return () => { active = false; };
  }, [read, id, attempt]);
  return { data, setData, error, retry: () => setAttempt(value => value + 1) };
}

const readOverview = (api: ElectronAPI) => api.getRegulationVersionOverview();
const readComparison = (api: ElectronAPI, id: string) => api.getRegulationVersionComparison(id);
const readChange = (api: ElectronAPI, id: string) => api.getRegulationVersionChange(id);

function LoadState({ text, error, retry }: { text: string; error: string; retry: () => void }) {
  if (!error) return <p role="status" className="p-4 text-sm text-text-muted">{text}</p>;
  return (
    <div className="flex items-center gap-3 p-4">
      <p role="alert" className="text-sm text-danger">{error}</p>
      <button type="button" className={buttonClass} onClick={retry}>{translate("重试")}</button>
    </div>
  );
}

type RunAction = (action: (api: ElectronAPI, isCurrent: () => boolean) => Promise<void>) => void;
type OpenVersion = (fileId: string, articleId?: string) => void;

function VersionMetadataForm({ file, busy, onSave, onCancel }: {
  file: RegulationVersionFile;
  busy: boolean;
  onSave: (input: UpdateRegulationVersionMetadataInput) => void;
  onCancel: () => void;
}) {
  const version = file.version!;
  return (
    <form className="mt-3 border-t border-border pt-3" onSubmit={event => {
      event.preventDefault();
      const values = new FormData(event.currentTarget);
      onSave({
        fileId: file.id,
        label: String(values.get('label')).trim(),
        legalStatus: values.get('legalStatus') as RegulationLegalStatus,
        documentNumber: String(values.get('documentNumber')).trim(),
        jurisdiction: String(values.get('jurisdiction')).trim(),
        expiresOn: String(values.get('expiresOn')),
      });
    }}>
      <fieldset disabled={busy} className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <label className="space-y-1 text-xs">{translate("版本标签")}<input className={fieldClass} name="label" defaultValue={version.label} maxLength={200} required /></label>
        <label className="space-y-1 text-xs">{translate("文号")}<input className={fieldClass} name="documentNumber" defaultValue={version.documentNumber} maxLength={300} /></label>
        <label className="space-y-1 text-xs">{translate("地区")}<input className={fieldClass} name="jurisdiction" defaultValue={version.jurisdiction} maxLength={300} /></label>
        <label className="space-y-1 text-xs">{translate("法律效力")}
          <select className={fieldClass} name="legalStatus" defaultValue={version.legalStatus}>
            {LEGAL_STATUSES.map(status => <option key={status} value={status}>{LEGAL_STATUS_LABELS[status]}</option>)}
          </select>
        </label>
        <label className="space-y-1 text-xs">{translate("失效日期")}
          <input className={fieldClass} name="expiresOn" type="date" defaultValue={version.expiresOn} />
        </label>
        <div className="col-span-full flex gap-2">
          <button type="submit" className={primaryClass}>{translate("保存版本资料")}</button>
          <button type="button" className={buttonClass} onClick={onCancel}>{translate("取消编辑")}</button>
        </div>
      </fieldset>
    </form>
  );
}

function VersionHistory({ files, busy, onOpen, onSave }: {
  files: RegulationVersionFile[];
  busy: boolean;
  onOpen: OpenVersion;
  onSave: (input: UpdateRegulationVersionMetadataInput, onSaved: () => void) => void;
}) {
  const [editingId, setEditingId] = useState<string | null>(null);
  return (
    <section aria-label={translate("版本历史")}>
      <h2 className="mb-3 text-sm font-semibold text-text-heading">{translate("版本历史")}</h2>
      <ol className="space-y-3 border-l border-border pl-4">
        {files.map(file => {
          const version = file.version!;
          return (
            <li key={file.id} className={sectionClass}>
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <h3 className="break-words text-sm font-semibold text-text-heading">
                    {version.label} <span className="font-normal text-text-muted">{translate("· 第")} {version.sequence} {translate("版")}{version.isLatest ? translate(' · 最新关联版本') : ''}</span>
                  </h3>
                  <p className="mt-1 break-words text-xs text-text-secondary">{file.title || file.fileName}{file.fileName && file.fileName !== file.title ? ` · ${file.fileName}` : ''}</p>
                </div>
                <div className="flex gap-2">
                  <button type="button" className={buttonClass} disabled={busy} onClick={() => onOpen(file.id)}>{translate("打开法规")}</button>
                  <button type="button" className={buttonClass} disabled={busy || editingId === file.id} onClick={() => setEditingId(file.id)}>{translate("编辑版本资料")}</button>
                </div>
              </div>
              <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 text-xs sm:grid-cols-3 lg:grid-cols-4">
                {[
                  [translate('法律效力'), LEGAL_STATUS_LABELS[version.legalStatus]],
                  [translate('文号'), version.documentNumber],
                  [translate('地区'), version.jurisdiction],
                  [translate('发文机构'), file.publishOrg],
                  [translate('发布日期'), file.publishDate],
                  [translate('生效日期'), file.effectiveDate],
                  [translate('失效日期'), version.expiresOn],
                  [translate('来源'), file.sourceUrl],
                ].map(([label, value]) => (
                  <div key={label} className="min-w-0">
                    <dt className="text-text-muted">{label}</dt>
                    <dd className="mt-0.5 break-words text-text-primary">{value || '—'}</dd>
                  </div>
                ))}
              </dl>
              {editingId === file.id && (
                <VersionMetadataForm file={file} busy={busy} onCancel={() => setEditingId(null)}
                  onSave={input => onSave(input, () => setEditingId(null))} />
              )}
            </li>
          );
        })}
      </ol>
    </section>
  );
}

function ArticleSide({ title, articles, busy, onOpen }: {
  title: string;
  articles: RegulationVersionArticle[];
  busy: boolean;
  onOpen: OpenVersion;
}) {
  return (
    <section aria-label={`${title}条款`} className="min-w-0 rounded-lg border border-border bg-bg-darkest p-3">
      <h4 className="break-words text-xs font-semibold text-text-heading">{title}{translate("条款")}</h4>
      {articles.length === 0 && <p className="mt-2 text-xs text-text-muted">{translate("此版本无对应条款。")}</p>}
      {articles.map(article => (
        <article key={article.articleId} className="mt-3 border-t border-border pt-3">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0 break-words">
              <h5 className="text-sm font-medium text-text-heading">{[article.number, article.title].filter(Boolean).join(' · ') || '无编号条款'}</h5>
              <p className="mt-1 text-xs text-text-muted">{translate("关联时评价：")}{translate(assessmentLabels[getAssessmentStatus(article)])}</p>
            </div>
            <button className={`${buttonClass} whitespace-normal text-left`} type="button" disabled={busy} onClick={() => onOpen(article.fileId, article.articleId)}>{translate("打开")}{title}{translate("条款")}</button>
          </div>
          <p className="mt-3 whitespace-pre-wrap break-words text-sm leading-relaxed text-text-secondary">{article.content || '无正文'}</p>
        </article>
      ))}
    </section>
  );
}

function ChangeDetail({ change, busy, runAction, onOpen, onReviewed }: {
  change: RegulationVersionChange;
  busy: boolean;
  runAction: RunAction;
  onOpen: OpenVersion;
  onReviewed: (previous: RegulationVersionChange, updated: RegulationVersionChange) => void;
}) {
  const { data, error, retry } = useVersionData(readChange, change.id);
  const [note, setNote] = useState<string | null>(null);
  if (!data) return <LoadState text={translate('正在读取条款和影响…')} error={error} retry={retry} />;
  const saveReview = (status: RegulationVersionReviewStatus) => runAction(async (api, isCurrent) => {
    const updated = requireData(await api.setRegulationVersionReview({
      changeId: change.id, status, note: note ?? change.note,
    }));
    if (isCurrent()) {
      onReviewed(change, updated);
      setNote(null);
    }
  });
  const instruction = change.kind === 'ambiguous'
    ? translate('条款编号缺失或重复，请阅读两侧条款并人工辨认对应关系。')
    : ['added', 'removed'].includes(change.kind)
      ? translate('条款改号会分别列为删除与新增，请结合正文核对。')
      : null;
  return (
    <div className="space-y-4">
      <div>
        <h3 className="text-sm font-semibold text-text-heading">{change.articleNumber || translate('无编号条款')} · {translate(changeLabels[change.kind])}</h3>
        {instruction && <p className="mt-1 text-xs text-text-muted">{instruction}</p>}
      </div>
      <div className="grid grid-cols-2 gap-3">
        <ArticleSide title={translate("旧版")} articles={data.before} busy={busy} onOpen={onOpen} />
        <ArticleSide title={translate("新版")} articles={data.after} busy={busy} onOpen={onOpen} />
      </div>
      <section aria-label={translate("引用影响")}>
        <h4 className="text-xs font-semibold text-text-heading">{translate("关联时的引用影响（")}{data.impacts.length}）</h4>
        {data.impacts.length > 0 ? (
          <ul className="mt-2 divide-y divide-border rounded-lg border border-border">
            {data.impacts.map(impact => (
              <li key={`${impact.kind}:${impact.entityId}:${impact.articleId}`} className="flex gap-3 px-3 py-2 text-xs">
                <span className="shrink-0 text-text-muted">{translate(impactLabels[impact.kind])}</span>
                <span title={impact.entityId} className="min-w-0 break-words text-text-primary">{impact.title || impact.entityId}</span>
              </li>
            ))}
          </ul>
        ) : <p className="mt-1 text-xs text-text-muted">{translate("关联时没有找到该旧版条款的评价或引用记录。")}</p>}
      </section>
      <section aria-label={translate("复核记录")} className="border-t border-border pt-3">
        <label className="block space-y-2 text-xs font-medium text-text-primary">
          {translate("复核说明")}
          <textarea className={fieldClass} rows={3} maxLength={10_000} disabled={busy} value={note ?? change.note}
            onChange={event => setNote(event.target.value)} />
        </label>
        <div className="mt-2 flex flex-wrap items-center gap-3">
          {change.status === 'reviewed' ? (
            <>
              <button type="button" className={buttonClass} disabled={busy} onClick={() => saveReview('pending')}>{translate("重新待复核")}</button>
              <button type="button" className={primaryClass} disabled={busy || note === null || note === change.note}
                onClick={() => saveReview('reviewed')}>{translate("保存复核说明")}</button>
            </>
          ) : <button type="button" className={primaryClass} disabled={busy} onClick={() => saveReview('reviewed')}>{translate("标记已复核")}</button>}
          <span role="status" className="text-xs text-text-muted">
            {translate(reviewLabels[change.status])}{change.reviewedAt ? ` · ${new Date(change.reviewedAt).toLocaleString('zh-CN')}` : ''}
          </span>
        </div>
      </section>
    </div>
  );
}

type ChangeFilter = 'all' | RegulationVersionReviewStatus | RegulationVersionChangeKind;

function ComparisonPanel({ comparison, busy, onOpen, runAction, onReviewDelta }: {
  comparison: RegulationVersionComparison;
  busy: boolean;
  onOpen: OpenVersion;
  runAction: RunAction;
  onReviewDelta: (delta: number) => void;
}) {
  const { data, setData, error, retry } = useVersionData(readComparison, comparison.id);
  const [filter, setFilter] = useState<ChangeFilter>('all');
  const [selectedId, setSelectedId] = useState('');
  const changes = data?.changes;
  const counts = useMemo(() => {
    const summary: Record<RegulationVersionChangeKind, number> = { changed: 0, added: 0, removed: 0, ambiguous: 0 };
    for (const change of changes ?? []) summary[change.kind]++;
    return summary;
  }, [changes]);
  const visible = useMemo(() => changes?.filter(change => (
    filter === 'all' || change.kind === filter || change.status === filter
  )) ?? [], [changes, filter]);
  const selected = visible.find(change => change.id === selectedId) ?? visible[0];
  if (!data) return <LoadState text={translate('正在读取条款差异…')} error={error} retry={retry} />;
  return (
    <section aria-label={translate("条款差异")} className={sectionClass}>
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-3">
        <div>
          <h2 className="text-sm font-semibold text-text-heading">{translate("条款差异")}</h2>
          <p className="mt-1 text-xs text-text-muted">
            {data.comparison.unchangedCount} {translate("条未变 ·")} {counts.changed} {translate("条修改 ·")} {counts.added} {translate("条新增 ·")} {counts.removed} 条删除
            {counts.ambiguous > 0 ? translate(` · ${counts.ambiguous} 条待人工辨认`) : ''} · {comparison.pendingCount} 条待复核
          </p>
        </div>
        {changes.length > 0 && (
          <label className="flex items-center gap-2 text-xs text-text-secondary">
            <span className="shrink-0">{translate("筛选差异")}</span>
            <select className={fieldClass} disabled={busy} value={filter} onChange={event => setFilter(event.target.value as ChangeFilter)}>
              <option value="all">{translate("全部差异")}</option>
              <option value="pending">{translate("待复核")}</option>
              <option value="reviewed">{translate("已复核")}</option>
              {Object.entries(changeLabels).map(([kind, label]) => <option key={kind} value={kind}>{translate(label)}</option>)}
            </select>
          </label>
        )}
      </div>
      {selected ? (
        <div className="mt-4 grid items-start gap-4 md:grid-cols-[12rem_minmax(0,1fr)]">
          <ul aria-label={translate("差异列表")} className="max-h-80 space-y-1 overflow-y-auto">
            {visible.map(change => (
              <li key={change.id}>
                <button type="button" className={`w-full rounded-lg border px-3 py-2 text-left text-xs disabled:opacity-60 ${change.id === selected.id ? 'border-accent-primary bg-bg-hover' : 'border-transparent hover:bg-bg-hover'}`}
                  aria-pressed={change.id === selected.id} disabled={busy} onClick={() => setSelectedId(change.id)}>
                  <span className="block break-words font-medium text-text-primary">{change.articleNumber || translate('无编号条款')}</span>
                  <span className="mt-1 block text-text-muted">{translate(changeLabels[change.kind])} · {translate(reviewLabels[change.status])}</span>
                </button>
              </li>
            ))}
          </ul>
          <ChangeDetail key={selected.id} change={selected} busy={busy} runAction={runAction} onOpen={onOpen}
            onReviewed={(previous, updated) => {
              setData(current => current && { ...current, changes: current.changes.map(item => item.id === updated.id ? updated : item) });
              if (previous.status !== updated.status) onReviewDelta(updated.status === 'pending' ? 1 : -1);
            }} />
        </div>
      ) : <p className="pt-4 text-sm text-text-muted">{changes.length ? translate('没有符合筛选条件的差异。') : translate('两版没有发现条款差异。')}</p>}
    </section>
  );
}

export default function RegulationVersionsPanel() {
  const { data, setData, error, retry } = useVersionData(readOverview);
  const [comparisonId, setComparisonId] = useState('');
  const [olderFileId, setOlderFileId] = useState('');
  const [newerFileId, setNewerFileId] = useState('');
  const [actionError, setActionError] = useState('');
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const filesById = useMemo(() => new Map(data?.files.map(file => [file.id, file])), [data?.files]);
  if (!data) return <LoadState text={translate('正在读取法规版本…')} error={error} retry={retry} />;

  const runAction: RunAction = action => {
    if (busyRef.current) return;
    const token = captureCompanySession();
    const isCurrent = () => mounted.current && isCompanySessionCurrent(token);
    busyRef.current = true;
    setBusy(true);
    setActionError('');
    void (async () => {
      try {
        await action(getCompanyScopedAPI(window.electronAPI, token), isCurrent);
      } catch (cause) {
        if (isCurrent()) setActionError(errorMessage(cause));
      } finally {
        busyRef.current = false;
        if (isCurrent()) setBusy(false);
      }
    })();
  };

  const openVersion: OpenVersion = (fileId, articleId) => runAction(async (_api, isCurrent) => {
    await useRegulationStore.getState().loadRegulationFiles();
    if (!isCurrent()) return;
    const store = useRegulationStore.getState();
    const file = store.regulationFiles.find(item => item.id === fileId);
    if (!file) throw new Error(translate('法规文件当前不可用。'));
    await store.loadArticles(fileId);
    if (!isCurrent()) return;
    if (articleId && !useRegulationStore.getState().articlesMap[fileId]?.some(article => article.id === articleId)) {
      throw new Error(translate('该条款当前无法定位，可打开法规查看现有条款。'));
    }
    const ui = useUIStore.getState();
    if (ui.activeModule !== 'compliance') ui.setActiveModule('compliance');
    store.setCurrentFile(file);
    ui.openTab(file.id, file.regulationName || file.fileName);
    useGraphStore.getState().setScrollToArticleId(articleId ?? null);
    useDocumentImportStore.getState().setWorkspaceOpen(false);
  });

  const comparison = data.comparisons.find(item => item.id === comparisonId) ?? data.comparisons[0];
  const seriesId = comparison && filesById.get(comparison.olderFileId)?.version?.seriesId;
  const seriesFiles = data.files.filter(file => seriesId && file.version?.seriesId === seriesId)
    .sort((left, right) => left.version!.sequence - right.version!.sequence);
  const priorLink = data.comparisons.some(item => item.olderFileId === olderFileId && item.newerFileId === newerFileId);
  const canLink = !!olderFileId && !!newerFileId && olderFileId !== newerFileId;

  const link = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canLink) return;
    const values = new FormData(event.currentTarget);
    const form = event.currentTarget;
    runAction(async (api, isCurrent) => {
      const linked = requireData(await api.linkRegulationVersions({
        olderFileId, newerFileId,
        olderLabel: String(values.get('olderLabel') ?? '').trim() || undefined,
        newerLabel: String(values.get('newerLabel') ?? '').trim() || undefined,
      }));
      const updated = requireData(await api.getRegulationVersionOverview());
      if (isCurrent()) {
        setData(updated);
        setComparisonId(linked.id);
        setOlderFileId('');
        setNewerFileId('');
        form.reset();
      }
    });
  };

  const saveMetadata = (input: UpdateRegulationVersionMetadataInput, onSaved: () => void) => runAction(async (api, isCurrent) => {
    const updated = requireData(await api.updateRegulationVersionMetadata(input));
    if (isCurrent()) {
      setData(current => current && {
        ...current,
        files: current.files.map(file => file.id === input.fileId ? { ...file, version: updated } : file),
      });
      onSaved();
    }
  });

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {actionError && <p role="alert" className="border-b border-border bg-danger/5 px-5 py-2 text-xs text-danger">{actionError}</p>}
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
        <section aria-label={translate("关联法规版本")} className={sectionClass}>
          <h2 className="mb-3 text-sm font-semibold text-text-heading">{translate("关联法规版本")}</h2>
          {data.files.length < 2 ? <p className="text-xs text-text-muted">{translate("入库两份法规后即可关联版本。")}</p> : (
            <form onSubmit={link}>
              <fieldset disabled={busy} className="grid grid-cols-2 gap-3">
                <label className="space-y-1 text-xs text-text-secondary">{translate("旧版法规")}
                  <select className={fieldClass} value={olderFileId} onChange={event => setOlderFileId(event.target.value)} required>
                    <option value="">{translate("选择已入库法规")}</option>
                    {data.files.filter(file => file.id !== newerFileId).map(file => (
                      <option key={file.id} value={file.id}>{fileOption(file)}</option>
                    ))}
                  </select>
                </label>
                <label className="space-y-1 text-xs text-text-secondary">{translate("新版法规")}
                  <select className={fieldClass} value={newerFileId} onChange={event => setNewerFileId(event.target.value)} required>
                    <option value="">{translate("选择已入库法规")}</option>
                    {data.files.filter(file => file.id !== olderFileId).map(file => (
                      <option key={file.id} value={file.id}>{fileOption(file)}</option>
                    ))}
                  </select>
                </label>
                <label className="space-y-1 text-xs text-text-secondary">{translate("旧版标签（可选）")}
                  <input className={fieldClass} name="olderLabel" maxLength={200} disabled={!!filesById.get(olderFileId)?.version}
                    placeholder={filesById.get(olderFileId)?.version?.label} />
                </label>
                <label className="space-y-1 text-xs text-text-secondary">{translate("新版标签（可选）")}
                  <input className={fieldClass} name="newerLabel" maxLength={200} disabled={!!filesById.get(newerFileId)?.version}
                    placeholder={filesById.get(newerFileId)?.version?.label} />
                </label>
                <div className="col-span-full flex flex-wrap items-center gap-3">
                  <button type="submit" className={primaryClass} disabled={!canLink || busy}>{translate("关联版本")}</button>
                  <p className="text-xs text-text-muted">{priorLink ? translate('这两份法规已关联，提交可打开现有对比。') : translate('已有版本链只能从最新关联版本添加未关联法规。')}</p>
                </div>
              </fieldset>
            </form>
          )}
        </section>
        {comparison && (
          <>
            <label className="block space-y-1 text-xs font-medium text-text-primary">{translate("版本对比")}
              <select className={fieldClass} value={comparison.id} disabled={busy} onChange={event => {
                setActionError('');
                setComparisonId(event.target.value);
              }}>
                {data.comparisons.map(item => (
                  <option key={item.id} value={item.id}>
                    {filesById.has(item.olderFileId) ? fileOption(filesById.get(item.olderFileId)!) : item.olderFileId}
                    {' → '}
                    {filesById.has(item.newerFileId) ? fileOption(filesById.get(item.newerFileId)!) : item.newerFileId}
                  </option>
                ))}
              </select>
            </label>
            <ComparisonPanel key={comparison.id} comparison={comparison} busy={busy} runAction={runAction} onOpen={openVersion}
              onReviewDelta={delta => setData(current => current && {
                ...current,
                comparisons: current.comparisons.map(item => item.id === comparison.id
                  ? { ...item, pendingCount: item.pendingCount + delta }
                  : item),
              })} />
            <VersionHistory key={seriesId} files={seriesFiles} busy={busy} onOpen={openVersion} onSave={saveMetadata} />
          </>
        )}
      </div>
    </div>
  );
}
