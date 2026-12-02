import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { IPCResult } from '../../contracts/electronApi';
import { applyCompanySession } from '../../renderer/api/companySession';
import InspectionTable from './InspectionTable';
import RiskEvaluation from './RiskEvaluation';
import { ToastContainer } from '../ui/Toast';

let revision = 0;
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it.each([
  { Panel: RiskEvaluation, label: '导出企业风险清单 XLSX', method: 'dpExportRiskExcel' },
  { Panel: InspectionTable, label: '导出企业隐患排查表 XLSX', method: 'dpExportInspectionExcel' },
  { Panel: InspectionTable, label: '导出PDF报告', method: 'dpExportPdfReport' },
])('$label 在未选择条目时可用，正确处理取消、错误、成功和会话变化', async ({ Panel, label, method }) => {
  await applyCompanySession({ companyId: 'a', revision: ++revision });
  const path = method === 'dpExportPdfReport' ? 'C:/temp/report.pdf' : 'C:/temp/report.xlsx';
  let finish: (result: IPCResult<string>) => void;
  const exportWorkbook = vi.fn()
    .mockResolvedValueOnce({ success: false, error: '用户取消', code: 'USER_CANCELED' })
    .mockResolvedValueOnce({ success: false, error: '无权写入目录' })
    .mockResolvedValueOnce({ success: true, data: '' })
    .mockResolvedValueOnce({ success: true, data: path })
    .mockImplementationOnce(() => new Promise<IPCResult<string>>(resolve => { finish = resolve; }));
  window.electronAPI = { [method]: exportWorkbook } as unknown as Window['electronAPI'];
  await act(async () => { render(<><Panel onNext={() => {}} onPrev={() => {}} /><ToastContainer /></>); });
  const button = screen.getByRole('button', { name: label });
  expect(button).toBeEnabled();
  await act(async () => { fireEvent.click(button); });
  expect(exportWorkbook).toHaveBeenCalledExactlyOnceWith('a');
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '关闭通知' })).not.toBeInTheDocument();

  await act(async () => { fireEvent.click(button); });
  expect(screen.getByRole('alert')).toHaveTextContent('导出失败：无权写入目录');
  await act(async () => { fireEvent.click(button); });
  expect(screen.getByRole('alert')).toHaveTextContent('导出失败：未取得导出文件路径');
  await act(async () => { fireEvent.click(button); });
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(screen.getByRole('status')).toHaveTextContent(`已导出：${path}`);
  fireEvent.click(screen.getByRole('button', { name: '关闭通知' }));
  await waitFor(() => expect(screen.getByRole('status')).toBeEmptyDOMElement());

  fireEvent.click(button);
  expect(button).toBeDisabled();
  await act(async () => {
    await applyCompanySession({ companyId: 'a', revision: ++revision });
    finish({ success: true, data: 'C:/temp/old.xlsx' });
  });
  expect(screen.getByRole('status')).toBeEmptyDOMElement();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(button).toBeEnabled();
});
