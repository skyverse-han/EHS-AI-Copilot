import React, { useState, useRef } from 'react';
import { Panel, PanelGroup, PanelResizeHandle } from 'react-resizable-panels';
import LeftPanel from './LeftPanel';
import CenterPanel from './CenterPanel';
import RightPanel from './RightPanel';

const MainLayout: React.FC = () => {
  const [isRightPanelCollapsed, setIsRightPanelCollapsed] = useState(false);
  const rightPanelRef = useRef<HTMLDivElement>(null);

  const handleToggleRightPanel = () => {
    // 直接切换状态并更新UI
    setIsRightPanelCollapsed(!isRightPanelCollapsed);
  };

  return (
    <div className="h-screen w-screen overflow-hidden">
      <PanelGroup direction="horizontal" autoSaveId="compliance-vault-layout">
        <Panel defaultSize={18} minSize={12} collapsible>
          <LeftPanel />
        </Panel>
        <PanelResizeHandle className="w-1 bg-divider hover:bg-accent-primary transition-colors" />
        <Panel 
          defaultSize={isRightPanelCollapsed ? 82 : 50} 
          minSize={40}
        >
          <CenterPanel />
        </Panel>
        <div className="relative">
          <PanelResizeHandle 
            className="w-1 bg-divider hover:bg-accent-primary transition-colors cursor-pointer"
          />
          <button
            onClick={handleToggleRightPanel}
            className="absolute top-1/2 -translate-y-1/2 -right-4 w-6 h-6 flex items-center justify-center bg-bg-dark rounded-full border border-border text-text-secondary hover:bg-bg-hover transition-colors z-10"
            title={isRightPanelCollapsed ? '展开关系图谱' : '隐藏关系图谱'}
          >
            {isRightPanelCollapsed ? '←' : '→'}
          </button>
        </div>
        {!isRightPanelCollapsed && (
          <Panel 
            ref={rightPanelRef}
            id="right"
            defaultSize={32} 
            minSize={20} 
            collapsible
          >
            <RightPanel />
          </Panel>
        )}
      </PanelGroup>
    </div>
  );
};

export default MainLayout;
