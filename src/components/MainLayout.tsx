import { translate } from '@/i18n/translate';
import React, { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Panel, PanelGroup, PanelResizeHandle, type ImperativePanelGroupHandle, type ImperativePanelHandle } from 'react-resizable-panels';
import LeftPanel from './LeftPanel';
import CenterPanel from './CenterPanel';
import { useUIStore } from '../store/uiStore';
import { RiskLeftPanel, RiskCenterPanel, RiskRightPanel } from './RiskControlModule';
import { WorkPermitLeftPanel, WorkPermitCenterPanel, WorkPermitRightPanel } from './workpermit/WorkPermitModule';
import { SafetyTrainingLeftPanel, SafetyTrainingCenterPanel, SafetyTrainingRightPanel } from './safety-training/SafetyTrainingModule';
import DocumentWorkspace from './documents/DocumentWorkspace';
import { useWorkspacePanelMotion } from './workspacePanelMotion';
import './workspacePanelMotion.css';

const RightPanel = lazy(() => import('./RightPanel'));
const SettingsDialog = lazy(() => import('./SettingsDialog'));

const workspaceComponents = {
  compliance: [LeftPanel, CenterPanel, RightPanel],
  risk_control: [RiskLeftPanel, RiskCenterPanel, RiskRightPanel],
  work_permit: [WorkPermitLeftPanel, WorkPermitCenterPanel, WorkPermitRightPanel],
  safety_training: [SafetyTrainingLeftPanel, SafetyTrainingCenterPanel, SafetyTrainingRightPanel],
} as const;

const compactQuery = '(max-width: 1099px)';
type Side = 'left' | 'right';
const panelIds = { left: 'workspace-navigation', center: 'workspace-content', right: 'workspace-details' };

function subscribeCompact(listener: () => void) {
  if (!window.matchMedia) return () => {};
  const query = window.matchMedia(compactQuery);
  query.addEventListener('change', listener);
  return () => query.removeEventListener('change', listener);
}

function isCompact() {
  return window.matchMedia?.(compactQuery).matches ?? false;
}

function hiddenPanel(hidden: boolean) {
  return hidden ? { 'aria-hidden': true as const, inert: '' } : {};
}

function hasActiveDialog() {
  return [...document.querySelectorAll('[role="dialog"], [role="alertdialog"], dialog[open]')].some(dialog =>
    !dialog.closest('[inert], [aria-hidden="true"], [hidden]')
    && dialog.getClientRects().length > 0
    && getComputedStyle(dialog).visibility === 'visible'
  );
}

const PanelFallback = () => (
  <div className="h-full bg-bg-dark flex items-center justify-center">
    <div role="status" className="text-text-muted text-sm">{translate("加载中...")}</div>
  </div>
);

function DesktopSplitter({ side, collapsed, buttonRef, onToggle, onDragging }: {
  side: Side;
  collapsed: boolean;
  buttonRef: React.RefObject<HTMLButtonElement>;
  onToggle: () => void;
  onDragging: (active: boolean) => void;
}) {
  const isLeft = side === 'left';
  const label = isLeft ? translate('导航面板') : translate('信息面板');
  const shortcut = isLeft ? 'Ctrl+B' : 'Ctrl+Shift+B';
  return (
    <div className="workspace-splitter relative flex-shrink-0 h-full">
      <PanelResizeHandle id={`workspace-resize-${side}`} className="workspace-resize cursor-col-resize" aria-label={translate(`调整${label}尺寸`)} onDragging={onDragging} />
      <button
        ref={buttonRef}
        type="button"
        onClick={onToggle}
        className="motion-control absolute top-1/2 -translate-y-1/2 z-20 w-5 h-8 flex items-center justify-center rounded-full bg-bg-card/80 border border-border text-text-muted hover:text-accent-primary hover:border-accent-primary/40 shadow-sm"
        style={{ [isLeft ? 'left' : 'right']: 0 }}
        data-workspace-toggle={side}
        aria-expanded={!collapsed}
        aria-controls={panelIds[side]}
        title={translate(`${collapsed ? '展开' : '隐藏'}${label} (${shortcut})`)}
      >
        <svg aria-hidden="true" className={`motion-switch-thumb ${isLeft === collapsed ? '' : 'rotate-180'}`} width="8" height="12" viewBox="0 0 8 12" fill="none" stroke="currentColor" strokeWidth="2">
          <polyline points="1,1 7,6 1,11" />
        </svg>
      </button>
    </div>
  );
}

const MainLayout: React.FC = () => {
  const activeModule = useUIStore(s => s.activeModule);
  const leftPanelCollapsed = useUIStore(s => s.leftPanelCollapsed);
  const rightPanelCollapsed = useUIStore(s => s.rightPanelCollapsed);
  const toggleLeftPanel = useUIStore(s => s.toggleLeftPanel);
  const toggleRightPanel = useUIStore(s => s.toggleRightPanel);
  const setShowSettings = useUIStore(s => s.setShowSettings);
  const showSettings = useUIStore(s => s.showSettings);
  const [settingsRequested, setSettingsRequested] = useState(showSettings);
  const compact = useSyncExternalStore(subscribeCompact, isCompact);
  const [compactSide, setCompactSide] = useState<Side | null>(null);
  const previousModule = useRef(activeModule);
  const previousCompact = useRef(compact);
  const compactNavigation = useRef<HTMLElement>(null);
  const navigationButton = useRef<HTMLButtonElement>(null);
  const workspaceButton = useRef<HTMLButtonElement>(null);
  const detailsButton = useRef<HTMLButtonElement>(null);
  const leftToggleButton = useRef<HTMLButtonElement>(null);
  const rightToggleButton = useRef<HTMLButtonElement>(null);
  const groupContainer = useRef<HTMLDivElement>(null);
  const groupHandle = useRef<ImperativePanelGroupHandle>(null);
  const leftPanelRef = useRef<ImperativePanelHandle>(null);
  const rightPanelRef = useRef<ImperativePanelHandle>(null);
  const { onLayout, onDragging, runWithMotion } = useWorkspacePanelMotion(groupContainer, groupHandle, compact);
  const [Left, Center, Right] = workspaceComponents[activeModule];

  const toggleDesktopPanel = useCallback((side: Side) => {
    const panel = side === 'left' ? leftPanelRef.current : rightPanelRef.current;
    if (!panel) return;
    const expanding = panel.isCollapsed();
    runWithMotion(expanding ? 'enter' : 'exit', () => {
      if (expanding) panel.expand();
      else {
        if (document.getElementById(panelIds[side])?.contains(document.activeElement)) {
          const button = side === 'left' ? leftToggleButton : rightToggleButton;
          button.current?.focus({ preventScroll: true });
        }
        panel.collapse();
      }
    });
  }, [runWithMotion]);

  useLayoutEffect(() => {
    const panel = leftPanelRef.current;
    if (leftPanelCollapsed) panel?.collapse();
    else panel?.expand();
  }, [leftPanelCollapsed]);

  useLayoutEffect(() => {
    const panel = rightPanelRef.current;
    if (rightPanelCollapsed) panel?.collapse();
    else panel?.expand();
  }, [rightPanelCollapsed]);

  useLayoutEffect(() => {
    if (previousModule.current !== activeModule) {
      previousModule.current = activeModule;
      if (compact && compactSide) {
        setCompactSide(null);
        workspaceButton.current?.focus();
      }
    }
    if (previousCompact.current !== compact) {
      previousCompact.current = compact;
      const focused = document.activeElement;
      const wasInPanel = (side: Side) => document.getElementById(panelIds[side])?.contains(focused);
      if (compact) {
        setCompactSide(wasInPanel('left') ? 'left' : wasInPanel('right') ? 'right' : null);
      } else {
        setCompactSide(null);
        if (compactNavigation.current?.contains(focused)
          || (leftPanelCollapsed && wasInPanel('left'))
          || (rightPanelCollapsed && wasInPanel('right'))) {
          document.getElementById(panelIds.center)?.focus({ preventScroll: true });
        }
      }
    }
  }, [activeModule, compact, compactSide, leftPanelCollapsed, rightPanelCollapsed]);

  if (showSettings && !settingsRequested) setSettingsRequested(true);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || !event.ctrlKey || event.altKey || event.metaKey || event.repeat) return;
      if (event.key !== ',' && event.key.toLowerCase() !== 'b') return;
      event.preventDefault();
      if (hasActiveDialog()) return;
      if (event.key === ',') {
        setShowSettings(true);
        return;
      }
      const side = event.shiftKey ? 'right' : 'left';
      if (compact) {
        setCompactSide(compactSide === side ? null : side);
        const button = compactSide === side ? workspaceButton : side === 'left' ? navigationButton : detailsButton;
        button.current?.focus();
      } else toggleDesktopPanel(side);
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [compact, compactSide, toggleDesktopPanel, setShowSettings]);

  const compactButton = 'motion-control min-h-10 min-w-0 px-2 rounded-lg text-center text-sm font-medium leading-tight text-text-muted hover:bg-bg-hover hover:text-text-primary aria-pressed:bg-bg-active aria-pressed:text-text-heading';

  return (
    <div
      className="h-dvh w-full flex flex-col overflow-hidden bg-bg-dark"
      onKeyDown={event => {
        if (!compact || !compactSide || event.defaultPrevented || event.key !== 'Escape') return;
        event.preventDefault();
        setCompactSide(null);
        workspaceButton.current?.focus();
      }}
    >
      <nav ref={compactNavigation} aria-label={translate("工作区面板")} className="workspace-compact-navigation shrink-0 items-center gap-1 border-b border-border bg-bg-darkest px-2 py-1">
        <button ref={navigationButton} type="button" className={compactButton} aria-pressed={compactSide === 'left'} aria-controls={panelIds.left} onClick={() => setCompactSide(compactSide === 'left' ? null : 'left')}>{translate("导航")}</button>
        <button ref={workspaceButton} type="button" className={compactButton} aria-pressed={compactSide === null} aria-controls={panelIds.center} onClick={() => setCompactSide(null)}>{translate("工作区")}</button>
        <button ref={detailsButton} type="button" className={compactButton} aria-pressed={compactSide === 'right'} aria-controls={panelIds.right} onClick={() => setCompactSide(compactSide === 'right' ? null : 'right')}>{translate("详情")}</button>
        <button type="button" className={`ml-auto ${compactButton}`} onClick={() => setShowSettings(true)}>{translate("设置")}</button>
      </nav>

      <div ref={groupContainer} className="min-h-0 flex-1">
        <PanelGroup ref={groupHandle} direction="horizontal" autoSaveId="compliance-vault-layout" onLayout={onLayout} className="relative">
          <Panel
            ref={leftPanelRef}
            className="workspace-side workspace-panel"
            data-compact-active={compact && compactSide === 'left'}
            {...hiddenPanel(compact ? compactSide !== 'left' : leftPanelCollapsed)}
            defaultSize={20}
            minSize={14}
            collapsedSize={0}
            collapsible
            onCollapse={() => { if (!useUIStore.getState().leftPanelCollapsed) toggleLeftPanel(); }}
            onExpand={() => { if (useUIStore.getState().leftPanelCollapsed) toggleLeftPanel(); }}
          >
            <section id={panelIds.left} aria-label={translate("导航")} className="workspace-panel-body h-full">
              <Left />
            </section>
          </Panel>
          <DesktopSplitter side="left" collapsed={leftPanelCollapsed} buttonRef={leftToggleButton} onToggle={() => toggleDesktopPanel('left')} onDragging={onDragging} />

          <Panel
            className="workspace-center workspace-panel"
            data-compact-active={compact && compactSide === null}
            {...hiddenPanel(compact && compactSide !== null)}
            defaultSize={48}
            minSize={30}
          >
            <main id={panelIds.center} aria-label={translate("工作区")} className="workspace-panel-body h-full" tabIndex={-1}>
              <Center />
            </main>
          </Panel>

          <DesktopSplitter side="right" collapsed={rightPanelCollapsed} buttonRef={rightToggleButton} onToggle={() => toggleDesktopPanel('right')} onDragging={onDragging} />
          <Panel
            ref={rightPanelRef}
            className="workspace-side workspace-panel"
            data-compact-active={compact && compactSide === 'right'}
            {...hiddenPanel(compact ? compactSide !== 'right' : rightPanelCollapsed)}
            defaultSize={32}
            minSize={20}
            collapsedSize={0}
            collapsible
            onCollapse={() => { if (!useUIStore.getState().rightPanelCollapsed) toggleRightPanel(); }}
            onExpand={() => { if (useUIStore.getState().rightPanelCollapsed) toggleRightPanel(); }}
          >
            <section id={panelIds.right} aria-label={translate("详情")} className="workspace-panel-body h-full">
              <Suspense fallback={<PanelFallback />}>
                <Right />
              </Suspense>
            </section>
          </Panel>
        </PanelGroup>
      </div>

      {settingsRequested && (
        <Suspense fallback={null}>
          <SettingsDialog />
        </Suspense>
      )}
      <DocumentWorkspace />
    </div>
  );
};

export default MainLayout;
