import React from 'react';

interface TabSwitcherProps {
  activeGroup: 'regulations' | 'reports';
  onChange: (group: 'regulations' | 'reports') => void;
}

const TabSwitcher: React.FC<TabSwitcherProps> = ({ activeGroup, onChange }) => {
  return (
    <div className="flex bg-bg-dark rounded-xl p-0.5 mb-3">
      <button
        onClick={() => onChange('regulations')}
        className={`flex-1 px-3 py-1.5 rounded-lg text-xs font-medium transition-all ${
          activeGroup === 'regulations'
            ? 'bg-bg-card text-text-heading shadow-sm'
            : 'text-text-muted hover:text-text-secondary'
        }`}
      >
        法规文件
      </button>
      <button
        onClick={() => onChange('reports')}
        className={`flex-1 px-3 py-1.5 rounded-lg text-xs font-medium transition-all ${
          activeGroup === 'reports'
            ? 'bg-bg-card text-text-heading shadow-sm'
            : 'text-text-muted hover:text-text-secondary'
        }`}
      >
        合规报告
      </button>
    </div>
  );
};

export default TabSwitcher;
