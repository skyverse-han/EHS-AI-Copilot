import { translate } from '@/i18n/translate';
import React from 'react';
import { useLocaleStore } from '@/store/localeStore';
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
  useLocaleStore(s => s.language);
  return (
    <article
      aria-label={translate(`${file.regulationName}，${file.articleCount} 条款`)}
      onContextMenu={onContextMenu}
      className={`mb-1 relative rounded-xl border border-l-2 p-2 pr-9 transition-colors ${
        isActive
          ? 'border-border border-l-accent-primary bg-bg-active shadow-sm'
          : isSelected
            ? 'border-accent-primary/15 bg-accent-primary/5'
            : 'border-transparent hover:bg-bg-hover'
      }`}
    >
      {/* Checkbox */}
      <div className="absolute top-2 left-1.5 z-10 grid size-6 place-items-center" onClick={onToggleSelect}>
        <input
          type="checkbox"
          checked={isSelected}
          aria-label={translate(`选择 ${file.regulationName}`)}
          onChange={() => {}}
          className="w-3.5 h-3.5 rounded border-border text-accent-primary focus:ring-accent-primary/50 cursor-pointer"
        />
      </div>
      <button type="button" aria-current={isActive || undefined} className="block w-full min-w-0 rounded text-left cursor-pointer" onClick={onClick}>
        <span className="ml-6 flex items-center justify-between">
          <span className="font-medium text-text-primary text-[13px] truncate flex-1 leading-tight" title={file.regulationName}>
            {file.regulationName}
          </span>
          {isOpen && (
            <span className="motion-feedback w-1.5 h-1.5 rounded-full flex-shrink-0 ml-1.5" style={{ background: 'var(--brand-gradient)' }} />
          )}
        </span>
      </button>
      <button type="button" title={translate("法规操作")} aria-label={translate(`${file.regulationName} 的操作`)} aria-haspopup="true" onClick={onContextMenu} className="motion-control absolute top-1 right-1 grid size-7 place-items-center rounded-md text-text-muted hover:bg-bg-hover hover:text-text-primary">
        <span aria-hidden="true">⋯</span>
      </button>
      <div className="pl-6">
        <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 mt-1">
          {file.categoryName && (
            <CategoryBadge categoryName={file.categoryName} size="sm" />
          )}
          <span className="text-[11px] text-text-muted">
            {file.articleCount} {translate("条款 ·")} <span key={file.complianceRate} className="motion-number">{file.complianceRate.toFixed(1)}%</span>
          </span>
        </div>
        <div className="mt-2 h-1 bg-bg-dark rounded-full overflow-hidden">
          <div
            className="motion-meter h-full rounded-full"
            style={{
              transform: `scaleX(${file.complianceRate / 100})`,
              background: file.complianceRate >= 80
                ? 'linear-gradient(90deg, #34d399, #22d3ee)'
                : file.complianceRate >= 50
                  ? 'linear-gradient(90deg, #fbbf24, #d97706)'
                  : 'linear-gradient(90deg, #f87171, #db2777)',
            }}
          />
        </div>
      </div>
    </article>
  );
};

function areEqual(prev: RegulationFileCardProps, next: RegulationFileCardProps) {
  return (
    prev.file === next.file &&
    prev.isSelected === next.isSelected &&
    prev.isActive === next.isActive &&
    prev.isOpen === next.isOpen
  );
}

export default React.memo(RegulationFileCard, areEqual);
