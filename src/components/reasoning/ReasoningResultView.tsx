import React from 'react';
import { ReasoningResult } from '../../types';
import { ConfidenceBar } from './ConfidenceBar';
import { ReasoningControls } from './ReasoningControls';

interface ReasoningResultViewProps {
  result: ReasoningResult;
  onAdopt: () => void;
  onReReason: () => void;
  onSkip: () => void;
}

export const ReasoningResultView: React.FC<ReasoningResultViewProps> = ({ 
  result, 
  onAdopt, 
  onReReason, 
  onSkip 
}) => {
  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2 text-sm">
        <span className="text-text-secondary">结论：</span>
        <span className={`font-medium ${
          result.conclusion === true ? 'text-success' :
          result.conclusion === false ? 'text-danger' : 'text-warning'
        }`}>
          {result.conclusion === true ? '✅ 合规' :
           result.conclusion === false ? '❌ 不合规' : '⚠️ 需人工复核'}
        </span>
      </div>

      <div className="flex items-center gap-2 text-sm">
        <span className="text-text-secondary">置信度：</span>
        <ConfidenceBar value={result.confidence} />
      </div>

      {result.requiresManualReview && (
        <div className="bg-warning/10 border border-warning/20 rounded-xl p-3 text-xs text-warning">
          建议人工复核此条款
        </div>
      )}

      <div className="text-sm">
        <span className="text-text-secondary">推理链路：</span>
        <ol className="mt-1.5 space-y-1 list-decimal list-inside text-xs text-text-secondary font-mono">
          {(Array.isArray(result.logicChain) ? result.logicChain : [result.logicChain]).map((step: string, i: number) => (
            <li key={i}>{step}</li>
          ))}
        </ol>
      </div>

      {result.sourceReference && (
        <div className="text-sm">
          <span className="text-text-secondary">来源条款：</span>
          <span className="ml-1" style={{ color: 'var(--accent-primary)' }}>
            《{result.sourceReference.regulationName}》{result.sourceReference.articleNumber}
          </span>
          <span className="text-text-muted ml-1">（相似度 {result.sourceReference.similarity}%）</span>
        </div>
      )}

      <ReasoningControls onAdopt={onAdopt} onReReason={onReReason} onSkip={onSkip} />
    </div>
  );
};
