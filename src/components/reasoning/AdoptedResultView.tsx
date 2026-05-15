import React from 'react';
import { ReasoningResult } from '../../types';

interface AdoptedResultViewProps {
  result: ReasoningResult;
  onViewDetails: () => void;
  onReReason: () => void;
}

export const AdoptedResultView: React.FC<AdoptedResultViewProps> = ({ 
  result, 
  onViewDetails, 
  onReReason 
}) => {
  const statusLabel = result.conclusion === true ? '合规'
    : result.conclusion === false ? '不合规' : '待确认';

  return (
    <div className="p-5">
      <div className="bg-bg-dark rounded-xl border border-border p-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2 text-sm">
            <span className="text-success">✅</span>
            <span className="font-medium text-text-primary">推理结论：{statusLabel}</span>
            <span className="text-xs text-text-muted">（置信度 {result.confidence}%）</span>
          </div>
          <div className="flex gap-1.5">
            <button 
              onClick={(e) => { e.stopPropagation(); onViewDetails(); }}
              className="px-2.5 py-1 text-xs rounded-lg border border-border text-text-muted hover:text-text-primary hover:bg-bg-hover transition-colors"
            >
              查看详情
            </button>
            <button 
              onClick={(e) => { e.stopPropagation(); onReReason(); }}
              className="px-2.5 py-1 text-xs rounded-lg border border-border text-text-muted hover:text-text-primary hover:bg-bg-hover transition-colors"
            >
              🔄 重新推理
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
