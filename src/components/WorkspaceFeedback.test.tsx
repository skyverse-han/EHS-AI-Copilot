import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { applyCompanySession, getCurrentCompanySession } from '@/renderer/api/companySession';
import { useCompanyStore } from '@/store/companyStore';
import { useRegulationStore } from '@/store/regulationStore';
import { useUIStore } from '@/store/uiStore';
import type { RegulationFile } from '@/types';
import CenterPanel from './CenterPanel';
import LeftPanel from './LeftPanel';
import { ToastContainer } from './ui';

const active = {
  id: 'company-a', name: '华东制造', industry: '', contactPerson: '', contactEmail: '',
  dataPath: 'D:\\数据\\华东制造', createdAt: 1,
};
const other = { ...active, id: 'company-b', name: '华北制造', dataPath: 'D:\\数据\\华北制造' };
const button = (name: string) => screen.getByRole('button', { name });
const click = (name: string) => fireEvent.click(button(name));

function installAPI(overrides: Partial<Window['electronAPI']> = {}) {
  window.electronAPI = {
    getRegulationFiles: vi.fn().mockResolvedValue({ success: true, data: [] }),
    getSettings: vi.fn().mockResolvedValue({ success: true, data: { vaultPath: 'vault' } }),
    getCategories: vi.fn().mockResolvedValue({ success: true, data: [] }),
    getCompanySession: vi.fn(async () => ({ success: true, data: getCurrentCompanySession() })),
    ...overrides,
  } as Window['electronAPI'];
}

beforeEach(async () => {
  await applyCompanySession({ companyId: active.id, revision: getCurrentCompanySession().revision + 1 });
  useCompanyStore.setState({ activeCompany: active, companies: [active, other] });
});

it('删除非活动企业明确显示企业与路径，Esc 保留菜单，确认失败用应用内通知', async () => {
  const deleteCompany = vi.fn()
    .mockResolvedValueOnce({ success: false, error: '目录被占用' })
    .mockResolvedValue({ success: true, data: active });
  const showMessageBox = vi.fn();
  installAPI({ deleteCompany, showMessageBox });
  await act(async () => { render(<><LeftPanel /><ToastContainer /></>); });

  const trigger = button(active.name);
  fireEvent.click(trigger);
  const remove = button('删除 华北制造');
  remove.focus();
  fireEvent.click(remove);
  const confirmation = screen.getByRole('alertdialog', { name: '确认删除企业' });
  expect(confirmation).toHaveTextContent(other.name);
  expect(confirmation).toHaveTextContent(other.dataPath);
  const cancel = within(confirmation).getByRole('button', { name: '取消' });
  expect(cancel).toHaveFocus();
  fireEvent.keyDown(cancel, { key: 'Escape' });
  expect(trigger).toHaveAttribute('aria-expanded', 'true');
  expect(deleteCompany).not.toHaveBeenCalled();

  click('删除 华北制造');
  click('确认删除');
  await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('目录被占用'));
  expect(useCompanyStore.getState().companies).toEqual([active, other]);

  click('删除 华北制造');
  click('确认删除');
  await waitFor(() => expect(trigger).toHaveAttribute('aria-expanded', 'false'));
  expect(useCompanyStore.getState().companies).toEqual([active]);
  expect(deleteCompany).toHaveBeenCalledTimes(2);
  expect(deleteCompany).toHaveBeenLastCalledWith(other.id);
  expect(showMessageBox).not.toHaveBeenCalled();
});

it('条款导出取消保持静默，失败由统一通知呈现并可以再次点击', async () => {
  const file: RegulationFile = {
    id: 'fire-law', fileName: '法规.pdf', fileType: 'pdf', uploadTime: 0, vaultFilePath: '法规.md',
    regulationName: '消防法规', publishOrg: '', publishDate: '', effectiveDate: '', articleCount: 0,
    categoryId: null, categoryName: null, categoryConfidence: null, categoryManuallySet: false, complianceRate: 0,
    compliantCount: 0, nonCompliantCount: 0, notApplicableCount: 0, unjudgedCount: 0,
    autoJudgedCount: 0, manualJudgedCount: 0,
  };
  const exportArticlesExcel = vi.fn()
    .mockResolvedValueOnce({ success: false, code: 'USER_CANCELED', error: '用户取消' })
    .mockResolvedValue({ success: false, error: '磁盘空间不足' });
  const showMessageBox = vi.fn();
  installAPI({ exportArticlesExcel, showMessageBox });
  useRegulationStore.setState({ currentFile: file, regulationFiles: [file], articles: [] });
  useUIStore.getState().openTab(file.id, file.regulationName);
  await act(async () => { render(<><CenterPanel /><ToastContainer /></>); });

  await act(async () => click('导出Excel'));
  expect(screen.getByRole('status')).toBeEmptyDOMElement();
  click('导出Excel');
  await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('条款导出失败：磁盘空间不足'));
  expect(button('导出Excel')).toBeInTheDocument();
  expect(exportArticlesExcel).toHaveBeenCalledTimes(2);
  expect(exportArticlesExcel).toHaveBeenLastCalledWith(file.id);
  expect(showMessageBox).not.toHaveBeenCalled();
});
