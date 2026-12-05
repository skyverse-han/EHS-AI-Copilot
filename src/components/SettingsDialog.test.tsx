import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import type { IPCResult } from '../contracts/electronApi';
import { applyCompanySession, getCurrentCompanySession } from '../renderer/api/companySession';
import { useCompanyStore } from '../store/companyStore';
import { useRegulationStore } from '../store/regulationStore';
import { useSettingsStore } from '../store/settingsStore';
import { useLocaleStore } from '../store/localeStore';
import { useUIStore } from '../store/uiStore';
import { ToastContainer } from './ui';
import SettingsDialog from './SettingsDialog';

const company = {
  id: 'company-a', name: '华东制造', industry: '', contactPerson: '', contactEmail: '',
  dataPath: 'D:\\生产数据\\企业_001', createdAt: 1,
};
const selectedFolder = { success: true as const, data: { canceled: false, filePaths: ['E:\\新数据目录\\'] } };
const button = (name: string) => screen.getByRole('button', { name });

function installAPI(overrides: Partial<Window['electronAPI']> = {}) {
  window.electronAPI = {
    getSettings: vi.fn().mockResolvedValue({ success: true, data: { vaultPath: 'vault' } }),
    getModelStatus: vi.fn().mockResolvedValue({ success: true, data: { ready: false } }),
    ...overrides,
  } as Window['electronAPI'];
}

async function showSettings() {
  useUIStore.setState({ showSettings: true });
  await act(async () => { render(<><SettingsDialog /><ToastContainer /></>); });
}

beforeEach(async () => {
  useLocaleStore.setState({ language: 'zh-CN' });
  await applyCompanySession({ companyId: company.id, revision: getCurrentCompanySession().revision + 1 });
  useCompanyStore.setState({ activeCompany: company, companies: [company] });
});

it('设置保存失败保留草稿与对话框，忙时拦截重复点击，重试成功后关闭', async () => {
  let resolveSave!: (result: IPCResult) => void;
  const saveSettings = vi.fn()
    .mockImplementationOnce(() => new Promise<IPCResult>(resolve => { resolveSave = resolve; }))
    .mockResolvedValue({ success: true });
  installAPI({ saveSettings });
  await showSettings();
  fireEvent.click(screen.getByRole('switch', { name: '上传文件后自动执行推理' }));
  fireEvent.click(button('保存设置'));
  fireEvent.click(button('保存中…'));
  fireEvent.keyDown(button('保存中…'), { key: 'Escape' });
  expect(saveSettings).toHaveBeenCalledExactlyOnceWith({ autoReasoning: true });
  expect(screen.getByRole('dialog', { name: '设置' })).toBeInTheDocument();

  await act(async () => resolveSave({ success: false, error: '数据库繁忙' }));
  expect(screen.getByRole('alert')).toHaveTextContent('数据库繁忙');
  expect(useSettingsStore.getState().settings.autoReasoning).toBe(false);
  act(() => useSettingsStore.setState(state => ({ settings: { ...state.settings, confidenceThreshold: 62 } })));
  expect(screen.getByRole('switch', { name: '上传文件后自动执行推理' })).toBeChecked();
  expect(screen.getByRole('slider')).toHaveValue('62');

  fireEvent.click(button('保存设置'));
  await waitFor(() => expect(screen.queryByRole('dialog', { name: '设置' })).toBeNull());
  expect(saveSettings).toHaveBeenCalledTimes(2);
  expect(saveSettings).toHaveBeenLastCalledWith({ autoReasoning: true });
  expect(useSettingsStore.getState().settings.autoReasoning).toBe(true);
});

it('路径迁移需明确确认完整目标，取消不修改，失败留在设置并可重试', async () => {
  const showOpenDialog = vi.fn().mockResolvedValue(selectedFolder);
  const showMessageBox = vi.fn();
  const updateCompanyDataPath = vi.fn().mockResolvedValue({ success: false, error: '目标目录已存在' });
  installAPI({ showOpenDialog, showMessageBox, updateCompanyDataPath });
  await showSettings();
  const browse = button('浏览');
  browse.focus();
  fireEvent.click(browse);
  const confirm = await screen.findByRole('alertdialog', { name: '确认迁移企业数据' });
  expect(confirm).toHaveTextContent(company.name);
  expect(confirm).toHaveTextContent(company.dataPath);
  expect(confirm).toHaveTextContent('E:\\新数据目录\\企业_001');
  expect(within(confirm).getByRole('button', { name: '取消' })).toHaveFocus();
  fireEvent.keyDown(within(confirm).getByRole('button', { name: '取消' }), { key: 'Escape' });
  expect(updateCompanyDataPath).not.toHaveBeenCalled();
  expect(browse).toHaveFocus();

  fireEvent.click(browse);
  await screen.findByRole('alertdialog');
  fireEvent.click(button('确认迁移'));
  expect(await screen.findByRole('alert')).toHaveTextContent('目标目录已存在');
  expect(updateCompanyDataPath).toHaveBeenCalledExactlyOnceWith(company.id, 'E:\\新数据目录\\');
  expect(button('浏览')).toHaveFocus();
  expect(screen.getByRole('dialog', { name: '设置' })).toBeInTheDocument();
  expect(showMessageBox).not.toHaveBeenCalled();
});

it('切换企业后忽略旧设置打开的原生目录选择回包', async () => {
  let resolveSelection!: (result: typeof selectedFolder) => void;
  const showOpenDialog = vi.fn(() => new Promise<typeof selectedFolder>(resolve => { resolveSelection = resolve; }));
  const updateCompanyDataPath = vi.fn();
  installAPI({ showOpenDialog, updateCompanyDataPath });
  await showSettings();
  fireEvent.click(button('浏览'));
  await act(async () => {
    await applyCompanySession({ companyId: 'company-b', revision: getCurrentCompanySession().revision + 1 });
    resolveSelection(selectedFolder);
  });
  expect(screen.queryByRole('alertdialog')).toBeNull();
  expect(updateCompanyDataPath).not.toHaveBeenCalled();
});

it('关闭设置并切换企业后停止旧法规同步与导出通知，重新打开仍可操作', async () => {
  let resolveSync!: (result: IPCResult) => void;
  let resolveExport!: (result: IPCResult) => void;
  const syncToVault = vi.fn(() => new Promise<IPCResult>(resolve => { resolveSync = resolve; }));
  const exportData = vi.fn(() => new Promise<IPCResult>(resolve => { resolveExport = resolve; }));
  installAPI({ syncToVault, exportData });
  useRegulationStore.setState({ regulationFiles: [
    { id: 'law-a' }, { id: 'law-b' },
  ] as any });
  await showSettings();
  fireEvent.click(button('数据管理'));
  fireEvent.click(button('立即同步'));
  expect(syncToVault).toHaveBeenCalledExactlyOnceWith('law-a');
  expect(button('正在同步…')).toBeDisabled();
  fireEvent.click(button('关闭设置'));
  await act(async () => {
    await applyCompanySession({ companyId: 'company-b', revision: getCurrentCompanySession().revision + 1 });
    resolveSync({ success: true, data: undefined });
  });
  expect(syncToVault).toHaveBeenCalledTimes(1);
  expect(screen.queryByText('同步完成')).toBeNull();

  useRegulationStore.setState({ regulationFiles: [] });
  useUIStore.setState({ showSettings: true });
  await screen.findByRole('dialog', { name: '设置' });
  fireEvent.click(button('数据管理'));
  fireEvent.click(button('立即同步'));
  await waitFor(() => expect(screen.getAllByText('同步完成')).toHaveLength(2));

  fireEvent.click(button('导出数据'));
  expect(exportData).toHaveBeenCalledOnce();
  fireEvent.click(button('关闭设置'));
  await act(async () => resolveExport({ success: true, data: 'D:\\old-company.zip' }));
  expect(screen.queryByText(/old-company\.zip/)).toBeNull();
});

it('设置数据同步和导出失败显示原因并开放重试', async () => {
  const syncToVault = vi.fn()
    .mockResolvedValueOnce({ success: false, error: '存储目录不可写' })
    .mockResolvedValue({ success: true, data: undefined });
  const exportData = vi.fn()
    .mockResolvedValueOnce({ success: false, error: '磁盘空间不足' })
    .mockResolvedValue({ success: true, data: 'D:\\当前企业.zip' });
  installAPI({ syncToVault, exportData });
  useRegulationStore.setState({ regulationFiles: [{ id: 'law-a' }] as any });
  await showSettings();
  fireEvent.click(button('数据管理'));

  fireEvent.click(button('立即同步'));
  expect(await screen.findByRole('alert')).toHaveTextContent('数据同步失败：存储目录不可写');
  expect(button('立即同步')).toBeEnabled();
  fireEvent.click(button('立即同步'));
  await waitFor(() => expect(screen.getByRole('button', { name: '关闭通知' })).toBeInTheDocument());
  expect(syncToVault).toHaveBeenCalledTimes(2);

  fireEvent.click(button('导出数据'));
  expect(await screen.findByRole('alert')).toHaveTextContent('数据导出失败：磁盘空间不足');
  expect(button('导出数据')).toBeEnabled();
  fireEvent.click(button('导出数据'));
  await waitFor(() => expect(screen.getAllByText(/数据已导出到: D:\\当前企业\.zip/)).toHaveLength(2));
  expect(exportData).toHaveBeenCalledTimes(2);
});

it('通用栏可以在简体中文和英文之间立即切换', async () => {
  installAPI();
  await showSettings();
  expect(screen.getByRole('dialog', { name: '设置' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'English' }));
  expect(screen.getByRole('dialog', { name: 'Settings' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'General' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '简体中文' }));
  expect(screen.getByRole('dialog', { name: '设置' })).toBeInTheDocument();
});
