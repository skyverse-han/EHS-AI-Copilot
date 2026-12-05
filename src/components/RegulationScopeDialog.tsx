import { translate } from '@/i18n/translate';
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { RegulationScopeInput, RegulationScopePreview, RegulationScopeSnapshot } from '../contracts/regulationScope';
import { captureCompanySession, getCompanyScopedAPI, isCompanySessionCurrent, subscribeCompanySession } from '../renderer/api/companySession';

interface ScopeRequest {
  title: string;
  fileIds?: readonly string[];
  requiredFileId?: string;
  onConfirm: (scope: RegulationScopeInput) => void;
}

const dispositionLabels = { recommended: translate('建议纳入'), excluded: translate('建议排除'), needs_confirmation: translate('待确认') };

export function useRegulationScopeRequest() {
  const sequence = useRef(0);
  const [request, setRequest] = useState<ScopeRequest & { id: number }>();
  const requestScope = useCallback((scope: ScopeRequest) => setRequest({ ...scope, id: ++sequence.current }), []);
  useEffect(() => subscribeCompanySession(() => setRequest(undefined)), []);
  return {
    requestScope,
    dialog: request ? <RegulationScopeDialog key={request.id} {...request} onCancel={() => setRequest(undefined)} /> : null,
  };
}

function localDate(): string {
  const now = new Date();
  return [now.getFullYear(), now.getMonth() + 1, now.getDate()].map(value => String(value).padStart(2, '0')).join('-');
}

function RegulationScopeDialog({ title, fileIds, requiredFileId, onConfirm, onCancel }: ScopeRequest & { onCancel: () => void }) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const mounted = useRef(false);
  const closing = useRef(false);
  const titleId = useId();
  const [asOf, setAsOf] = useState(localDate);
  const [preview, setPreview] = useState<RegulationScopePreview>();
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [reason, setReason] = useState('');
  const [filter, setFilter] = useState('');
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.open = true;
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (dialog.open && typeof dialog.close === 'function') dialog.close();
    };
  }, []);

  const close = async (done: () => void) => {
    if (closing.current) return;
    closing.current = true;
    const dialog = dialogRef.current;
    if (typeof dialog.close === 'function') dialog.close();
    else dialog.open = false;
    const animations = dialog.getAnimations?.() || [];
    if (animations.length) await Promise.allSettled(animations.map(animation => animation.finished));
    if (mounted.current) done();
  };

  useEffect(() => {
    if (!asOf) return;
    const session = captureCompanySession();
    const allowed = fileIds && new Set(fileIds);
    let active = true;
    async function load() {
      try {
        const api = getCompanyScopedAPI(window.electronAPI, session);
        const result = await api.previewRegulationScope(asOf);
        if (!active || !isCompanySessionCurrent(session)) return;
        if (!result.success || !result.data) throw new Error(result.error || translate('读取法规范围失败'));
        const entries = result.data.entries.filter(entry => !allowed || allowed.has(entry.fileId));
        setSelected(new Set(entries.filter(entry => requiredFileId
          ? entry.fileId === requiredFileId : entry.disposition === 'recommended').map(entry => entry.fileId)));
        setPreview({ ...result.data, entries });
      } catch (cause) {
        if (active && isCompanySessionCurrent(session)) setError(cause instanceof Error ? cause.message : translate('读取法规范围失败'));
      }
    }
    void load();
    return () => { active = false; };
  }, [asOf, fileIds, requiredFileId, retry]);

  const entries = preview?.asOf === asOf ? preview.entries : [];
  const chosen = entries.filter(entry => selected.has(entry.fileId));
  const seriesIds = chosen.flatMap(entry => entry.seriesId ? [entry.seriesId] : []);
  const needsReason = chosen.some(entry => entry.disposition !== 'recommended') || new Set(seriesIds).size !== seriesIds.length;
  const canConfirm = preview?.asOf === asOf && (!requiredFileId || chosen.some(entry => entry.fileId === requiredFileId))
    && (!needsReason || !!reason.trim());
  const phrase = filter.trim().toLowerCase();
  const visible = entries.filter(entry => [entry.title, entry.label, entry.documentNumber, entry.jurisdiction]
    .some(value => value?.toLowerCase().includes(phrase)));

  return (
    <dialog ref={dialogRef} aria-labelledby={titleId} onCancel={event => { event.preventDefault(); void close(onCancel); }}
      className="w-[calc(100%-1.5rem)] max-w-2xl max-h-[calc(100dvh-1.5rem)] rounded-xl border border-border bg-bg-darkest p-0 text-text-primary shadow-xl opacity-0 pointer-events-none open:pointer-events-auto open:opacity-100 transition-[display,overlay,opacity] [transition-behavior:allow-discrete] open:duration-[var(--motion-enter)] duration-[var(--motion-exit)] [@starting-style]:open:opacity-0 backdrop:bg-black/60">
      <form className="flex max-h-[calc(100dvh-1.5rem)] flex-col [@media(max-height:32rem)]:block [@media(max-height:32rem)]:max-h-none" onSubmit={event => {
        event.preventDefault();
        if (!canConfirm || closing.current) return;
        void close(onCancel);
        onConfirm({ asOf, revision: preview.revision, fileIds: chosen.map(entry => entry.fileId),
          ...(reason.trim() ? { reason: reason.trim() } : {}) });
      }}>
        <div className="border-b border-border p-4 space-y-3">
          <h2 id={titleId} className="font-semibold text-text-heading">{title} {translate("· 选择法规依据")}</h2>
          <div className="flex flex-wrap gap-3 text-sm">
            <label className="space-y-1">{translate("法规依据日期")}
              <input type="date" required value={asOf} onChange={event => {
                setPreview(undefined);
                setError('');
                setReason('');
                setAsOf(event.target.value);
              }} className="block rounded border border-border bg-bg-card px-2 py-1" />
            </label>
            {!requiredFileId && <label className="min-w-0 grow space-y-1">{translate("查找法规")}
              <input type="search" value={filter} onChange={event => setFilter(event.target.value)} placeholder={translate("法规名称、版本、文号或地区")}
                className="block w-full rounded border border-border bg-bg-card px-2 py-1" />
            </label>}
          </div>
        </div>
        <div className="min-h-0 overflow-y-auto p-4 text-sm">
          {error ? <div role="alert" className="motion-feedback text-danger">{error} <button type="button" className="motion-control min-h-8 underline" onClick={() => {
            setError('');
            setRetry(value => value + 1);
          }}>{translate("重试")}</button></div> : !asOf ? <p>{translate("请选择日期。")}</p> : !preview ? <p role="status" className="motion-feedback">{translate("正在读取法规范围…")}</p>
            : !visible.length ? <p>{entries.length ? translate('没有匹配的法规。') : translate('当前范围内没有法规文件。')}</p>
              : <ul className="motion-content divide-y divide-border">{visible.map(entry => (
                <li key={entry.fileId} className="py-2">
                  <label className="flex items-start gap-2">
                    <input type="checkbox" className="mt-1" checked={selected.has(entry.fileId)} disabled={!!requiredFileId}
                      onChange={event => {
                        const checked = event.target.checked;
                        setSelected(previous => {
                          const next = new Set(previous);
                          if (checked) next.add(entry.fileId);
                          else next.delete(entry.fileId);
                          return next;
                        });
                      }} />
                    <span className="min-w-0 break-words">
                      <span className="font-medium">{entry.title}{entry.label ? ` · ${entry.label}` : ''}</span>
                      {entry.documentNumber && <span className="ml-2 text-xs text-text-secondary">{entry.documentNumber}</span>}
                      <span className="ml-2 text-xs text-text-secondary">{dispositionLabels[entry.disposition]}</span>
                      <span className="block text-xs text-text-secondary">{entry.explanation}{entry.jurisdiction ? ` · ${entry.jurisdiction}` : ''}</span>
                      {(entry.effectiveDate || entry.expiresOn) && <span className="block text-xs text-text-muted">
                        {[entry.effectiveDate && translate(`生效 ${entry.effectiveDate}`), entry.expiresOn && translate(`失效 ${entry.expiresOn}`)].filter(Boolean).join(' · ')}
                      </span>}
                    </span>
                  </label>
                </li>
              ))}</ul>}
        </div>
        <div className="border-t border-border p-4 space-y-2 text-sm">
          {needsReason && <label className="block">{translate("选用理由（必填）")}
            <textarea required rows={2} maxLength={1000} value={reason} onChange={event => setReason(event.target.value)}
              className="mt-1 block w-full rounded border border-border bg-bg-card px-2 py-1" />
          </label>}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span className="text-text-secondary">{translate("已选")} <span className="motion-number">{chosen.length}</span> {translate("份法规 · 请核实地区及业务适用性")}</span>
            <div className="flex gap-2">
              <button type="button" onClick={() => void close(onCancel)} className="motion-control min-h-10 rounded border border-border px-3 py-1.5 hover:bg-bg-hover">{translate("取消")}</button>
              <button type="submit" disabled={!canConfirm} className="motion-control min-h-10 rounded bg-accent-primary px-3 py-1.5 text-white enabled:hover:bg-accent-primary/90 disabled:opacity-50">
                {chosen.length ? translate('确认范围并继续') : translate('不选用法规并继续')}
              </button>
            </div>
          </div>
        </div>
      </form>
    </dialog>
  );
}

export function RegulationScopeDetails({ scope, label = translate('法规依据') }: { scope: RegulationScopeSnapshot; label?: string }) {
  return <details className="text-sm text-text-secondary">
    <summary className="motion-control w-fit cursor-pointer rounded py-1 hover:text-text-primary">{label} {scope.asOf} · {scope.files.length} {translate("份")}</summary>
    <div className="motion-content">
      {scope.reason && <p className="whitespace-pre-wrap break-words">{translate("选用理由：")}{scope.reason}</p>}
      <ul className="list-disc pl-5">{scope.files.map(file => <li key={file.fileId}>{file.title}{file.label ? ` · ${file.label}` : ''}</li>)}</ul>
    </div>
  </details>;
}
