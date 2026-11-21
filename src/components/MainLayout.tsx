import React, { useEffect, useRef, useCallback, Suspense, lazy } from 'react';
import { Panel, PanelGroup, PanelResizeHandle, ImperativePanelHandle } from 'react-resizable-panels';
import LeftPanel from './LeftPanel';
import CenterPanel from './CenterPanel';
import { useUIStore } from '../store/uiStore';
import { RiskLeftPanel, RiskCenterPanel, RiskRightPanel } from './RiskControlModule';
import { WorkPermitLeftPanel, WorkPermitCenterPanel, WorkPermitRightPanel } from './workpermit/WorkPermitModule';
import { SafetyTrainingLeftPanel, SafetyTrainingCenterPanel, SafetyTrainingRightPanel } from './safety-training/SafetyTrainingModule';
import DocumentWorkspace from './documents/DocumentWorkspace';

// Lazy-load heavy components
const RightPanel = lazy(() => import('./RightPanel'));
const SettingsDialog = lazy(() => import('./SettingsDialog'));

const PanelFallback = () => (
  <div className="h-full bg-bg-dark flex items-center justify-center">
    <div className="text-text-muted text-sm">加载中...</div>
  </div>
);

const MainLayout: React.FC = () => {
  const { activeModule, leftPanelCollapsed, rightPanelCollapsed, toggleLeftPanel, toggleRightPanel, setShowSettings, showSettings } = useUIStore();

  const leftPanelRef = useRef<ImperativePanelHandle>(null);
  const rightPanelRef = useRef<ImperativePanelHandle>(null);

  useEffect(() => {
    if (leftPanelRef.current) {
      leftPanelCollapsed ? leftPanelRef.current.collapse() : leftPanelRef.current.expand();
    }
  }, [leftPanelCollapsed]);

  useEffect(() => {
    if (rightPanelRef.current) {
      rightPanelCollapsed ? rightPanelRef.current.collapse() : rightPanelRef.current.expand();
    }
  }, [rightPanelCollapsed]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.key === 'b') { e.preventDefault(); toggleLeftPanel(); }
      if (e.ctrlKey && e.shiftKey && e.key === 'B') { e.preventDefault(); toggleRightPanel(); }
      if (e.ctrlKey && e.key === ',') { e.preventDefault(); setShowSettings(true); }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [toggleLeftPanel, toggleRightPanel, setShowSettings]);

  const handleLeftPanelCollapse = useCallback(() => { if (!leftPanelCollapsed) toggleLeftPanel(); }, [leftPanelCollapsed, toggleLeftPanel]);
  const handleRightPanelCollapse = useCallback(() => { if (!rightPanelCollapsed) toggleRightPanel(); }, [rightPanelCollapsed, toggleRightPanel]);

  return (
    <div className="h-screen w-screen overflow-hidden bg-bg-dark">
      <PanelGroup direction="horizontal" autoSaveId="compliance-vault-layout">
        <Panel ref={leftPanelRef} defaultSize={20} minSize={14} collapsedSize={0} collapsible
          onCollapse={handleLeftPanelCollapse} onExpand={() => { if (leftPanelCollapsed) toggleLeftPanel(); }}>
          {activeModule === 'risk_control' ? <RiskLeftPanel /> :
           activeModule === 'work_permit' ? <WorkPermitLeftPanel /> :
           activeModule === 'safety_training' ? <SafetyTrainingLeftPanel /> :
           <LeftPanel />}
        </Panel>

        <div className="relative flex-shrink-0">
          <PanelResizeHandle className="w-[3px] bg-transparent hover:bg-accent-primary/40 transition-colors cursor-col-resize" />
          <button onClick={toggleLeftPanel}
            className="absolute top-1/2 -translate-y-1/2 z-20 w-5 h-8 flex items-center justify-center rounded-full bg-bg-card/80 backdrop-blur-sm border border-border text-text-muted hover:text-accent-primary hover:border-accent-primary/40 transition-all shadow-sm"
            style={{ [leftPanelCollapsed ? 'left' : 'right']: -10 }}
            title={leftPanelCollapsed ? '展开面板 (Ctrl+B)' : '隐藏面板 (Ctrl+B)'}>
            <svg width="8" height="12" viewBox="0 0 8 12" fill="none" stroke="currentColor" strokeWidth="2">
              {leftPanelCollapsed ? <polyline points="1,1 7,6 1,11" /> : <polyline points="7,1 1,6 7,11" />}
            </svg>
          </button>
        </div>

        <Panel defaultSize={48} minSize={30}>
          {activeModule === 'risk_control' ? <RiskCenterPanel /> :
           activeModule === 'work_permit' ? <WorkPermitCenterPanel /> :
           activeModule === 'safety_training' ? <SafetyTrainingCenterPanel /> :
           <CenterPanel />}
        </Panel>

        <div className="relative flex-shrink-0">
          <PanelResizeHandle className="w-[3px] bg-transparent hover:bg-accent-primary/40 transition-colors cursor-col-resize" />
          <button onClick={toggleRightPanel}
            className="absolute top-1/2 -translate-y-1/2 z-20 w-5 h-8 flex items-center justify-center rounded-full bg-bg-card/80 backdrop-blur-sm border border-border text-text-muted hover:text-accent-primary hover:border-accent-primary/40 transition-all shadow-sm"
            style={{ [rightPanelCollapsed ? 'right' : 'left']: -10 }}
            title={rightPanelCollapsed ? '展开信息面板 (Ctrl+Shift+B)' : '隐藏信息面板 (Ctrl+Shift+B)'}>
            <svg width="8" height="12" viewBox="0 0 8 12" fill="none" stroke="currentColor" strokeWidth="2">
              {rightPanelCollapsed ? <polyline points="7,1 1,6 7,11" /> : <polyline points="1,1 7,6 1,11" />}
            </svg>
          </button>
        </div>

        <Panel ref={rightPanelRef} defaultSize={32} minSize={20} collapsedSize={0} collapsible
          onCollapse={handleRightPanelCollapse} onExpand={() => { if (rightPanelCollapsed) toggleRightPanel(); }}>
          <Suspense fallback={<PanelFallback />}>
            {activeModule === 'risk_control' ? <RiskRightPanel /> :
             activeModule === 'work_permit' ? <WorkPermitRightPanel /> :
             activeModule === 'safety_training' ? <SafetyTrainingRightPanel /> :
             <RightPanel />}
          </Suspense>
        </Panel>
      </PanelGroup>

      {showSettings && (
        <Suspense fallback={null}>
          <SettingsDialog />
        </Suspense>
      )}
      <DocumentWorkspace />
    </div>
  );
};

export default MainLayout;
