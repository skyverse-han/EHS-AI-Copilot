import { useState, useCallback } from 'react';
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

interface UseImportExportOptions {
  regulationFilesCount: number;
  onImported: () => Promise<void>;
}

export interface UseImportExportReturn {
  exporting: string | null;
  isImporting: boolean;
  importResult: any;
  showImportResult: boolean;
  setShowImportResult: (v: boolean) => void;
  handleExportInventory: () => Promise<void>;
  handleExportFileClauses: () => Promise<void>;
  handleImportExcel: () => Promise<void>;
  handleDownloadTemplate: () => Promise<void>;
}

export function useImportExport(opts: UseImportExportOptions): UseImportExportReturn {
  const { regulationFilesCount, onImported } = opts;

  const [exporting, setExporting] = useState<string | null>(null);
  const [isImporting, setIsImporting] = useState(false);
  const [importResult, setImportResult] = useState<any>(null);
  const [showImportResult, setShowImportResult] = useState(false);

  const handleExportInventory = useCallback(async () => {
    if (regulationFilesCount === 0) return;
    const token = captureCompanySession();
    if (!token.companyId) return;
    const api = getCompanyScopedAPI(window.electronAPI, token);
    if (!api) { toast('当前环境不支持导出功能', 'error'); return; }
    setExporting('inventory');
    try {
      const result = await api.exportInventoryExcel();
      if (!isCompanySessionCurrent(token)) return;
      if (result?.success) {
        toast(`导出成功: ${result.data}`, 'success');
      } else if (result?.error && result.error !== '用户取消' && result.code !== 'USER_CANCELED') {
        toast(`导出失败: ${result.error}`, 'error');
      }
    } catch (error) {
      if (error instanceof StaleCompanySessionError || !isCompanySessionCurrent(token) || isUserCanceled(error)) return;
      toast(`导出失败: ${errorMessage(error)}`, 'error');
    } finally {
      if (isCompanySessionCurrent(token)) setExporting(null);
    }
  }, [regulationFilesCount]);

  const handleExportFileClauses = useCallback(async () => {
    const token = captureCompanySession();
    if (!token.companyId) return;
    const api = getCompanyScopedAPI(window.electronAPI, token);
    if (!api) { toast('当前环境不支持导出功能', 'error'); return; }
    setExporting('clauses');
    try {
      const result = await api.exportFileClausesExcel();
      if (!isCompanySessionCurrent(token)) return;
      if (result?.success) {
        toast(`导出成功: ${result.data}`, 'success');
      } else if (result?.error && result.error !== '用户取消' && result.code !== 'USER_CANCELED') {
        toast(`导出失败: ${result.error}`, 'error');
      }
    } catch (error) {
      if (error instanceof StaleCompanySessionError || !isCompanySessionCurrent(token) || isUserCanceled(error)) return;
      toast(`导出失败: ${errorMessage(error)}`, 'error');
    } finally {
      if (isCompanySessionCurrent(token)) setExporting(null);
    }
  }, []);

  const handleImportExcel = useCallback(async () => {
    const token = captureCompanySession();
    if (!token.companyId) return;
    const api = getCompanyScopedAPI(window.electronAPI, token);
    if (!api) return;
    let result: Awaited<ReturnType<typeof api.showOpenDialog>>;
    try {
      result = await api.showOpenDialog({
        title: '选择 Excel 文件',
        filters: [{ name: 'Excel 文件', extensions: ['xlsx'] }],
        properties: ['openFile', 'multiSelections'],
      });
    } catch (error) {
      if (error instanceof StaleCompanySessionError || !isCompanySessionCurrent(token)) return;
      toast(`选择文件失败: ${errorMessage(error)}`, 'error');
      return;
    }
    if (!isCompanySessionCurrent(token)) return;
    if (!result.success || !result.data) {
      if (result.code !== 'USER_CANCELED') toast(`选择文件失败: ${result.error || '未知错误'}`, 'error');
      return;
    }
    const dialogResult = result.data;
    if (dialogResult.canceled || !dialogResult.filePaths?.length) return;
    setIsImporting(true);
    setImportResult(null);
    try {
      const importRes = await api.importExcelTemplate(dialogResult.filePaths);
      if (!isCompanySessionCurrent(token)) return;
      if (importRes?.success) {
        const data = importRes.data;
        setImportResult(data);
        setShowImportResult(true);
        await onImported();
        if (!isCompanySessionCurrent(token)) return;
        if (data.failCount === 0) {
          toast(`导入成功: ${data.successCount} 条法规`, 'success');
        } else {
          toast(`导入完成: ${data.successCount} 成功, ${data.skipCount} 跳过, ${data.failCount} 失败`, 'info');
        }
      } else {
        toast(`导入失败: ${importRes?.error || '未知错误'}`, 'error');
      }
    } catch (error) {
      if (error instanceof StaleCompanySessionError || !isCompanySessionCurrent(token) || isUserCanceled(error)) return;
      toast(`导入失败: ${errorMessage(error)}`, 'error');
    } finally {
      if (isCompanySessionCurrent(token)) setIsImporting(false);
    }
  }, [onImported]);

  const handleDownloadTemplate = useCallback(async () => {
    const token = captureCompanySession();
    if (!token.companyId) return;
    const api = getCompanyScopedAPI(window.electronAPI, token);
    if (!api) return;
    try {
      const result = await api.downloadImportTemplate();
      if (!isCompanySessionCurrent(token)) return;
      if (result?.success) {
        toast(`模板已保存`, 'success');
      } else if (result?.error && result.error !== '用户取消' && result.code !== 'USER_CANCELED') {
        toast(`下载失败: ${result.error}`, 'error');
      }
    } catch (error) {
      if (error instanceof StaleCompanySessionError || !isCompanySessionCurrent(token) || isUserCanceled(error)) return;
      toast(`下载失败: ${errorMessage(error)}`, 'error');
    }
  }, []);

  return {
    exporting,
    isImporting,
    importResult,
    showImportResult,
    setShowImportResult,
    handleExportInventory,
    handleExportFileClauses,
    handleImportExcel,
    handleDownloadTemplate,
  };
}

export default useImportExport;
