import { translate } from '@/i18n/translate';
import { useRegulationScopeRequest, RegulationScopeDetails } from '../RegulationScopeDialog';
import type { RegulationScopeInput, RegulationScopeSnapshot } from '../../contracts/regulationScope';
import React, { useLayoutEffect, useRef, useState } from 'react';
import type { AdoptRiskCandidateInput, RiskCandidate } from '../../contracts/riskCandidates';
import { captureCompanySession, getCompanyScopedAPI, isCompanySessionCurrent } from '../../renderer/api/companySession';
import { useDualPreventionStore } from '../../store/dualPreventionStore';

export const HAZARD_CATEGORIES = [
  { value: 'energy', label: '能量类' },
  { value: 'material', label: '物质类' },
  { value: 'behavior', label: '行为类' },
  { value: 'environment', label: '环境类' },
];

export const LEC_PARAMS = {
  L: { min: 0.1, max: 10, label: 'L（事故发生可能性）' },
  E: { min: 0.5, max: 10, label: 'E（暴露频率）' },
  C: { min: 1, max: 100, label: 'C（后果严重性）' },
};

const fields = ['L', 'E', 'C'] as const;
const actionClass = 'px-3 py-2 rounded-lg bg-accent-primary text-white disabled:opacity-50';

interface CandidateFormProps {
  candidate: RiskCandidate;
  busy: boolean;
  onAdopt: (input: AdoptRiskCandidateInput) => void;
  onIgnore: () => void;
}

function CandidateForm({ candidate, busy, onAdopt, onIgnore }: CandidateFormProps) {
  const [values, setValues] = useState({ L: '', E: '', C: '' });
  const canAdopt = fields.every(field => {
    const value = Number(values[field]);
    const { min, max } = LEC_PARAMS[field];
    return values[field].trim() !== '' && Number.isFinite(value) && value >= min && value <= max;
  });

  return (
    <form
      className="p-4 border border-border rounded-lg space-y-3"
      onSubmit={event => {
        event.preventDefault();
        if (canAdopt && !busy) {
          onAdopt({ candidateId: candidate.id, l: Number(values.L), e: Number(values.E), c: Number(values.C) });
        }
      }}
    >
      <h4 className="font-medium text-text-heading">{candidate.hazardSource}</h4>
      <p className="text-sm text-text-secondary">
        {HAZARD_CATEGORIES.find(category => category.value === candidate.hazardCategory)?.label} · {candidate.accidentType}
      </p>
      <p className="text-sm text-text-primary">{translate("现场核实点：")}{candidate.verification}</p>
      {candidate.citations.length ? (
        <ul aria-label={translate("法规引用")} className="space-y-2 text-sm text-text-secondary">
          {candidate.citations.map(citation => (
            <li key={citation.articleId} className="p-2 bg-bg-darkest rounded">
              <div className="font-medium">《{citation.regulationName}》{citation.articleNumber}</div>
              <blockquote className="whitespace-pre-wrap break-words">{citation.excerpt}</blockquote>
            </li>
          ))}
        </ul>
      ) : <p className="text-sm text-text-muted">{translate("无法规引用，请现场核实并查阅适用法规。")}</p>}
      <div className="grid sm:grid-cols-3 gap-3">
        {fields.map(field => {
          const { label, min, max } = LEC_PARAMS[field];
          return (
            <label key={field} className="text-xs text-text-secondary">
              {label}
              <span className="block text-text-muted">{min}–{max}</span>
              <input
                aria-label={label}
                type="number"
                min={min}
                max={max}
                step="any"
                required
                disabled={busy}
                value={values[field]}
                onChange={event => setValues({ ...values, [field]: event.target.value })}
                className="w-full mt-1 px-2 py-1 bg-bg-darkest border border-border rounded text-text-primary"
              />
            </label>
          );
        })}
      </div>
      <div className="flex flex-wrap gap-3 text-sm">
        <button type="submit" className={actionClass} disabled={busy || !canAdopt}>{translate("确认核实并采纳")}</button>
        <button type="button" className="px-3 py-2 text-text-secondary disabled:opacity-50" disabled={busy} onClick={onIgnore}>{translate("忽略")}</button>
      </div>
    </form>
  );
}

export default function RiskCandidatePanel({ activityId }: { activityId: number }) {
  const [items, setItems] = useState<RiskCandidate[]>([]);
  const [busy, setBusy] = useState<'generate' | 'adopt' | null>(null);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const pending = useRef(false);
  const { requestScope, dialog } = useRegulationScopeRequest();
  const [regulationScope, setRegulationScope] = useState<RegulationScopeSnapshot>();
  const mounted = useRef(false);
  const selection = useRef(activityId);
  selection.current = activityId;
  const loadRiskItems = useDualPreventionStore(state => state.loadRiskItems);

  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  async function run(input?: AdoptRiskCandidateInput, selectedScope?: RegulationScopeInput) {
    if (pending.current) return;
    const token = captureCompanySession();
    const isCurrent = () => mounted.current && selection.current === activityId && isCompanySessionCurrent(token);
    pending.current = true;
    setBusy(input ? 'adopt' : 'generate');
    setStatus('');
    setError('');
    try {
      const api = getCompanyScopedAPI(window.electronAPI, token);
      if (!input) {
        const result = await api.generateRiskCandidates(activityId, selectedScope);
        if (!isCurrent()) return;
        if (!result?.success || result.data?.activityId !== activityId || !Array.isArray(result.data.items)
          || result.data.items.some(item => item.activityId !== activityId)) {
          throw new Error(translate('危险源候选结果无效，请重试'));
        }
        setRegulationScope(result.data.regulationScope);
        setItems(result.data.items);
        if (!result.data.items.length) setStatus(translate('本次未找到危险源候选。'));
        return;
      }

      const result = await api.adoptRiskCandidate(input);
      if (!isCurrent()) return;
      if (!result?.success || result.data?.activityId !== activityId || !Number.isInteger(result.data.riskId)) {
        throw new Error(translate('危险源采纳结果无效，请重新选择活动查看风险条目'));
      }
      setItems(current => current.filter(item => item.id !== input.candidateId));
      const refreshed = await loadRiskItems(activityId, isCurrent);
      if (!isCurrent()) return;
      if (refreshed) setStatus(translate('已采纳，风险条目已刷新。'));
      else setError(translate('已采纳，刷新风险条目失败。请重新选择作业活动查看。'));
    } catch (cause) {
      if (isCurrent()) setError(cause instanceof Error ? cause.message : translate('危险源候选操作失败，请重试'));
    } finally {
      pending.current = false;
      if (isCurrent()) setBusy(null);
    }
  }

  return (
    <section aria-label={translate("危险源候选")} className="mb-6 p-4 bg-bg-dark rounded-lg space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <h3 className="text-lg font-semibold text-text-heading">{translate("危险源候选")}</h3>
        <button type="button" className={actionClass} disabled={busy !== null} onClick={() => {
          const token = captureCompanySession();
          requestScope({ title: translate('生成危险源候选'), onConfirm: scope => {
            if (mounted.current && selection.current === activityId && isCompanySessionCurrent(token)) void run(undefined, scope);
          } });
        }}>
          {busy === 'generate' ? '生成中…' : '生成危险源候选'}
        </button>
      </div>
      <p className="text-sm text-text-muted">{translate("启用 API 后，点击生成会向所配置的 AI 服务发送本活动的名称、类型和当前企业法规库中检索到的少量条款片段。")}</p>
      {items.length > 0 && <p className="text-sm text-text-secondary">{translate("请逐项核实现场情况和引用，填写 L、E、C 后采纳。系统按人工填写的参数计算风险值和等级。")}</p>}
      {busy === 'adopt' && <p role="status" className="motion-feedback text-sm text-text-secondary">{translate("正在采纳并刷新风险条目…")}</p>}
      {status && <p role="status" className="motion-feedback text-sm text-text-secondary">{status}</p>}
      {error && <p role="alert" className="motion-feedback text-sm text-red-500">{error}</p>}
      {dialog}
      {regulationScope && <RegulationScopeDetails scope={regulationScope} />}
      {items.map(candidate => (
        <CandidateForm
          key={candidate.id}
          candidate={candidate}
          busy={busy !== null}
          onAdopt={input => void run(input)}
          onIgnore={() => setItems(current => current.filter(item => item.id !== candidate.id))}
        />
      ))}
    </section>
  );
}
