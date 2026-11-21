import { afterEach, expect, it } from 'vitest';
import { useUIStore } from './uiStore';

afterEach(() => {
  useUIStore.setState({ openTabs: [], activeTabId: null });
});

it('法规和报告共用相同业务 ID 时独立查找、打开和关闭', () => {
  const store = useUIStore.getState();
  store.openReportTab('same-id', '企业报告');
  const [reportTab] = useUIStore.getState().openTabs;
  expect(reportTab).toEqual({ id: expect.any(String), type: 'report', reportId: 'same-id', title: '企业报告' });
  expect(store.isTabOpen('same-id')).toBeNull();

  store.openTab('same-id', '法规');
  const [, regulationTab] = useUIStore.getState().openTabs;
  expect(regulationTab).toMatchObject({ type: 'regulation', regulationFileId: 'same-id' });
  expect(store.isTabOpen('same-id')).toBe(regulationTab.id);
  store.openReportTab('same-id', '企业报告');
  expect(useUIStore.getState().openTabs).toHaveLength(2);
  expect(useUIStore.getState().activeTabId).toBe(reportTab.id);

  store.setActiveTab(regulationTab.id);
  store.closeTabsByRegulationFileId('same-id');
  expect(useUIStore.getState().openTabs).toEqual([reportTab]);
  expect(useUIStore.getState().activeTabId).toBe(reportTab.id);
  expect(store.isTabOpen('same-id')).toBeNull();
});
