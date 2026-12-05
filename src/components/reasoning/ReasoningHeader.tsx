import { translate } from '@/i18n/translate';
import React from 'react';

interface ReasoningHeaderProps {
  loading: boolean;
  disabled?: boolean;
  onReasoning: () => void;
}

export const ReasoningHeader: React.FC<ReasoningHeaderProps> = ({ loading, disabled = false, onReasoning }) => {
  const unavailable = loading || disabled;
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
      <h4 className="text-sm font-semibold text-text-primary flex items-center gap-2">
        <span>{translate("智能推理")}</span>
        <span 
          className="px-2 py-0.5 rounded-md text-[10px] font-medium" 
          style={{ background: 'rgba(167,139,250,0.15)', color: 'var(--accent-purple)' }}
        >
          {translate("依据核验")}
        </span>
      </h4>
      <button
        onClick={(e) => { e.stopPropagation(); e.preventDefault(); onReasoning(); }}
        disabled={unavailable}
        className={`motion-control px-4 py-1.5 rounded-xl text-xs font-medium ${
          unavailable
            ? 'bg-bg-hover text-text-muted cursor-not-allowed'
            : 'text-white hover:opacity-90 active:opacity-80 shadow-sm'
        }`}
        style={!unavailable ? { background: 'var(--brand-gradient)' } : undefined}
      >
        {unavailable ? (
          <span key={loading ? 'reasoning' : 'saving'} className="motion-feedback flex items-center gap-1.5">
            <svg className="animate-spin w-3 h-3" viewBox="0 0 24 24" fill="none">
              <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"/>
              <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"/>
            </svg>
            <span>{loading ? translate('推理中...') : translate('保存操作中...')}</span>
          </span>
        ) : translate('执行推理')}
      </button>
    </div>
  );
};
