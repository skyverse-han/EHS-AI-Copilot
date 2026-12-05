import { translate } from '@/i18n/translate';
import React, { useId, useRef } from 'react';
import { CompanyInfo } from '@/store/companyStore';
import { Presence } from '../ui/Presence';
import { useBusinessOperation } from '../ui/useBusinessOperation';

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
  const trigger = useRef<HTMLButtonElement>(null);
  const menuId = useId();
  const switchOperation = useBusinessOperation();

  function closeMenuAndFocus() {
    onToggleMenu();
    trigger.current?.focus({ preventScroll: true });
  }

  function switchToCompany(id: string) {
    if (switchOperation.busy) return;
    void switchOperation.run(async isCurrent => {
      await onSwitch(id);
      if (isCurrent()) onToggleMenu();
    }, translate('切换企业失败'));
  }

  return (
    <div className="relative mb-2" onKeyDown={event => {
      if (event.key !== 'Escape' || (!showMenu && !event.repeat)) return;
      event.preventDefault();
      event.stopPropagation();
      if (showMenu) closeMenuAndFocus();
    }}>
      <button ref={trigger} type="button" onClick={onToggleMenu} aria-expanded={showMenu} aria-controls={showMenu ? menuId : undefined}
        className={`motion-control w-full flex items-center justify-between px-3 py-2 rounded-xl bg-bg-dark border border-border hover:bg-bg-hover ${showMenu ? 'relative z-50' : ''}`}>
        <div className="flex items-center gap-2 min-w-0">
          <div aria-hidden="true" className="w-6 h-6 rounded-lg flex items-center justify-center text-white text-[10px] font-bold flex-shrink-0" style={{ background: 'var(--brand-gradient)' }}>
            {(activeCompany?.name || 'C')[0]}
          </div>
          <span className="text-xs font-medium text-text-primary truncate">{activeCompany?.name || translate('未选择公司')}</span>
        </div>
        <svg aria-hidden="true" className={`w-3 h-3 text-text-muted motion-switch-thumb ${showMenu ? 'rotate-180' : ''}`} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
          <polyline points="6,9 12,15 18,9" />
        </svg>
      </button>

      {showMenu && <div className="fixed inset-0 z-40" onClick={closeMenuAndFocus} />}
      <Presence id={menuId} show={showMenu} className="absolute bottom-full left-0 right-0 mb-1 z-50 bg-bg-darkest border border-border rounded-xl shadow-lg py-1.5 max-h-48 overflow-y-auto">
            {switchOperation.error && <p role="alert" className="motion-feedback px-3 py-2 text-xs text-danger">{switchOperation.error}</p>}
            {companies.map(c => {
              const isActive = c.id === activeCompany?.id;
              return (
                <div key={c.id} className="flex items-center">
                  <button
                    type="button"
                    aria-disabled={switchOperation.busy || undefined}
                    aria-busy={switchOperation.busy || undefined}
                    onClick={() => { if (!isActive) switchToCompany(c.id); }}
                    className={`motion-control flex-1 flex items-center gap-2 px-3 py-2 text-xs aria-disabled:opacity-50 ${
                      isActive ? 'bg-bg-active text-text-primary' : 'text-text-secondary hover:bg-bg-hover'
                    }`}>
                    <div aria-hidden="true" className="w-5 h-5 rounded flex items-center justify-center text-white text-[9px] font-bold flex-shrink-0" style={{ background: 'var(--brand-gradient)' }}>
                      {c.name[0]}
                    </div>
                    <span className="truncate">{c.name}</span>
                    {isActive && <span aria-hidden="true" className="ml-auto text-accent-primary">✓</span>}
                  </button>
                  {!isActive && (
                    <button
                      type="button"
                      onClick={(e) => { e.stopPropagation(); onDeleteCompany(c); }}
                      className="motion-control px-2 py-2 text-text-muted hover:text-danger hover:bg-danger/10"
                      aria-label={translate(`删除 ${c.name}`)}
                      title={translate(`删除 ${c.name}`)}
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
            <button type="button" onClick={onAddCompany}
              className="motion-control w-full flex items-center gap-2 px-3 py-2 text-xs text-text-muted hover:text-text-primary hover:bg-bg-hover">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>
              </svg>
              {translate("新增公司")}
            </button>
      </Presence>
    </div>
  );
};

export default CompanySwitcher;
