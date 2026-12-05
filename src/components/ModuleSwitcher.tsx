import { translate } from '@/i18n/translate';
import React, { useState, useRef, useEffect, useId } from 'react';
import { useUIStore, ActiveModule, MODULE_CONFIG } from '../store/uiStore';
import { Presence } from './ui/Presence';

const ModuleIcon: React.FC<{ icon: string; className?: string }> = ({ icon, className = '' }) => {
  if (icon === 'shield') {
    return (
      <svg className={className} width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
        <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>
      </svg>
    );
  }
  if (icon === 'alert-triangle') {
    return (
      <svg className={className} width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
        <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/>
        <line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/>
      </svg>
    );
  }
  if (icon === 'clipboard-check') {
    return (
      <svg className={className} width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
        <path d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2"/>
        <rect x="9" y="3" width="6" height="4" rx="1"/>
        <path d="M9 14l2 2 4-4"/>
      </svg>
    );
  }
  if (icon === 'graduation-cap') {
    return (
      <svg className={className} width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
        <path d="M22 10l-10-5L2 10l10 5 10-5z"/>
        <path d="M6 12v5c3 3 9 3 12 0v-5"/>
      </svg>
    );
  }
  return null;
};

const ModuleSwitcher: React.FC = () => {
  const [open, setOpen] = useState(false);
  const [anchor, setAnchor] = useState({ top: 0, left: 0, maxHeight: 240 });
  const ref = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const listId = useId();
  const activeModule = useUIStore(s => s.activeModule);
  const setActiveModule = useUIStore(s => s.setActiveModule);

  function updateAnchor() {
    const rect = trigger.current?.getBoundingClientRect();
    if (!rect) return;
    const top = rect.bottom + 4;
    setAnchor({ top, left: Math.max(8, Math.min(rect.left, window.innerWidth - 264)), maxHeight: window.innerHeight - top - 8 });
  }

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    if (!open) return;
    document.addEventListener('pointerdown', handleClickOutside);
    window.addEventListener('resize', updateAnchor);
    return () => {
      document.removeEventListener('pointerdown', handleClickOutside);
      window.removeEventListener('resize', updateAnchor);
    };
  }, [open]);

  const handleSelect = (module: ActiveModule) => {
    setOpen(false);
    if (module !== activeModule) {
      setActiveModule(module);
      document.getElementById('workspace-content')?.focus({ preventScroll: true });
    } else trigger.current?.focus();
  };

  return (
    <div
      ref={ref}
      className="relative min-w-0"
      onBlur={event => {
        if (event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}
      onKeyDown={event => {
        if (!open || event.key !== 'Escape') return;
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
        trigger.current?.focus();
      }}
    >
      <button
        ref={trigger}
        type="button"
        onClick={() => {
          if (!open) updateAnchor();
          setOpen(!open);
        }}
        className="motion-control flex min-w-0 max-w-full items-center gap-1.5 px-1.5 py-1 -ml-1.5 rounded-lg hover:bg-bg-hover"
        title={translate("切换功能模块")}
        aria-label={translate("切换功能模块")}
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
      >
        <div className="w-7 h-7 shrink-0 rounded-lg flex items-center justify-center bg-gradient-brand">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="white" strokeWidth="2.5">
            <path d="M9 12l2 2 4-4"/><rect x="3" y="3" width="18" height="18" rx="2"/>
          </svg>
        </div>
        <span className="truncate text-sm font-semibold text-text-heading tracking-tight">EHS management system</span>
        <svg
          className={`w-3 h-3 shrink-0 text-text-muted motion-switch-thumb ${open ? 'rotate-180' : ''}`}
          viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
        >
          <polyline points="6 9 12 15 18 9"/>
        </svg>
      </button>

      <Presence
        show={open}
        id={listId}
        className="motion-surface fixed w-max min-w-64 max-w-[min(22rem,calc(100vw-1rem))] overflow-y-auto bg-bg-card border border-border rounded-xl shadow-claude-lg z-40 py-1.5"
        style={anchor}
      >
          <div className="px-3 py-1.5 text-xs text-text-muted font-medium">{translate("功能模块")}</div>
          {(Object.keys(MODULE_CONFIG) as ActiveModule[]).map(key => {
            const mod = MODULE_CONFIG[key];
            const isActive = key === activeModule;
            return (
              <button
                key={key}
                onClick={() => handleSelect(key)}
                type="button"
                aria-current={isActive ? 'true' : undefined}
                className={`motion-control w-full flex items-center gap-2.5 px-3 py-2 text-sm ${
                  isActive
                    ? 'bg-accent-primary/10 text-accent-primary'
                    : 'text-text-secondary hover:bg-bg-hover hover:text-text-primary'
                }`}
              >
                <ModuleIcon
                  icon={mod.icon}
                  className={isActive ? 'text-accent-primary' : 'text-text-muted'}
                />
                <span className="min-w-0 flex-1 break-words text-left leading-snug">{translate(mod.label)}</span>
                {isActive && (
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                    <polyline points="20 6 9 17 4 12"/>
                  </svg>
                )}
              </button>
            );
          })}
      </Presence>
    </div>
  );
};

export default ModuleSwitcher;
