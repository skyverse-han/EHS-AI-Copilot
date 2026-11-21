import { useState, useCallback } from 'react';
import { RegulationFile } from '@/types';
import { useRegulationStore } from '@/store/regulationStore';
import { useUIStore } from '@/store/uiStore';
import { toast } from '@/components/ui';
import type { ConfirmRequest } from './useReportOperations';
import {
  captureCompanySession,
  getCompanyScopedAPI,
  isCompanySessionCurrent,
  StaleCompanySessionError,
} from '@/renderer/api/companySession';

interface UseRegulationFileOperationsOptions {
  filteredFiles: RegulationFile[];
  requestConfirm: (req: ConfirmRequest) => void;
  onGenerateSingleReport: (fileId: string) => Promise<void>;
  onBatchReport: (fileIds: string[]) => Promise<void>;
}

export interface UseRegulationFileOperationsReturn {
  selectedFileIds: Set<string>;
  contextMenu: { x: number; y: number; fileId: string } | null;
  editingFile: RegulationFile | null;
  setEditingFile: (f: RegulationFile | null) => void;
  toggleSelect: (id: string, e: React.MouseEvent) => void;
  toggleSelectAll: () => void;
  handleFileClick: (file: RegulationFile) => void;
  handleContextMenu: (e: React.MouseEvent, fileId: string) => void;
  handleCloseContextMenu: () => void;
  handleDeleteFile: (fileId: string) => void;
  handleBatchDelete: () => void;
  handleBatchReport: () => Promise<void>;
  handleExportMarkdown: (fileId: string) => Promise<void>;
  handleGenerateReport: (fileId: string) => Promise<void>;
}

export function useRegulationFileOperations(opts: UseRegulationFileOperationsOptions): UseRegulationFileOperationsReturn {
  const { filteredFiles, requestConfirm, onGenerateSingleReport, onBatchReport } = opts;

  const [selectedFileIds, setSelectedFileIds] = useState<Set<string>>(new Set());
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; fileId: string } | null>(null);
  const [editingFile, setEditingFile] = useState<RegulationFile | null>(null);

  const setCurrentFile = useRegulationStore(s => s.setCurrentFile);
  const deleteRegulationFile = useRegulationStore(s => s.deleteRegulationFile);
  const batchDeleteFiles = useRegulationStore(s => s.batchDeleteFiles);
  const loadArticles = useRegulationStore(s => s.loadArticles);

  const openTab = useUIStore(s => s.openTab);
  const isTabOpen = useUIStore(s => s.isTabOpen);

  const toggleSelect = useCallback((id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    setSelectedFileIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const toggleSelectAll = useCallback(() => {
    setSelectedFileIds(prev => {
      if (prev.size === filteredFiles.length) return new Set();
      return new Set(filteredFiles.map(f => f.id));
    });
  }, [filteredFiles]);

  const handleBatchDelete = useCallback(() => {
    if (selectedFileIds.size === 0) return;
    const token = captureCompanySession();
    if (!token.companyId) return;
    const count = selectedFileIds.size;
    const fileIds = Array.from(selectedFileIds);
    requestConfirm({
      title: '批量删除',
      message: `确定删除选中的 ${count} 个法规文件？相关条款和评价记录将一并删除。`,
      variant: 'danger',
      onConfirm: async () => {
        if (!isCompanySessionCurrent(token)) return;
        try {
          await batchDeleteFiles(fileIds);
          if (isCompanySessionCurrent(token)) setSelectedFileIds(new Set());
        } catch (error) {
          if (error instanceof StaleCompanySessionError || !isCompanySessionCurrent(token)) return;
          const message = error instanceof Error ? error.message : '';
          const msg = message.includes('not a function')
            ? '批量删除功能暂不可用，请尝试逐个删除文件'
            : (message || '未知错误');
          toast(`批量删除失败: ${msg}`, 'error');
        }
      },
    });
  }, [selectedFileIds, batchDeleteFiles, requestConfirm]);

  const handleBatchReport = useCallback(async () => {
    if (selectedFileIds.size === 0) return;
    const token = captureCompanySession();
    if (!token.companyId) return;
    await onBatchReport(Array.from(selectedFileIds));
    if (!isCompanySessionCurrent(token)) return;
  }, [selectedFileIds, onBatchReport]);

  const handleFileClick = useCallback((file: RegulationFile) => {
    setCurrentFile(file);
    openTab(file.id, file.regulationName);
    loadArticles(file.id);
  }, [setCurrentFile, openTab, loadArticles]);

  const handleContextMenu = useCallback((e: React.MouseEvent, fileId: string) => {
    e.preventDefault();
    setContextMenu({ x: e.clientX, y: e.clientY, fileId });
  }, []);

  const handleCloseContextMenu = useCallback(() => {
    setContextMenu(null);
  }, []);

  const handleDeleteFile = useCallback((fileId: string) => {
    const token = captureCompanySession();
    if (!token.companyId) return;
    setContextMenu(null);
    requestConfirm({
      title: '删除法规',
      message: '确定要删除此法规文件吗？相关的条款和评价记录将一并删除。',
      variant: 'danger',
      onConfirm: async () => {
        if (!isCompanySessionCurrent(token)) return;
        try {
          await deleteRegulationFile(fileId);
        } catch (error) {
          if (error instanceof StaleCompanySessionError || !isCompanySessionCurrent(token)) return;
          toast(`删除失败: ${error instanceof Error ? error.message : '未知错误'}`, 'error');
        }
      },
    });
  }, [deleteRegulationFile, requestConfirm]);

  const handleGenerateReport = useCallback(async (fileId: string) => {
    setContextMenu(null);
    await onGenerateSingleReport(fileId);
  }, [onGenerateSingleReport]);

  const handleExportMarkdown = useCallback(async (fileId: string) => {
    const token = captureCompanySession();
    if (!token.companyId) return;
    const api = getCompanyScopedAPI(window.electronAPI, token);
    if (!api) { toast('当前环境不支持导出功能', 'error'); setContextMenu(null); return; }
    setContextMenu(null);
    try {
      const { regulationFiles } = useRegulationStore.getState();
      const file = regulationFiles.find(f => f.id === fileId);
      if (!file) return;
      const result = await api.showSaveDialog({
        title: '导出 Markdown',
        defaultPath: `${file.regulationName}.md`,
        filters: [{ name: 'Markdown', extensions: ['md'] }],
      });
      if (!isCompanySessionCurrent(token)) return;
      if (result.success && result.data && !result.data.canceled && result.data.filePath) {
        await api.syncToVault(fileId);
        if (!isCompanySessionCurrent(token)) return;
        toast('已导出到数据目录', 'success');
      }
    } catch (error) {
      if (error instanceof StaleCompanySessionError || !isCompanySessionCurrent(token)) return;
      toast(`导出失败: ${error instanceof Error ? error.message : '未知错误'}`, 'error');
    }
  }, []);

  return {
    selectedFileIds,
    contextMenu,
    editingFile,
    setEditingFile,
    toggleSelect,
    toggleSelectAll,
    handleFileClick,
    handleContextMenu,
    handleCloseContextMenu,
    handleDeleteFile,
    handleBatchDelete,
    handleBatchReport,
    handleExportMarkdown,
    handleGenerateReport,
  };
}

export default useRegulationFileOperations;
