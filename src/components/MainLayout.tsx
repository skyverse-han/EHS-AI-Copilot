import React, { useEffect } from 'react';
import { Panel, PanelGroup, PanelResizeHandle } from 'react-resizable-panels';
import LeftPanel from './LeftPanel';
import CenterPanel from './CenterPanel';
import RightPanel from './RightPanel';
import SettingsDialog from './SettingsDialog';
import { useUIStore } from '../store/uiStore';
import { useRegulationStore } from '../store/regulationStore';
import { useGraphStore } from '../store/graphStore';

const MainLayout: React.FC = () => {
  const { leftPanelCollapsed, rightPanelCollapsed, toggleLeftPanel, toggleRightPanel, setShowSettings } = useUIStore();
  const { regulationFiles, articlesMap } = useRegulationStore();
  const { buildGraphFromData } = useGraphStore();

  // 构建图谱数据
  useEffect(() => {
    if (regulationFiles.length > 0) {
      buildGraphFromData(regulationFiles, articlesMap);
    }
  }, [regulationFiles, articlesMap, buildGraphFromData]);

  // 键盘快捷键
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.key === 'b') {
        e.preventDefault();
        toggleLeftPanel();
      }
      if (e.ctrlKey && e.shiftKey && e.key === 'B') {
        e.preventDefault();
        toggleRightPanel();
      }
      if (e.ctrlKey && e.key === ',') {
        e.preventDefault();
        setShowSettings(true);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [toggleLeftPanel, toggleRightPanel, setShowSettings]);

  return (
    <div className="h-screen w-screen overflow-hidden">
      <PanelGroup direction="horizontal" autoSaveId="compliance-vault-layout">
        {!leftPanelCollapsed && (
          <>
            <Panel defaultSize={18} minSize={12} collapsible>
              <LeftPanel />
            </Panel>
            <PanelResizeHandle className="w-1 bg-divider hover:bg-accent-primary transition-colors cursor-col-resize" />
          </>
        )}

        <Panel defaultSize={leftPanelCollapsed && rightPanelCollapsed ? 100 : rightPanelCollapsed ? 82 : 50} minSize={30}>
          <CenterPanel />
        </Panel>

        {!rightPanelCollapsed && (
          <>
            <div className="relative">
              <PanelResizeHandle className="w-1 bg-divider hover:bg-accent-primary transition-colors cursor-col-resize" />
              <button
                onClick={toggleRightPanel}
                className="absolute top-1/2 -translate-y-1/2 -right-3 w-5 h-8 flex items-center justify-center bg-bg-dark rounded-r border border-l-0 border-border text-text-secondary hover:bg-bg-hover transition-colors z-10 text-xs"
                title={rightPanelCollapsed ? '展开关系图谱' : '隐藏关系图谱'}
              >
                {rightPanelCollapsed ? '◀' : '▶'}
              </button>
            </div>
            <Panel defaultSize={32} minSize={20} collapsible>
              <RightPanel />
            </Panel>
          </>
        )}
      </PanelGroup>

      {/* 左侧面板折叠按钮 */}
      {leftPanelCollapsed && (
        <button
          onClick={toggleLeftPanel}
          className="fixed left-0 top-1/2 -translate-y-1/2 w-5 h-8 flex items-center justify-center bg-bg-dark rounded-r border border-l-0 border-border text-text-secondary hover:bg-bg-hover transition-colors z-10 text-xs"
          title="展开法规面板"
        >
          ▶
        </button>
      )}

      <SettingsDialog />
    </div>
  );
};

export default MainLayout;
