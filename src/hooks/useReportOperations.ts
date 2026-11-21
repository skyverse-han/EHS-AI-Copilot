import { useState, useCallback } from 'react';
import { ReportItem } from '@/types';
import type { RegulationScopeInput } from '@/contracts/regulationScope';
import { toast } from '@/components/ui';
import {
  captureCompanySession,
  getCompanyScopedAPI,
  isCompanySessionCurrent,
  StaleCompanySessionError,
} from '@/renderer/api/companySession';

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : '未知错误';
}

function isUserCanceled(error: unknown): boolean {
  return !!error && typeof error === 'object' && 'code' in error
    && (error as { code?: unknown }).code === 'USER_CANCELED';
}

export interface ConfirmRequest {
  title: string;
  message: string;
  variant: 'danger' | 'warning';
  onConfirm: () => void;
}

interface UseReportOperationsOptions {
  requestConfirm: (req: ConfirmRequest) => void;
}

export interface UseReportOperationsReturn {
  reports: ReportItem[];
  loadReports: () => Promise<void>;
  handleGenerateSingleReport: (fileId: string, scope?: RegulationScopeInput) => Promise<void>;
  handleGenerateEnterpriseReport: (fileIds?: string[], scope?: RegulationScopeInput) => Promise<void>;
  handleExportReport: (report: ReportItem) => Promise<void>;
  handleDeleteReport: (report: ReportItem) => void;
}

export function useReportOperations(opts: UseReportOperationsOptions): UseReportOperationsReturn {
  const { requestConfirm } = opts;

  const [reports, setReports] = useState<ReportItem[]>([]);

  const loadReports = useCallback(async () => {
    const token = captureCompanySession();
    if (!token.companyId) return;
    const api = getCompanyScopedAPI(window.electronAPI, token);
    if (!api) return;
    try {
      const result = await api.getReports();
      if (!isCompanySessionCurrent(token)) return;
      if (result.success) setReports(result.data || []);
    } catch (error) {
      if (error instanceof StaleCompanySessionError || !isCompanySessionCurrent(token)) return;
      console.error('加载报告失败:', error);
      toast(`加载报告失败: ${errorMessage(error)}`, 'error');
    }
  }, []);

  const handleGenerateSingleReport = useCallback(async (fileId: string, scope?: RegulationScopeInput) => {
    const token = captureCompanySession();
    if (!token.companyId) return;
    const api = getCompanyScopedAPI(window.electronAPI, token);
    if (!api) { toast('当前环境不支持生成报告', 'error'); return; }
    try {
      const result = scope ? await api.generateReport('single', fileId, undefined, scope) : await api.generateReport('single', fileId);
      if (!isCompanySessionCurrent(token)) return;
      if (result.success) {
        toast('报告已生成，可在"合规报告"标签中查看', 'success');
        await loadReports();
      } else {
        toast(`生成报告失败: ${result.error || '未知错误'}`, 'error');
      }
    } catch (error) {
      if (error instanceof StaleCompanySessionError || !isCompanySessionCurrent(token) || isUserCanceled(error)) return;
      console.error('生成报告失败:', error);
      toast(`生成报告失败: ${errorMessage(error)}`, 'error');
    }
  }, [loadReports]);

  const handleGenerateEnterpriseReport = useCallback(async (fileIds?: string[], scope?: RegulationScopeInput) => {
    const token = captureCompanySession();
    if (!token.companyId) return;
    const api = getCompanyScopedAPI(window.electronAPI, token);
    if (!api) { toast('当前环境不支持生成报告', 'error'); return; }
    try {
      const result = await api.generateReport('enterprise', undefined, fileIds, scope);
      if (!isCompanySessionCurrent(token)) return;
      if (result?.success) {
        toast(fileIds && fileIds.length > 0 ? `报告生成成功: ${result.data.title}` : '企业整体报告已生成', 'success');
        await loadReports();
      } else {
        toast(`生成报告失败: ${result?.error || '未知错误'}`, 'error');
      }
    } catch (error) {
      if (error instanceof StaleCompanySessionError || !isCompanySessionCurrent(token) || isUserCanceled(error)) return;
      toast(`生成报告失败: ${errorMessage(error)}`, 'error');
    }
  }, [loadReports]);

  const handleExportReport = useCallback(async (report: ReportItem) => {
    const token = captureCompanySession();
    if (!token.companyId) return;
    const api = getCompanyScopedAPI(window.electronAPI, token);
    if (!api) { toast('当前环境不支持导出功能', 'error'); return; }
    try {
      const result = await api.showSaveDialog({
        title: '导出报告',
        defaultPath: `${report.title}.md`,
        filters: [{ name: 'Markdown', extensions: ['md'] }],
      });
      if (!isCompanySessionCurrent(token) || !result.success || !result.data || result.data.canceled || !result.data.filePath) return;
      const exported = await api.exportReport(report.id, result.data.filePath);
      if (!isCompanySessionCurrent(token)) return;
      if (exported?.success) toast('报告已导出', 'success');
      else toast(`导出报告失败: ${exported?.error || '未知错误'}`, 'error');
    } catch (error) {
      if (error instanceof StaleCompanySessionError || !isCompanySessionCurrent(token) || isUserCanceled(error)) return;
      toast(`导出报告失败: ${errorMessage(error)}`, 'error');
    }
  }, []);

  const handleDeleteReport = useCallback((report: ReportItem) => {
    const token = captureCompanySession();
    if (!token.companyId) return;
    requestConfirm({
      title: '删除报告',
      message: '确定删除此报告？',
      variant: 'danger',
      onConfirm: async () => {
        if (!isCompanySessionCurrent(token)) return;
        const api = getCompanyScopedAPI(window.electronAPI, token);
        if (!api) return;
        try {
          const result = await api.deleteReport(report.id);
          if (!isCompanySessionCurrent(token)) return;
          if (result?.success) await loadReports();
          else toast(`删除报告失败: ${result?.error || '未知错误'}`, 'error');
        } catch (error) {
          if (error instanceof StaleCompanySessionError || !isCompanySessionCurrent(token)) return;
          toast(`删除报告失败: ${errorMessage(error)}`, 'error');
        }
      },
    });
  }, [requestConfirm, loadReports]);

  return {
    reports,
    loadReports,
    handleGenerateSingleReport,
    handleGenerateEnterpriseReport,
    handleExportReport,
    handleDeleteReport,
  };
}

export default useReportOperations;
