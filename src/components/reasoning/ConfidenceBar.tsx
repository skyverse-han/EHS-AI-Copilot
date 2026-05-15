import React from 'react';

interface ConfidenceBarProps {
  value: number;
}

export const ConfidenceBar: React.FC<ConfidenceBarProps> = ({ value }) => {
  const gradient = value >= 80
    ? 'linear-gradient(90deg, #34d399, #22d3ee)'
    : value >= 50
      ? 'linear-gradient(90deg, #60a5fa, #a78bfa)'
      : 'linear-gradient(90deg, #fbbf24, #d97706)';

  return (
    <div className="flex items-center gap-2 flex-1">
      <div className="flex-1 h-1.5 bg-bg-dark rounded-full overflow-hidden max-w-[120px]">
        <div 
          className="h-full rounded-full" 
          style={{ width: `${Math.max(value, 2)}%`, background: gradient }} 
        />
      </div>
      <span className="text-xs font-medium text-text-primary">{value}%</span>
    </div>
  );
};
