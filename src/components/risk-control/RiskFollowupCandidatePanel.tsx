import { translate } from '@/i18n/translate';
import { useRegulationScopeRequest, RegulationScopeDetails } from '../RegulationScopeDialog';
import type { RegulationScopeInput, RegulationScopeSnapshot } from '../../contracts/regulationScope';
import React, { useRef, useState } from 'react';
import type { GenerateRiskFollowupCandidatesInput, RiskFollowupCandidate } from '../../contracts/riskFollowup';
import { captureCompanySession, getCompanyScopedAPI } from '../../renderer/api/companySession';
import { useFollowupScope } from './RiskFollowupSelection';

const actionClass = 'px-3 py-2 rounded-lg bg-accent-primary text-white disabled:opacity-50';
const hierarchyLabel = { eliminate: '消除', substitute: '替代', engineering: '工程控制', administrative: '管理措施', ppe: '个人防护' };
const levelLabel = { company: '公司级', workshop: '车间级', team: '班组级', post: '岗位级' };
const frequencyLabel = { daily: '每日', weekly: '每周', monthly: '每月', quarterly: '季度', yearly: '年度' };

interface Props {
  kind: GenerateRiskFollowupCandidatesInput['kind'];
  input?: GenerateRiskFollowupCandidatesInput;
  blockedReason?: string;
  sourceContent?: string;
  refresh: (isRelevant: () => boolean) => Promise<boolean>;
  onAdopt?: (candidate: RiskFollowupCandidate) => void;
}

export default function RiskFollowupCandidatePanel({ kind, input, blockedReason, sourceContent, refresh, onAdopt }: Props) {
  const [items, setItems] = useState<RiskFollowupCandidate[]>([]);
  const [busy, setBusy] = useState<'generate' | 'adopt' | null>(null);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const pending = useRef(false);
  const { requestScope, dialog } = useRegulationScopeRequest();
  const [regulationScope, setRegulationScope] = useState<RegulationScopeSnapshot>();
  const captureSession = useFollowupScope();
  const selectionKey = input ? `${input.kind}:${input.riskId}:${input.kind === 'inspection' ? input.controlMeasureId : ''}` : '';
  const selection = useRef(selectionKey);
  selection.current = selectionKey;
  const capture = () => {
    const isSessionCurrent = captureSession();
    return () => isSessionCurrent() && selection.current === selectionKey;
  };
  const label = kind === 'control' ? '管控措施' : '排查项';
  const scope = `生成时向已配置的 AI 服务发送活动名称和类型、风险描述和事故类型${kind === 'inspection' ? '、所选管控措施' : ''}及匹配的法规摘录。`;

  async function run(candidate?: RiskFollowupCandidate, selectedScope?: RegulationScopeInput) {
    if (!input || pending.current) return;
    const isCurrent = capture();
    if (!isCurrent()) return;
    pending.current = true;
    setBusy(candidate ? 'adopt' : 'generate');
    setError('');
    setStatus('');
    try {
      const api = getCompanyScopedAPI(window.electronAPI, captureCompanySession());
      if (!candidate) {
        const result = await api.generateRiskFollowupCandidates({ ...input, regulationScope: selectedScope });
        if (!isCurrent()) return;
        const candidates = result.data?.items;
        if (!result.success || !Array.isArray(candidates) || candidates.some(item =>
          item.kind !== input.kind || item.riskId !== input.riskId ||
          (item.kind === 'inspection' && (input.kind !== 'inspection' || item.controlMeasureId !== input.controlMeasureId)))) {
          throw new Error(translate('候选内容与当前选择不匹配，请重试。'));
        }
        setRegulationScope(result.data.regulationScope);
        setItems(candidates);
        if (!candidates.length) setStatus(translate(`本次未生成${label}候选。`));
        return;
      }

      const result = await api.adoptRiskFollowupCandidate({ candidateId: candidate.id });
      if (!isCurrent()) return;
      if (!result.success || result.data?.kind !== input.kind || result.data?.riskId !== input.riskId || !Number.isInteger(result.data.itemId)) {
        throw new Error(translate('采纳结果无法确认，请重新选择风险条目查看。'));
      }
      setItems(current => current.filter(item => item.id !== candidate.id));
      onAdopt?.(candidate);
      const refreshed = await refresh(isCurrent);
      if (!isCurrent()) return;
      if (refreshed) setStatus(translate(`已采纳，${label}列表已刷新。`));
      else setError(translate(`已采纳，刷新${label}列表失败。请重试加载列表。`));
    } catch (cause) {
      if (isCurrent()) setError(cause instanceof Error ? cause.message : translate(`${label}候选操作失败，请重试。`));
    } finally {
      pending.current = false;
      if (isCurrent()) setBusy(null);
    }
  }

  return (
    <section aria-label={`${label}候选`} className="mb-4 p-4 bg-bg-dark rounded-lg space-y-3">
      <button type="button" className={actionClass} disabled={!input || !!busy} onClick={() => {
        const isCurrent = capture();
        requestScope({ title: translate(`生成${label}候选`), onConfirm: scope => {
          if (isCurrent()) void run(undefined, scope);
        } });
      }}>
        {busy === 'generate' ? '生成中…' : `AI生成${label}候选`}
      </button>
      <p className="text-sm text-text-muted">{scope}</p>
      {blockedReason && <p className="text-sm text-text-secondary">{blockedReason}</p>}
      {items.length > 0 && <p className="text-sm text-text-secondary">{translate("请逐项核实现场情况与法规引用，再确认采纳。")}</p>}
      {busy === 'adopt' && <p role="status" className="motion-feedback text-sm text-text-secondary">{translate("正在采纳并刷新列表…")}</p>}
      {status && <p role="status" className="motion-feedback text-sm text-text-secondary">{status}</p>}
      {error && <p role="alert" className="motion-feedback text-sm text-red-500">{error}</p>}
      {dialog}
      {regulationScope && <RegulationScopeDetails scope={regulationScope} />}
      {items.map(item => (
        <article key={item.id} className="p-4 border border-border rounded-lg space-y-2">
          <h4 className="font-medium text-text-heading whitespace-pre-wrap break-words">{item.content}</h4>
          <p className="text-sm text-text-secondary">
            {item.kind === 'control' ? hierarchyLabel[item.hierarchy] : frequencyLabel[item.frequency]} · {levelLabel[item.controlLevel]} {translate("· 责任角色：")}{item.responsibleRole}
          </p>
          {item.kind === 'inspection' && (
            <div className="text-sm text-text-primary space-y-1 whitespace-pre-wrap break-words">
              <p>{translate("来源管控措施：")}{sourceContent}</p>
              <p>{translate("排查标准：")}{item.standard}</p>
              <p>{translate("排查方式：")}{item.method}</p>
            </div>
          )}
          <p className="text-sm text-text-primary whitespace-pre-wrap break-words">{translate("现场核实点：")}{item.verification}</p>
          {item.citations.length ? (
            <ul aria-label={translate("法规引用")} className="space-y-2 text-sm text-text-secondary">
              {item.citations.map(citation => (
                <li key={citation.articleId} className="p-2 bg-bg-darkest rounded">
                  <div className="font-medium">《{citation.regulationName}》{citation.articleNumber}</div>
                  <blockquote className="whitespace-pre-wrap break-words">{citation.excerpt}</blockquote>
                </li>
              ))}
            </ul>
          ) : <p className="text-sm text-text-muted">{translate("无法规引用，请现场核实并查阅适用法规。")}</p>}
          <div className="flex flex-wrap gap-3 text-sm">
            <button type="button" className={actionClass} disabled={!!busy || !input} onClick={() => void run(item)}>{translate("确认核实并采纳")}</button>
            <button
              type="button"
              className="px-3 py-2 text-text-secondary disabled:opacity-50"
              disabled={!!busy}
              onClick={() => setItems(current => current.filter(candidate => candidate.id !== item.id))}
            >{translate("忽略")}</button>
          </div>
        </article>
      ))}
    </section>
  );
}
