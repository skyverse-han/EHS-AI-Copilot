import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { TabInfo } from '../types';

export type ActiveModule = 'compliance' | 'risk_control' | 'work_permit' | 'safety_training';

export const MODULE_CONFIG: Record<ActiveModule, { label: string; icon: string }> = {
  compliance: { label: '法规合规智能体检系统', icon: 'shield' },
  risk_control: { label: '风险分级管控', icon: 'alert-triangle' },
  work_permit: { label: '危险作业许可管理', icon: 'clipboard-check' },
  safety_training: { label: '安全培训管理', icon: 'graduation-cap' },
};

interface UIState {
  // 当前激活的功能模块
  activeModule: ActiveModule;

  // 面板状态
  leftPanelCollapsed: boolean;
  rightPanelCollapsed: boolean;

  // 标签页
  openTabs: TabInfo[];
  activeTabId: string | null;

  // 设置弹窗
  showSettings: boolean;

  // Actions
  setActiveModule: (module: ActiveModule) => void;
  toggleLeftPanel: () => void;
  toggleRightPanel: () => void;
  openTab: (regulationFileId: string, title: string) => void;
  openReportTab: (reportId: string, title: string) => void;
  closeTab: (tabId: string) => void;
  closeTabsByRegulationFileId: (regulationFileId: string) => void;
  setActiveTab: (tabId: string | null) => void;
  setShowSettings: (show: boolean) => void;
  isTabOpen: (regulationFileId: string) => string | null;
}

export const useUIStore = create<UIState>()(
  persist(
    (set, get) => ({
      activeModule: 'compliance' as ActiveModule,
      leftPanelCollapsed: false,
      rightPanelCollapsed: false,
      openTabs: [],
      activeTabId: null,
      showSettings: false,

      setActiveModule: (module) => set({ activeModule: module, openTabs: [], activeTabId: null }),

      toggleLeftPanel: () => set(s => ({ leftPanelCollapsed: !s.leftPanelCollapsed })),
      toggleRightPanel: () => set(s => ({ rightPanelCollapsed: !s.rightPanelCollapsed })),

      openTab: (regulationFileId, title) => {
        const state = get();
        const existing = state.openTabs.find(t => t.type === 'regulation' && t.regulationFileId === regulationFileId);
        if (existing) {
          set({ activeTabId: existing.id });
          return;
        }
        const newTab: TabInfo = {
          id: `tab-${Date.now()}`,
          regulationFileId,
          title,
          type: 'regulation',
        };
        set(s => ({
          openTabs: [...s.openTabs, newTab],
          activeTabId: newTab.id,
        }));
      },

      openReportTab: (reportId: string, title: string) => {
        const state = get();
        const existing = state.openTabs.find(t => t.type === 'report' && t.reportId === reportId);
        if (existing) {
          set({ activeTabId: existing.id });
          return;
        }
        const newTab: TabInfo = {
          id: `report-tab-${Date.now()}`,
          reportId,
          title,
          type: 'report',
        };
        set(s => ({
          openTabs: [...s.openTabs, newTab],
          activeTabId: newTab.id,
        }));
      },

      closeTab: (tabId) => {
        set(s => {
          const newTabs = s.openTabs.filter(t => t.id !== tabId);
          let newActive = s.activeTabId;
          if (s.activeTabId === tabId) {
            newActive = newTabs.length > 0 ? newTabs[newTabs.length - 1].id : null;
          }
          return { openTabs: newTabs, activeTabId: newActive };
        });
      },

      setActiveTab: (tabId) => set({ activeTabId: tabId }),

      setShowSettings: (show) => set({ showSettings: show }),

      closeTabsByRegulationFileId: (regulationFileId: string) => {
        set(s => {
          const newTabs = s.openTabs.filter(t => t.type !== 'regulation' || t.regulationFileId !== regulationFileId);
          let newActive = s.activeTabId;
          if (newTabs.length === 0) {
            newActive = null;
          } else if (s.activeTabId && !newTabs.find(t => t.id === s.activeTabId)) {
            newActive = newTabs[newTabs.length - 1].id;
          }
          return { openTabs: newTabs, activeTabId: newActive };
        });
      },

      isTabOpen: (regulationFileId) => {
        const tab = get().openTabs.find(t => t.type === 'regulation' && t.regulationFileId === regulationFileId);
        return tab ? tab.id : null;
      },
    }),
    {
      name: 'compliance-vault-ui',
      partialize: (state) => ({
        activeModule: state.activeModule,
        leftPanelCollapsed: state.leftPanelCollapsed,
        rightPanelCollapsed: state.rightPanelCollapsed,
      }),
    }
  )
);

export const resetUIStore = () => useUIStore.setState({
  activeModule: 'compliance',
  openTabs: [],
  activeTabId: null,
  showSettings: false,
});
