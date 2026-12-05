import { translate } from '@/i18n/translate';
import React from 'react';

interface ReportsToolbarProps {
  onGenerateEnterpriseReport: () => void;
}

const ReportsToolbar: React.FC<ReportsToolbarProps> = ({ onGenerateEnterpriseReport }) => {
  return (
    <button
      onClick={onGenerateEnterpriseReport}
      className="w-full px-3 py-2 rounded-xl text-sm font-medium text-white transition-all hover:opacity-90 active:opacity-80"
      style={{ background: 'var(--brand-gradient)' }}
    >
      {translate("生成企业整体报告")}
    </button>
  );
};

export default ReportsToolbar;
