import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { TabInfo, GraphFilter } from '../types';

interface UIState {
  // 面板状态
  leftPanelCollapsed: boolean;
  rightPanelCollapsed: boolean;

  // 标签页
  openTabs: TabInfo[];
  activeTabId: string | null;

  // 图谱过滤
  graphFilter: GraphFilter;
  graphFocusNodeId: string | null;
  hoveredNodeId: string | null;

  // 设置弹窗
  showSettings: boolean;

  // Actions
  toggleLeftPanel: () => void;
  toggleRightPanel: () => void;
  openTab: (regulationFileId: string, title: string) => void;
  openReportTab: (reportId: string, title: string) => void;
  closeTab: (tabId: string) => void;
  closeTabsByRegulationFileId: (regulationFileId: string) => void;
  setActiveTab: (tabId: string | null) => void;
  setGraphFilter: (filter: Partial<GraphFilter>) => void;
  setGraphFocusNode: (nodeId: string | null) => void;
  setHoveredNode: (nodeId: string | null) => void;
  setShowSettings: (show: boolean) => void;
  isTabOpen: (regulationFileId: string) => string | null;
}

export const useUIStore = create<UIState>()(
  persist(
    (set, get) => ({
      leftPanelCollapsed: false,
      rightPanelCollapsed: false,
      openTabs: [],
      activeTabId: null,
      graphFilter: {
        searchText: '',
        nodeTypes: ['regulation', 'standard', 'article', 'keyword'],
        statusFilter: ['compliant', 'non_compliant', 'pending', 'unjudged'],
        minSimilarity: 0.3,
        focusNodeId: null,
        depth: 2,
      },
      graphFocusNodeId: null,
      hoveredNodeId: null,
      showSettings: false,

      toggleLeftPanel: () => set(s => ({ leftPanelCollapsed: !s.leftPanelCollapsed })),
      toggleRightPanel: () => set(s => ({ rightPanelCollapsed: !s.rightPanelCollapsed })),

      openTab: (regulationFileId, title) => {
        const state = get();
        const existing = state.openTabs.find(t => t.regulationFileId === regulationFileId && t.type !== 'report');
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
        const existing = state.openTabs.find(t => t.regulationFileId === reportId && t.type === 'report');
        if (existing) {
          set({ activeTabId: existing.id });
          return;
        }
        const newTab: TabInfo = {
          id: `report-tab-${Date.now()}`,
          regulationFileId: reportId,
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

      setGraphFilter: (filter) => set(s => ({
        graphFilter: { ...s.graphFilter, ...filter },
      })),

      setGraphFocusNode: (nodeId) => set({ graphFocusNodeId: nodeId }),
      setHoveredNode: (nodeId) => set({ hoveredNodeId: nodeId }),
      setShowSettings: (show) => set({ showSettings: show }),

      closeTabsByRegulationFileId: (regulationFileId: string) => {
        set(s => {
          const newTabs = s.openTabs.filter(t => t.regulationFileId !== regulationFileId);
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
        const tab = get().openTabs.find(t => t.regulationFileId === regulationFileId);
        return tab ? tab.id : null;
      },
    }),
    {
      name: 'compliance-vault-ui',
      partialize: (state) => ({
        leftPanelCollapsed: state.leftPanelCollapsed,
        rightPanelCollapsed: state.rightPanelCollapsed,
        graphFilter: state.graphFilter,
      }),
    }
  )
);
