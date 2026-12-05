import { translate } from '@/i18n/translate';
import React, { useState, useEffect, useCallback, useMemo, useDeferredValue } from 'react';
import { RegulationFile } from '@/types';
import { useRegulationStore } from '@/store/regulationStore';
import { useUIStore } from '@/store/uiStore';
import { useSettingsStore } from '@/store/settingsStore';
import { useCompanyStore, CompanyInfo } from '@/store/companyStore';
import { useLocaleStore } from '@/store/localeStore';
import { useFileUpload } from '@/hooks/useFileUpload';
import { useReportOperations, ConfirmRequest } from '@/hooks/useReportOperations';
import { useRegulationFileOperations } from '@/hooks/useRegulationFileOperations';
import { useImportExport } from '@/hooks/useImportExport';
import { toast, ConfirmDialog } from '@/components/ui';
import FileInfoEditDialog from '@/components/FileInfoEditDialog';
import { useRegulationScopeRequest } from '@/components/RegulationScopeDialog';
import { useDocumentImportStore } from '@/store/documentImportStore';
import { captureCompanySession, isCompanySessionCurrent } from '@/renderer/api/companySession';
import { useBusinessOperation } from '@/components/ui/useBusinessOperation';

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
import { useFileDrop } from '@/components/leftpanel/useFileDrop';

interface ConfirmState extends ConfirmRequest {
  open: boolean;
  confirmText?: string;
}

const LeftPanel: React.FC = () => {
  const [searchTerm, setSearchTerm] = useState('');
  const debouncedSearchTerm = useDeferredValue(searchTerm);
  const [activeGroup, setActiveGroup] = useState<'regulations' | 'reports'>('regulations');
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
  const openTabs = useUIStore(s => s.openTabs);
  const activeTabId = useUIStore(s => s.activeTabId);
  const regulationTabs = useMemo(() => new Map(openTabs.flatMap(tab =>
    tab.type === 'regulation' ? [[tab.regulationFileId, tab.id] as const] : []
  )), [openTabs]);
  const activeTab = openTabs.find(tab => tab.id === activeTabId);

  const loadSettings = useSettingsStore(s => s.loadSettings);
  const importJobs = useDocumentImportStore(s => s.jobs);
  const openDocumentWorkspace = useDocumentImportStore(s => s.setWorkspaceOpen);

  const activeCompany = useCompanyStore(s => s.activeCompany);
  const companies = useCompanyStore(s => s.companies);
  const switchCompany = useCompanyStore(s => s.switchCompany);
  const deleteCompany = useCompanyStore(s => s.deleteCompany);
  const deleteCompanyOperation = useBusinessOperation();

  const { isUploading, uploadProgress, handleFileSelect, handleDrop, fileInputRef } = useFileUpload();
  const { isDragging, dropHandlers } = useFileDrop(handleDrop);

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
    requestScope({ title: translate('单法规报告'), fileIds: [fileId], requiredFileId: fileId,
      onConfirm: scope => void handleGenerateSingleReport(fileId, scope) });
  }, [requestScope, handleGenerateSingleReport]);
  const requestEnterpriseReport = useCallback(async (fileIds?: string[]) => {
    requestScope({ title: fileIds?.length ? translate('选中法规报告') : translate('企业整体报告'), fileIds,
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

  const handleDeleteCompany = (company: CompanyInfo) => {
    if (deleteCompanyOperation.busy) return;
    const token = captureCompanySession();
    setConfirmState({
      open: true,
      title: translate('确认删除企业'),
      message: useLocaleStore.getState().language === 'en'
        ? `Delete “${company.name}”?\nData directory: ${company.dataPath}\nThis permanently deletes that directory, including its database and files.`
        : `确认删除「${company.name}」吗？\n数据目录：${company.dataPath}\n此操作将永久删除该目录及其中的数据库和文件。`,
      variant: 'danger',
      confirmText: translate('确认删除'),
      onConfirm: () => {
        const state = useCompanyStore.getState();
        const target = state.companies.find(item => item.id === company.id);
        if (!isCompanySessionCurrent(token) || target?.dataPath !== company.dataPath ||
            target.name !== company.name || state.activeCompany?.id === company.id) return;

        void deleteCompanyOperation.run(async isCurrent => {
          try {
            await deleteCompany(company.id);
            if (isCurrent()) setShowCompanyMenu(false);
          } catch (error) {
            if (isCurrent()) toast(useLocaleStore.getState().language === 'en'
              ? `Failed to delete “${company.name}”: ${error instanceof Error ? error.message : 'Please try again'}`
              : `删除「${company.name}」失败：${error instanceof Error ? error.message : '请重试'}`, 'error');
          }
        });
      },
    });
  };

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
      className="relative h-full bg-bg-darkest flex flex-col select-none"
      {...dropHandlers}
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
              <span>{translate("导入任务与法规搜索")}</span>
              <span className="motion-number text-accent-primary">{importJobs.filter(job => ['pending', 'parsing', 'needs_review', 'failed', 'interrupted'].includes(job.status)).length}</span>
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
      <div key={activeGroup} className="motion-content min-h-0 flex-1 overflow-y-auto px-2 pb-2">
        {activeGroup === 'regulations' ? (
          <RegulationList
            files={filteredFiles}
            currentFile={currentFile}
            selectedFileIds={fileOps.selectedFileIds}
            isTabOpen={id => regulationTabs.get(id) ?? null}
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
            activeReportId={activeTab?.type === 'report' ? activeTab.reportId : undefined}
            onOpenReport={(report) => openReportTab(report.id, report.title)}
            onExportReport={handleExportReport}
            onDeleteReport={handleDeleteReport}
          />
        )}
      </div>
      <DragOverlay show={isDragging} />

      {/* Bottom status bar */}
      <div className="px-4 py-3 border-t border-border">
        <CompanySwitcher
          activeCompany={activeCompany}
          companies={companies}
          showMenu={showCompanyMenu}
          onToggleMenu={() => setShowCompanyMenu(open => !open)}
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
        confirmText={confirmState.confirmText}
        variant={confirmState.variant}
        onConfirm={() => {
          setConfirmState(prev => ({ ...prev, open: false }));
          confirmState.onConfirm();
        }}
        onCancel={() => setConfirmState(prev => ({ ...prev, open: false }))}
      />

      {/* 文件信息编辑对话框 */}
      <FileInfoEditDialog
          file={fileOps.editingFile}
          isOpen={!!fileOps.editingFile}
          onClose={() => fileOps.setEditingFile(null)}
          onSave={() => {
            loadRegulationFiles();
            fileOps.setEditingFile(null);
          }}
      />
    </div>
  );
};

export default LeftPanel;
