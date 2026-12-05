import { translate } from '@/i18n/translate';
import React, { useEffect, useCallback, useRef, useState } from 'react';
import { useRegulationStore } from '../store/regulationStore';
import { useUIStore } from '../store/uiStore';
import { useGraphStore } from '../store/graphStore';
import ArticleTable from './table/ArticleTable';
import EmptyState from './EmptyState';
import NonComplianceModal from './NonComplianceModal';
import CategoryBadge from './CategoryBadge';
import FileInfoEditDialog from './FileInfoEditDialog';
import ReportRenderer from './ReportRenderer';
import { StatusBadge, toast } from './ui';
import { useBusinessOperation } from './ui/useBusinessOperation';
import {
  captureCompanySession,
  getCompanyScopedAPI,
  isCompanySessionCurrent,
  StaleCompanySessionError,
} from '@/renderer/api/companySession';

const CenterPanel: React.FC = () => {
  const openTabs = useUIStore(s => s.openTabs);
  const activeTabId = useUIStore(s => s.activeTabId);
  const closeTab = useUIStore(s => s.closeTab);
  const setActiveTab = useUIStore(s => s.setActiveTab);
  const currentFile = useRegulationStore(s => s.currentFile);
  const articles = useRegulationStore(s => s.articles);
  const setCurrentFile = useRegulationStore(s => s.setCurrentFile);
  const updateArticleStatus = useRegulationStore(s => s.updateArticleStatus);
  const updateArticleNote = useRegulationStore(s => s.updateArticleNote);
  const updateArticleContent = useRegulationStore(s => s.updateArticleContent);
  const deleteArticle = useRegulationStore(s => s.deleteArticle);
  const addArticle = useRegulationStore(s => s.addArticle);
  const batchUpdateStatus = useRegulationStore(s => s.batchUpdateStatus);
  const loadArticles = useRegulationStore(s => s.loadArticles);
  const loadRegulationFiles = useRegulationStore(s => s.loadRegulationFiles);
  const categories = useRegulationStore(s => s.categories);
  const setActiveArticle = useGraphStore(s => s.setActiveArticle);
  const scrollToArticleId = useGraphStore(s => s.scrollToArticleId);
  const [showNonComplianceModal, setShowNonComplianceModal] = useState(false);
  const [selectedArticleId, setSelectedArticleId] = useState<string | null>(null);
  const [report, setReport] = useState<{ id: string; content?: string; error?: string } | null>(null);
  const [showEditDialog, setShowEditDialog] = useState(false);
  const assessmentRequest = useRef(0);
  const detailRequest = useRef(0);
  const exportOperation = useBusinessOperation();

  const activeTab = openTabs.find(t => t.id === activeTabId);
  const activeReportId = activeTab?.type === 'report' ? activeTab.reportId : undefined;
  const activeRegulationId = activeTab?.type === 'regulation' ? activeTab.regulationFileId : undefined;
  const isReportTab = activeReportId !== undefined;

  useEffect(() => {
    if (activeTab && activeTab.type === 'regulation') {
      const files = useRegulationStore.getState().regulationFiles;
      const file = files.find(f => f.id === activeTab.regulationFileId);
      if (file && currentFile?.id !== file.id) {
        setCurrentFile(file);
        loadArticles(file.id);
      }
    }
  }, [activeTabId, activeTab]);

  useEffect(() => {
    setSelectedArticleId(null);
    setShowNonComplianceModal(false);
    setShowEditDialog(false);
    return () => {
      assessmentRequest.current += 1;
      detailRequest.current += 1;
    };
  }, [activeTabId]);

  useEffect(() => {
    if (activeReportId === undefined) return;
    const token = captureCompanySession();
    if (!token.companyId) return;
    let current = true;
    const isCurrent = () => current && isCompanySessionCurrent(token);
    setReport(null);
    void (async () => {
      try {
        const api = getCompanyScopedAPI(window.electronAPI, token);
        const result = await api.getReports();
        if (!isCurrent()) return;
        const item = result.success ? result.data.find(row => row.id === activeReportId) : undefined;
        setReport(item ? { id: activeReportId, content: item.content } : { id: activeReportId, error: translate('报告当前不可用。') });
      } catch (error) {
        if (error instanceof StaleCompanySessionError || !isCurrent()) return;
        setReport({ id: activeReportId, error: error instanceof Error ? error.message : translate('无法读取报告。') });
      }
    })();
    return () => { current = false; };
  }, [activeReportId]);

  const handleUpdateStatus = useCallback(async (articleId: string, isCompliant: boolean | null | 'not_applicable') => {
    const token = captureCompanySession();
    const request = ++assessmentRequest.current;
    const activeTab = useUIStore.getState().activeTabId;
    try {
      await updateArticleStatus(articleId, isCompliant);
      if (!isCompanySessionCurrent(token)) return;
      if (isCompliant === false && request === assessmentRequest.current && useUIStore.getState().activeTabId === activeTab) {
        detailRequest.current += 1;
        setSelectedArticleId(articleId);
        setShowNonComplianceModal(true);
      }
    } catch (error) {
      if (error instanceof StaleCompanySessionError || !isCompanySessionCurrent(token)) return;
      toast(translate(`更新合规状态失败: ${error instanceof Error ? error.message : '未知错误'}`), 'error');
    }
  }, [updateArticleStatus]);

  const handleUpdateNote = useCallback(async (articleId: string, notes: string) => {
    const token = captureCompanySession();
    try {
      await updateArticleNote(articleId, notes);
    } catch (error) {
      if (error instanceof StaleCompanySessionError || !isCompanySessionCurrent(token)) return;
      toast(translate(`更新备注失败: ${error instanceof Error ? error.message : '未知错误'}`), 'error');
    }
  }, [updateArticleNote]);

  const handleUpdateContent = useCallback(async (articleId: string, content: string) => {
    const token = captureCompanySession();
    try {
      await updateArticleContent(articleId, content);
    } catch (error) {
      if (error instanceof StaleCompanySessionError || !isCompanySessionCurrent(token)) return;
      toast(translate(`更新条款内容失败: ${error instanceof Error ? error.message : '未知错误'}`), 'error');
    }
  }, [updateArticleContent]);

  const handleDeleteArticle = useCallback(async (articleId: string) => {
    const token = captureCompanySession();
    try {
      await deleteArticle(articleId);
    } catch (error) {
      if (error instanceof StaleCompanySessionError || !isCompanySessionCurrent(token)) return;
      toast(translate(`删除条款失败: ${error instanceof Error ? error.message : '未知错误'}`), 'error');
    }
  }, [deleteArticle]);

  const handleBatchUpdateStatus = useCallback(async (articleIds: string[], status: boolean | null | 'not_applicable') => {
    const token = captureCompanySession();
    try {
      await batchUpdateStatus(articleIds, status);
    } catch (error) {
      if (error instanceof StaleCompanySessionError || !isCompanySessionCurrent(token)) return;
      toast(translate(`批量更新合规状态失败: ${error instanceof Error ? error.message : '未知错误'}`), 'error');
    }
  }, [batchUpdateStatus]);

  const handleExportExcel = () => {
    if (!currentFile) return;
    void exportOperation.run(async (isCurrent, token) => {
      try {
        const api = getCompanyScopedAPI(window.electronAPI, token, { allowUserCanceled: true });
        await api.exportArticlesExcel(currentFile.id);
      } catch (error) {
        if (!isCurrent() || error instanceof StaleCompanySessionError) return;
        toast(translate(`条款导出失败：${error instanceof Error ? error.message : '请重试'}`), 'error');
      }
    });
  };

  const handleArticleExpand = useCallback((articleId: string | null) => {
    setActiveArticle(articleId).catch(err => {
      console.error(translate('法条引力检索失败:'), err);
    });
  }, [setActiveArticle]);

  const handleNonComplianceSubmit = useCallback(async (detail: { description: string; remediationPlan: string; responsiblePerson: string; deadline: string }) => {
    if (!selectedArticleId) return;
    const token = captureCompanySession();
    if (!token.companyId) return;
    const api = getCompanyScopedAPI(window.electronAPI, token);
    if (!api) {
      toast(translate('当前环境不支持保存不合规详情'), 'error');
      return;
    }
    const targetFileId = useRegulationStore.getState().currentFile?.id;
    const request = ++detailRequest.current;
    try {
      const result = await api.updateArticleNonCompliance(selectedArticleId, detail);
      if (!isCompanySessionCurrent(token)) return;
      if (result && !result.success) {
        toast(translate(`保存不合规详情失败: ${result.error || '未知错误'}`), 'error');
        return;
      }
      const store = useRegulationStore.getState();
      const baseArticles = (targetFileId && store.articlesMap[targetFileId])
        || (store.currentFile?.id === targetFileId ? store.articles : []);
      const updatedArticles = baseArticles.map(article =>
        article.id === selectedArticleId ? { ...article, nonComplianceDetail: detail } : article
      );
      if (targetFileId) {
        useRegulationStore.setState(state => ({
          articles: state.currentFile?.id === targetFileId ? updatedArticles : state.articles,
          articlesMap: { ...state.articlesMap, [targetFileId]: updatedArticles },
        }));
      }
      if (!isCompanySessionCurrent(token) || request !== detailRequest.current) return;
      setShowNonComplianceModal(false);
      setSelectedArticleId(null);
    } catch (error) {
      if (error instanceof StaleCompanySessionError || !isCompanySessionCurrent(token)) return;
      toast(translate(`保存不合规详情失败: ${error instanceof Error ? error.message : '未知错误'}`), 'error');
    }
  }, [selectedArticleId]);

  const handleCloseNonCompliance = useCallback(() => {
    detailRequest.current += 1;
    setShowNonComplianceModal(false);
    setSelectedArticleId(null);
  }, []);

  const handleEditDialogClose = useCallback(() => {
    setShowEditDialog(false);
  }, []);

  const handleEditDialogSave = useCallback(() => {
    loadRegulationFiles();
    setShowEditDialog(false);
  }, [loadRegulationFiles]);

  const handleAddArticle = useCallback(async (num: string, content: string) => {
    if (!currentFile) return;
    const token = captureCompanySession();
    try {
      await addArticle(currentFile.id, num, content);
    } catch (error) {
      if (error instanceof StaleCompanySessionError || !isCompanySessionCurrent(token)) return;
      toast(translate(`添加条款失败: ${error instanceof Error ? error.message : '未知错误'}`), 'error');
    }
  }, [currentFile, addArticle]);

  if (!activeTab) {
    return (
      <div className="motion-content h-full bg-bg-dark flex flex-col">
        <EmptyState />
      </div>
    );
  }

  return (
    <div className="h-full bg-bg-dark flex flex-col">
      {/* Tab bar */}
      <div className="flex items-center border-b border-border bg-bg-darkest/50 backdrop-blur-sm h-10 flex-shrink-0">
        <div className="flex-1 flex items-center overflow-x-auto">
          {openTabs.map(tab => (
            <div
              key={tab.id}
              className={`flex shrink-0 items-center px-2 h-full transition-colors relative ${
                tab.id === activeTabId
                  ? 'bg-bg-dark text-text-primary'
                  : 'text-text-muted hover:text-text-secondary hover:bg-bg-hover/50'
              }`}
            >
              <button type="button" aria-current={tab.id === activeTabId || undefined} onClick={() => setActiveTab(tab.id)} className="flex min-w-0 items-center rounded px-1 py-2">
              {tab.type === 'report' && (
                <svg className="w-3 h-3 mr-1.5 text-accent-purple" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z"/><polyline points="14,2 14,8 20,8"/>
                </svg>
              )}
              <span className="text-xs truncate max-w-[140px] font-medium" title={tab.title}>{tab.title}</span>
              </button>
              <button
                onClick={(e) => { e.stopPropagation(); closeTab(tab.id); }}
                aria-label={translate(`关闭 ${tab.title}`)}
                className="motion-control ml-1 grid size-6 place-items-center rounded-md text-text-muted hover:text-danger hover:bg-danger/10"
              >
                <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
              </button>
              {tab.id === activeTabId && (
                <div className="motion-feedback absolute bottom-0 left-2 right-2 h-[2px] rounded-full" style={{ background: 'var(--brand-gradient)' }} />
              )}
            </div>
          ))}
        </div>
      </div>

      {/* Report content view */}
      {isReportTab ? (
        <div className="min-h-0 flex flex-1 flex-col" aria-busy={report?.id !== activeReportId}>
          {report?.id !== activeReportId ? (
            <p role="status" className="motion-feedback p-6 text-sm text-text-muted">{translate("正在读取报告…")}</p>
          ) : report.error ? (
            <p role="alert" className="motion-feedback p-6 text-sm text-danger">{report.error}</p>
          ) : (
            <div key={report.id} className="motion-content min-h-0 flex flex-1 flex-col"><ReportRenderer content={report.content ?? ''} /></div>
          )}
        </div>
      ) : (
        <>
          {/* Regulation info header */}
          {currentFile?.id === activeRegulationId && currentFile && (
            <div key={currentFile.id} className="motion-content sticky top-0 z-[20] border-b border-border bg-bg-card/50 backdrop-blur-sm p-3 sm:p-5 flex-shrink-0">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0 flex-1">
                  <h2 className="break-words text-lg font-semibold text-text-heading tracking-tight">{currentFile.regulationName}</h2>
                  <div className="mt-2 flex flex-wrap items-center gap-3 text-xs text-text-secondary">
                    {currentFile.categoryName && (
                      <CategoryBadge
                        categoryName={currentFile.categoryName}
                        parentCategoryName={(() => {
                          const cat = categories.find(c => c.id === currentFile.categoryId);
                          if (cat?.parentId) return categories.find(c => c.id === cat.parentId)?.name;
                          return undefined;
                        })()}
                        size="md"
                      />
                    )}
                    <span className="flex items-center gap-1">
                      <svg className="w-3 h-3 text-text-muted" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M3 21h18M3 7l9-4 9 4M4 7v10M20 7v10"/></svg>
                      {currentFile.publishOrg || translate('未知')}
                    </span>
                    <span>{translate("发布:")} {currentFile.publishDate || translate('未知')}</span>
                    <span>{translate("生效:")} {currentFile.effectiveDate || translate('未知')}</span>
                  </div>
                </div>
                <button
                  onClick={() => setShowEditDialog(true)}
                  className="motion-control shrink-0 px-3 py-1.5 bg-bg-card border border-border text-text-secondary rounded-lg text-xs hover:bg-bg-hover hover:text-text-primary flex items-center gap-1"
                >
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M11 4H4a2 2 0 00-2 2v14a2 2 0 002 2h14a2 2 0 002-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 013 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
                  {translate("编辑")}
                </button>
              </div>
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <StatusBadge label={translate('合规')} count={currentFile.compliantCount} variant="success" />
                <StatusBadge label={translate('不合规')} count={currentFile.nonCompliantCount} variant="danger" />
                <StatusBadge label={translate('不涉及')} count={currentFile.notApplicableCount || 0} variant="info" />
                <StatusBadge label={translate('待确认')} count={currentFile.unjudgedCount} variant="warning" />
                <div className="ml-auto flex items-center gap-2">
                  <span className="text-xs text-text-muted">{translate("合规率")}</span>
                  <span key={currentFile.complianceRate} className="motion-number text-sm font-semibold text-text-heading">{currentFile.complianceRate.toFixed(1)}%</span>
                </div>
              </div>
              <div className="mt-3 h-1.5 bg-bg-dark rounded-full overflow-hidden">
                <div className="motion-meter h-full rounded-full" style={{
                  transform: `scaleX(${currentFile.complianceRate / 100})`,
                  background: 'var(--brand-gradient)',
                }} />
              </div>
            </div>
          )}

          {/* Article table */}
          <div className="flex-1 overflow-hidden">
            {currentFile?.id === activeRegulationId && currentFile && (
              <ArticleTable
                key={currentFile.id}
                articles={articles}
                onUpdateStatus={handleUpdateStatus}
                onUpdateNote={handleUpdateNote}
                onUpdateContent={handleUpdateContent}
                onDeleteArticle={handleDeleteArticle}
                onAddArticle={handleAddArticle}
                onBatchUpdateStatus={handleBatchUpdateStatus}
                onExportExcel={handleExportExcel}
                exportingExcel={exportOperation.busy}
                onArticleExpand={handleArticleExpand}
                scrollToArticleId={scrollToArticleId}
              />
            )}
          </div>
        </>
      )}

      {/* Non-compliance detail modal */}
      <NonComplianceModal
          articleId={selectedArticleId}
          isOpen={showNonComplianceModal}
          initialDetail={articles.find(a => a.id === selectedArticleId)?.nonComplianceDetail}
          onSubmit={handleNonComplianceSubmit}
          onClose={handleCloseNonCompliance}
      />

      {/* File info edit dialog */}
      <FileInfoEditDialog
          file={currentFile}
          isOpen={showEditDialog}
          onClose={handleEditDialogClose}
          onSave={handleEditDialogSave}
      />
    </div>
  );
};

export default CenterPanel;
