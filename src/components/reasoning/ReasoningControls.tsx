import { translate } from '@/i18n/translate';
import React from 'react';

interface ReasoningControlsProps {
  onAdopt: () => void;
  onReReason: () => void;
  onSkip: () => void;
  canAdopt?: boolean;
  actionTaken?: boolean;
  actionBusy?: boolean;
}

export const ReasoningControls: React.FC<ReasoningControlsProps> = ({
  onAdopt, onReReason, onSkip, canAdopt = false, actionTaken = false, actionBusy = false,
}) => (
  <div className="flex flex-wrap gap-2 pt-2">
    <button
      onClick={(event) => { event.stopPropagation(); onAdopt(); }}
      disabled={!canAdopt || actionBusy}
      title={canAdopt ? '通过主进程事务采纳，并记录为人工判定' : '需有有效结论、法规引用和带人工备注的目标证据'}
      className="rounded-xl bg-success px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-success/90 disabled:cursor-not-allowed disabled:opacity-40"
    >
      {actionTaken ? '已处理' : '人工确认并采纳'}
    </button>
    <button onClick={(event) => { event.stopPropagation(); onReReason(); }} disabled={actionBusy} className="rounded-xl border border-border bg-bg-card px-3 py-1.5 text-xs font-medium text-text-secondary transition-colors hover:bg-bg-hover disabled:cursor-not-allowed disabled:opacity-40">
      {translate("重新生成建议")}
    </button>
    {!actionTaken && <button onClick={(event) => { event.stopPropagation(); onSkip(); }} disabled={actionBusy} className="rounded-xl border border-border bg-bg-card px-3 py-1.5 text-xs font-medium text-text-secondary transition-colors hover:bg-bg-hover disabled:cursor-not-allowed disabled:opacity-40">{translate("跳过")}</button>}
  </div>
);
