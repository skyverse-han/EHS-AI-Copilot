import React from 'react';
import { RegulationFile } from '@/types';
import CategoryBadge from '@/components/CategoryBadge';

interface RegulationFileCardProps {
  file: RegulationFile;
  isSelected: boolean;
  isActive: boolean;
  isOpen: string | null;
  onClick: () => void;
  onContextMenu: (e: React.MouseEvent) => void;
  onToggleSelect: (e: React.MouseEvent) => void;
}

const RegulationFileCard: React.FC<RegulationFileCardProps> = ({
  file,
  isSelected,
  isActive,
  isOpen,
  onClick,
  onContextMenu,
  onToggleSelect,
}) => {
  return (
    <div
      onClick={onClick}
      onContextMenu={onContextMenu}
      className={`mb-1 p-3 rounded-xl cursor-pointer transition-all group relative ${
        isActive
          ? 'bg-bg-active shadow-sm'
          : isSelected
            ? 'bg-accent-primary/5 border border-accent-primary/15'
            : 'hover:bg-bg-hover'
      }`}
      style={isActive ? {
        borderLeft: '2px solid',
        borderImage: 'var(--brand-gradient) 1',
      } : undefined}
    >
      {/* Checkbox */}
      <div
        className="absolute top-3 left-2 z-10"
        onClick={onToggleSelect}
      >
        <input
          type="checkbox"
          checked={isSelected}
          onChange={() => {}}
          className="w-3.5 h-3.5 rounded border-border text-accent-primary focus:ring-accent-primary/50 cursor-pointer"
        />
      </div>
      <div className="pl-5">
        <div className="flex items-center justify-between">
          <div className="font-medium text-text-primary text-[13px] truncate flex-1 leading-tight" title={file.regulationName}>
            {file.regulationName}
          </div>
          {isOpen && (
            <div className="w-1.5 h-1.5 rounded-full flex-shrink-0 ml-1.5" style={{ background: 'var(--brand-gradient)' }} />
          )}
        </div>
        <div className="flex items-center gap-1.5 mt-1">
          {file.categoryName && (
            <CategoryBadge categoryName={file.categoryName} size="sm" />
          )}
          <span className="text-[11px] text-text-muted">
            {file.articleCount} 条款 · {file.complianceRate.toFixed(1)}%
          </span>
        </div>
        <div className="mt-2 h-1 bg-bg-dark rounded-full overflow-hidden">
          <div
            className="h-full rounded-full transition-all"
            style={{
              width: `${Math.max(file.complianceRate, 2)}%`,
              background: file.complianceRate >= 80
                ? 'linear-gradient(90deg, #34d399, #22d3ee)'
                : file.complianceRate >= 50
                  ? 'linear-gradient(90deg, #fbbf24, #d97706)'
                  : 'linear-gradient(90deg, #f87171, #db2777)',
            }}
          />
        </div>
      </div>
    </div>
  );
};

function areEqual(prev: RegulationFileCardProps, next: RegulationFileCardProps) {
  return (
    prev.file.id === next.file.id &&
    prev.isSelected === next.isSelected &&
    prev.isActive === next.isActive &&
    prev.isOpen === next.isOpen
  );
}

export default React.memo(RegulationFileCard, areEqual);
