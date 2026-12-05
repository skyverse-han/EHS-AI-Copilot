import { translate } from '@/i18n/translate';
import React from 'react';
import type { GroundedReasoningResult } from '../../contracts/grounding';

interface AdoptedResultViewProps {
  result: GroundedReasoningResult;
  onViewDetails: () => void;
  onReReason: () => void;
  disabled?: boolean;
  error?: string | null;
}

export const AdoptedResultView: React.FC<AdoptedResultViewProps> = ({ result, onViewDetails, onReReason, disabled = false, error }) => {
  const status = result.conclusion === true ? translate('合规') : result.conclusion === false ? translate('不合规') : translate('未判定');
  return <div className="p-5">
    <div className="rounded-xl border border-border bg-bg-dark p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-sm">
          <span className="text-success">✓</span>
          <span className="font-medium text-text-primary">{translate("人工已确认：")}{status}</span>
          <span className="text-xs text-text-muted">{translate("（建议来源已写入评价记录）")}</span>
        </div>
        <div className="flex gap-1.5">
          <button onClick={onViewDetails} disabled={disabled} className="rounded-lg border border-border px-2.5 py-1 text-xs text-text-muted hover:bg-bg-hover hover:text-text-primary disabled:cursor-not-allowed disabled:opacity-40">{translate("查看来源")}</button>
          <button onClick={onReReason} disabled={disabled} className="rounded-lg border border-border px-2.5 py-1 text-xs text-text-muted hover:bg-bg-hover hover:text-text-primary disabled:cursor-not-allowed disabled:opacity-40">{translate("重新生成建议")}</button>
        </div>
      </div>
      {error && <p role="alert" className="mt-3 text-xs text-danger">{error}</p>}
    </div>
  </div>;
};
