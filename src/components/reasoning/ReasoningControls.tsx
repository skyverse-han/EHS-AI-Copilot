import React from 'react';

interface ReasoningControlsProps {
  onAdopt: () => void;
  onReReason: () => void;
  onSkip: () => void;
}

export const ReasoningControls: React.FC<ReasoningControlsProps> = ({ 
  onAdopt, 
  onReReason, 
  onSkip 
}) => {
  return (
    <div className="flex gap-2 pt-2">
      <button 
        onClick={(e) => { e.stopPropagation(); onAdopt(); }}
        className="px-3 py-1.5 bg-success text-white rounded-xl text-xs font-medium hover:bg-success/90 transition-colors"
      >
        ✅ 采纳此判定
      </button>
      <button 
        onClick={(e) => { e.stopPropagation(); onReReason(); }}
        className="px-3 py-1.5 bg-bg-card border border-border text-text-secondary rounded-xl text-xs font-medium hover:bg-bg-hover transition-colors"
      >
        🔄 重新推理
      </button>
      <button 
        onClick={(e) => { e.stopPropagation(); onSkip(); }}
        className="px-3 py-1.5 bg-bg-card border border-border text-text-secondary rounded-xl text-xs font-medium hover:bg-bg-hover transition-colors"
      >
        ⏭️ 跳过
      </button>
    </div>
  );
};
