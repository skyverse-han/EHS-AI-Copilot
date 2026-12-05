import { translate } from '@/i18n/translate';
import React from 'react';
import ModuleSwitcher from '@/components/ModuleSwitcher';

interface BrandHeaderProps {
  onOpenSettings: () => void;
}

const BrandHeader: React.FC<BrandHeaderProps> = ({ onOpenSettings }) => {
  return (
    <div className="flex items-center justify-between mb-4">
      <ModuleSwitcher />
      <button
        onClick={onOpenSettings}
        className="w-7 h-7 flex items-center justify-center rounded-lg text-text-muted hover:text-text-primary hover:bg-bg-hover transition-colors"
        title={translate("设置")}
      >
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="12" cy="12" r="3"/><path d="M12 1v2M12 21v2M4.22 4.22l1.42 1.42M18.36 18.36l1.42 1.42M1 12h2M21 12h2M4.22 19.78l1.42-1.42M18.36 5.64l1.42-1.42"/></svg>
      </button>
    </div>
  );
};

export default BrandHeader;
