import React, { useState, useEffect, useCallback, useMemo, useDeferredValue } from 'react';
import { RegulationFile } from '@/types';
import { useRegulationStore } from '@/store/regulationStore';
import { useUIStore } from '@/store/uiStore';
import { useSettingsStore } from '@/store/settingsStore';
import { useCompanyStore, CompanyInfo } from '@/store/companyStore';
import { useFileUpload } from '@/hooks/useFileUpload';
import { useReportOperations, ConfirmRequest } from '@/hooks/useReportOperations';
import { useRegulationFileOperations } from '@/hooks/useRegulationFileOperations';
import { useImportExport } from '@/hooks/useImportExport';
import { toast, ConfirmDialog } from '@/components/ui';
import FileInfoEditDialog from '@/components/FileInfoEditDialog';
import { useRegulationScopeRequest } from '@/components/RegulationScopeDialog';
import { useDocumentImportStore } from '@/store/documentImportStore';

import BrandHeader from '@/components/leftpanel/BrandHeader';
import TabSwitcher from '@/components/leftpanel/TabSwitcher';
import RegulationToolbar from '@/components/leftpanel/RegulationToolbar';
import SearchAndFilter from '@/components/leftpanel/SearchAndFilter';
import ReportsToolbar from '@/components/leftpanel/ReportsToolbar';
import RegulationList from '@/components/leftpanel/RegulationList';
import ReportList from '@/components/leftpanel/ReportList';
import CompanySwitcher from '@/components/leftpanel/CompanySwitcher';
import StatusBar from '@/components/leftpanel/StatusBar';
import FileContextMenu from '@/components/leftpanel/FileContextMenu';
import DragOverlay from '@/components/leftpanel/DragOverlay';

interface ConfirmState extends ConfirmRequest {
  open: boolean;
}

const LeftPanel: React.FC = () => {
  const [searchTerm, setSearchTerm] = useState('');
  const debouncedSearchTerm = useDeferredValue(searchTerm);
  const [activeGroup, setActiveGroup] = useState<'regulations' | 'reports'>('regulations');
  const [isDragging, setIsDragging] = useState(false);
  const [showCompanyMenu, setShowCompanyMenu] = useState(false);
  const [confirmState, setConfirmState] = useState<ConfirmState>({
    open: false, title: '', message: '', variant: 'danger', onConfirm: () => {},
  });

  const regulationFiles = useRegulationStore(s => s.regulationFiles);
  const currentFile = useRegulationStore(s => s.currentFile);
  const isLoading = useRegulationStore(s => s.isLoading);
  const modelStatus = useRegulationStore(s => s.modelStatus);
  const loadRegulationFiles = useRegulationStore(s => s.loadRegulationFiles);
  const categories = useRegulationStore(s => s.categories);
  const selectedCategoryId = useRegulationStore(s => s.selectedCategoryId);
  const setSelectedCategory = useRegulationStore(s => s.setSelectedCategory);
  const loadCategories = useRegulationStore(s => s.loadCategories);

  const setShowSettings = useUIStore(s => s.setShowSettings);
  const openReportTab = useUIStore(s => s.openReportTab);
  const isTabOpen = useUIStore(s => s.isTabOpen);

  const loadSettings = useSettingsStore(s => s.loadSettings);
  const importJobs = useDocumentImportStore(s => s.jobs);
  const openDocumentWorkspace = useDocumentImportStore(s => s.setWorkspaceOpen);

  const activeCompany = useCompanyStore(s => s.activeCompany);
  const companies = useCompanyStore(s => s.companies);
  const switchCompany = useCompanyStore(s => s.switchCompany);
  const deleteCompany = useCompanyStore(s => s.deleteCompany);

  const { isUploading, uploadProgress, handleFileSelect, handleDrop, fileInputRef } = useFileUpload();

  const filteredFiles = useMemo(() => regulationFiles.filter(f => {
    const matchesSearch = (f.regulationName || '').toLowerCase().includes(debouncedSearchTerm.toLowerCase()) ||
      (f.publishOrg || '').toLowerCase().includes(debouncedSearchTerm.toLowerCase());
    const matchesCategory = !selectedCategoryId || f.categoryId === selectedCategoryId;
    return matchesSearch && matchesCategory;
  }), [regulationFiles, debouncedSearchTerm, selectedCategoryId]);

  const parentCategories = useMemo(() => categories.filter(c => c.level === 1), [categories]);
  const childCategories = useMemo(() => selectedCategoryId
    ? categories.filter(c => c.level === 2 && c.parentId === selectedCategoryId)
    : [], [categories, selectedCategoryId]);

  const categoryCountMap = useMemo(() => {
    const map = new Map<string, number>();
    for (const f of regulationFiles) {
      if (f.categoryId) {
        map.set(f.categoryId, (map.get(f.categoryId) || 0) + 1);
      }
    }
    return map;
  }, [regulationFiles]);

  const requestConfirm = useCallback((req: ConfirmRequest) => {
    setConfirmState({ ...req, open: true });
  }, []);

  const {
    reports,
    loadReports,
    handleGenerateSingleReport,
    handleGenerateEnterpriseReport,
    handleExportReport,
    handleDeleteReport,
  } = useReportOperations({ requestConfirm });
  const { requestScope, dialog: scopeDialog } = useRegulationScopeRequest();
  const requestSingleReport = useCallback(async (fileId: string) => {
    requestScope({ title: '单法规报告', fileIds: [fileId], requiredFileId: fileId,
      onConfirm: scope => void handleGenerateSingleReport(fileId, scope) });
  }, [requestScope, handleGenerateSingleReport]);
  const requestEnterpriseReport = useCallback(async (fileIds?: string[]) => {
    requestScope({ title: fileIds?.length ? '选中法规报告' : '企业整体报告', fileIds,
      onConfirm: scope => void handleGenerateEnterpriseReport(fileIds, scope) });
  }, [requestScope, handleGenerateEnterpriseReport]);

  const fileOps = useRegulationFileOperations({
    filteredFiles,
    requestConfirm,
    onGenerateSingleReport: requestSingleReport,
    onBatchReport: requestEnterpriseReport,
  });

  const {
    exporting,
    isImporting,
    importResult,
    showImportResult,
    setShowImportResult,
    handleExportInventory,
    handleExportFileClauses,
    handleImportExcel,
    handleDownloadTemplate,
  } = useImportExport({
    regulationFilesCount: regulationFiles.length,
    onImported: loadRegulationFiles,
  });

  useEffect(() => {
    loadRegulationFiles();
    loadSettings();
    loadCategories();
  }, [loadRegulationFiles, loadSettings, loadCategories]);

  useEffect(() => {
    if (activeGroup === 'reports') loadReports();
  }, [activeGroup, loadReports]);

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(true);
  };

  const handleDragLeave = () => setIsDragging(false);

  const handleDropFiles = useCallback(async (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    const files = Array.from(e.dataTransfer.files).filter(
      f => f.name.endsWith('.pdf') || f.name.endsWith('.docx')
    );
    if (files.length === 0) return;
    await handleDrop(files);
  }, [handleDrop]);

  const handleDeleteCompany = useCallback(async (company: CompanyInfo) => {
    if (!window.electronAPI) { toast('当前环境不支持此操作', 'error'); return; }
    const confirmation = await window.electronAPI.showMessageBox({
      type: 'warning',
      title: '确认删除公司',
      message: `确认删除「${company.name}」吗？`,
      detail: '删除后该公司的所有相关文件将被永久删除，建议在删除前进行数据备份。',
      buttons: ['取消', '确认删除'],
      defaultId: 0,
      cancelId: 0,
    });
    if (!confirmation.success) {
      if (confirmation.code !== 'USER_CANCELED') toast(confirmation.error || '无法确认删除操作', 'error');
      return;
    }
    if (confirmation.data.response === 1) {
      try {
        await deleteCompany(company.id);
        setShowCompanyMenu(false);
      } catch (err: any) {
        await window.electronAPI.showMessageBox({
          type: 'error',
          title: '删除失败',
          message: '删除公司时发生错误',
          detail: err.message || '未知错误',
          buttons: ['确定'],
        });
      }
    }
  }, [deleteCompany]);

  const handleAddCompany = useCallback(() => {
    setShowCompanyMenu(false);
    useCompanyStore.setState({ needsSetup: true });
  }, []);

  const handleContextMenuOpen = useCallback((fileId: string) => {
    const file = regulationFiles.find(f => f.id === fileId);
    if (file) fileOps.handleFileClick(file);
    fileOps.handleCloseContextMenu();
  }, [regulationFiles, fileOps]);

  const handleContextMenuEdit = useCallback((fileId: string) => {
    const file = regulationFiles.find(f => f.id === fileId);
    if (file) fileOps.setEditingFile(file);
    fileOps.handleCloseContextMenu();
  }, [regulationFiles, fileOps]);

  return (
    <div
      className="h-full bg-bg-darkest flex flex-col select-none"
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDropFiles}
    >
      {/* Brand header */}
      <div className="px-4 pt-4 pb-3">
        <BrandHeader onOpenSettings={() => setShowSettings(true)} />

        {/* Tab switcher */}
        <TabSwitcher activeGroup={activeGroup} onChange={setActiveGroup} />

        {/* Upload button + search / Report actions */}
        {activeGroup === 'regulations' ? (
          <div className="space-y-2">
            <button
              onClick={() => openDocumentWorkspace(true)}
              className="w-full flex items-center justify-between px-3 py-2 rounded-xl border border-accent-primary/25 bg-accent-primary/5 text-xs text-text-secondary hover:text-text-primary hover:bg-accent-primary/10 transition-colors"
            >
              <span>导入任务与法规搜索</span>
              <span className="text-accent-primary">{importJobs.filter(job => ['pending', 'parsing', 'needs_review', 'failed', 'interrupted'].includes(job.status)).length}</span>
            </button>
            <RegulationToolbar
              isUploading={isUploading}
              uploadProgress={uploadProgress}
              fileInputRef={fileInputRef}
              onFileSelect={handleFileSelect}
              isImporting={isImporting}
              importResult={importResult}
              showImportResult={showImportResult}
              setShowImportResult={setShowImportResult}
              onImport={handleImportExcel}
              onDownloadTemplate={handleDownloadTemplate}
              exporting={exporting}
              onExportInventory={handleExportInventory}
              onExportFileClauses={handleExportFileClauses}
              regulationFilesCount={regulationFiles.length}
            />
            <SearchAndFilter
              searchTerm={searchTerm}
              onSearchChange={setSearchTerm}
              parentCategories={parentCategories}
              childCategories={childCategories}
              selectedCategoryId={selectedCategoryId}
              onSelectCategory={setSelectedCategory}
              categoryCountMap={categoryCountMap}
            />
          </div>
        ) : (
          <ReportsToolbar onGenerateEnterpriseReport={() => requestEnterpriseReport()} />
        )}
      </div>

      {/* File/Report list */}
      <div className="flex-1 overflow-y-auto px-2 pb-2">
        <DragOverlay show={isDragging} />

        {activeGroup === 'regulations' ? (
          <RegulationList
            files={filteredFiles}
            currentFile={currentFile}
            selectedFileIds={fileOps.selectedFileIds}
            isTabOpen={isTabOpen}
            isLoading={isLoading}
            onFileClick={fileOps.handleFileClick}
            onContextMenu={fileOps.handleContextMenu}
            onToggleSelect={fileOps.toggleSelect}
            onToggleSelectAll={fileOps.toggleSelectAll}
            onBatchDelete={fileOps.handleBatchDelete}
            onBatchReport={fileOps.handleBatchReport}
          />
        ) : (
          <ReportList
            reports={reports}
            onOpenReport={(report) => openReportTab(report.id, report.title)}
            onExportReport={handleExportReport}
            onDeleteReport={handleDeleteReport}
          />
        )}
      </div>

      {/* Bottom status bar */}
      <div className="px-4 py-3 border-t border-border">
        <CompanySwitcher
          activeCompany={activeCompany}
          companies={companies}
          showMenu={showCompanyMenu}
          onToggleMenu={() => setShowCompanyMenu(!showCompanyMenu)}
          onSwitch={switchCompany}
          onDeleteCompany={handleDeleteCompany}
          onAddCompany={handleAddCompany}
        />
        <StatusBar
          modelStatus={modelStatus}
          dataPath={activeCompany?.dataPath}
          onOpenSettings={() => setShowSettings(true)}
        />
      </div>

      {/* Context menu */}
      {scopeDialog}
      <FileContextMenu
        menu={fileOps.contextMenu}
        onOpen={handleContextMenuOpen}
        onEdit={handleContextMenuEdit}
        onGenerateReport={fileOps.handleGenerateReport}
        onExportMarkdown={fileOps.handleExportMarkdown}
        onDelete={fileOps.handleDeleteFile}
        onClose={fileOps.handleCloseContextMenu}
      />

      {/* ConfirmDialog */}
      <ConfirmDialog
        open={confirmState.open}
        title={confirmState.title}
        message={confirmState.message}
        variant={confirmState.variant}
        onConfirm={() => {
          setConfirmState(prev => ({ ...prev, open: false }));
          confirmState.onConfirm();
        }}
        onCancel={() => setConfirmState(prev => ({ ...prev, open: false }))}
      />

      {/* 文件信息编辑对话框 */}
      {fileOps.editingFile && (
        <FileInfoEditDialog
          file={fileOps.editingFile}
          isOpen={!!fileOps.editingFile}
          onClose={() => fileOps.setEditingFile(null)}
          onSave={() => {
            loadRegulationFiles();
            fileOps.setEditingFile(null);
          }}
        />
      )}
    </div>
  );
};

export default LeftPanel;
