import React from 'react';
import { CompanyInfo } from '@/store/companyStore';
import { Presence } from '../ui/Presence';

interface CompanySwitcherProps {
  activeCompany: CompanyInfo | null;
  companies: CompanyInfo[];
  showMenu: boolean;
  onToggleMenu: () => void;
  onSwitch: (id: string) => void;
  onDeleteCompany: (company: CompanyInfo) => void;
  onAddCompany: () => void;
}

const CompanySwitcher: React.FC<CompanySwitcherProps> = ({
  activeCompany,
  companies,
  showMenu,
  onToggleMenu,
  onSwitch,
  onDeleteCompany,
  onAddCompany,
}) => {
  return (
    <div className="relative mb-2">
      <button onClick={onToggleMenu} aria-expanded={showMenu}
        className="w-full flex items-center justify-between px-3 py-2 rounded-xl bg-bg-dark border border-border hover:bg-bg-hover transition-colors">
        <div className="flex items-center gap-2 min-w-0">
          <div className="w-6 h-6 rounded-lg flex items-center justify-center text-white text-[10px] font-bold flex-shrink-0" style={{ background: 'var(--brand-gradient)' }}>
            {(activeCompany?.name || 'C')[0]}
          </div>
          <span className="text-xs font-medium text-text-primary truncate">{activeCompany?.name || '未选择公司'}</span>
        </div>
        <svg className={`w-3 h-3 text-text-muted transition-transform ${showMenu ? 'rotate-180' : ''}`} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
          <polyline points="6,9 12,15 18,9" />
        </svg>
      </button>

      {showMenu && <div className="fixed inset-0 z-40" onClick={onToggleMenu} />}
      <Presence show={showMenu} className="absolute bottom-full left-0 right-0 mb-1 z-50 bg-bg-darkest border border-border rounded-xl shadow-lg py-1.5 max-h-48 overflow-y-auto"
        onKeyDown={event => { if (event.key === 'Escape') onToggleMenu(); }}>
            {companies.map(c => {
              const isActive = c.id === activeCompany?.id;
              return (
                <div key={c.id} className="flex items-center">
                  <button
                    onClick={() => { if (!isActive) { onSwitch(c.id); } onToggleMenu(); }}
                    className={`flex-1 flex items-center gap-2 px-3 py-2 text-xs transition-colors ${
                      isActive ? 'bg-bg-active text-text-primary' : 'text-text-secondary hover:bg-bg-hover'
                    }`}>
                    <div className="w-5 h-5 rounded flex items-center justify-center text-white text-[9px] font-bold flex-shrink-0" style={{ background: 'var(--brand-gradient)' }}>
                      {c.name[0]}
                    </div>
                    <span className="truncate">{c.name}</span>
                    {isActive && <span className="ml-auto text-accent-primary">✓</span>}
                  </button>
                  {!isActive && (
                    <button
                      onClick={(e) => { e.stopPropagation(); onDeleteCompany(c); }}
                      className="px-2 py-2 text-text-muted hover:text-danger hover:bg-danger/10 transition-colors"
                      title="删除公司"
                    >
                      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                        <line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>
                      </svg>
                    </button>
                  )}
                </div>
              );
            })}
            <div className="border-t border-border my-1" />
            <button onClick={onAddCompany}
              className="w-full flex items-center gap-2 px-3 py-2 text-xs text-text-muted hover:text-text-primary hover:bg-bg-hover transition-colors">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>
              </svg>
              新增公司
            </button>
      </Presence>
    </div>
  );
};

export default CompanySwitcher;
