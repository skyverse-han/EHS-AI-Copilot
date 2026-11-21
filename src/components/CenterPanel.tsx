import React, { useEffect, useCallback, useState } from 'react';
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
  const [reportContent, setReportContent] = useState<string>('');
  const [showEditDialog, setShowEditDialog] = useState(false);

  const activeTab = openTabs.find(t => t.id === activeTabId);
  const activeReportId = activeTab?.type === 'report' ? activeTab.reportId : undefined;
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

  const loadReport = useCallback(async (reportId: string) => {
    const token = captureCompanySession();
    if (!token.companyId) return;
    const api = getCompanyScopedAPI(window.electronAPI, token);
    if (!api) return;
    try {
      const result = await api.getReports();
      if (!isCompanySessionCurrent(token)) return;
      if (result.success) {
        const report = (result.data || []).find(r => r.id === reportId);
        setReportContent(report?.content ?? '');
      }
    } catch (error) {
      if (error instanceof StaleCompanySessionError || !isCompanySessionCurrent(token)) return;
      console.error('加载报告失败:', error);
    }
  }, []);

  useEffect(() => {
    if (activeReportId !== undefined) {
      loadReport(activeReportId);
    }
  }, [activeReportId, loadReport]);

  const handleUpdateStatus = useCallback(async (articleId: string, isCompliant: boolean | null | 'not_applicable') => {
    const token = captureCompanySession();
    try {
      await updateArticleStatus(articleId, isCompliant);
      if (!isCompanySessionCurrent(token)) return;
      if (isCompliant === false) {
        setSelectedArticleId(articleId);
        setShowNonComplianceModal(true);
      }
    } catch (error) {
      if (error instanceof StaleCompanySessionError || !isCompanySessionCurrent(token)) return;
      toast(`更新合规状态失败: ${error instanceof Error ? error.message : '未知错误'}`, 'error');
    }
  }, [updateArticleStatus]);

  const handleUpdateNote = useCallback(async (articleId: string, notes: string) => {
    const token = captureCompanySession();
    try {
      await updateArticleNote(articleId, notes);
    } catch (error) {
      if (error instanceof StaleCompanySessionError || !isCompanySessionCurrent(token)) return;
      toast(`更新备注失败: ${error instanceof Error ? error.message : '未知错误'}`, 'error');
    }
  }, [updateArticleNote]);

  const handleUpdateContent = useCallback(async (articleId: string, content: string) => {
    const token = captureCompanySession();
    try {
      await updateArticleContent(articleId, content);
    } catch (error) {
      if (error instanceof StaleCompanySessionError || !isCompanySessionCurrent(token)) return;
      toast(`更新条款内容失败: ${error instanceof Error ? error.message : '未知错误'}`, 'error');
    }
  }, [updateArticleContent]);

  const handleDeleteArticle = useCallback(async (articleId: string) => {
    const token = captureCompanySession();
    try {
      await deleteArticle(articleId);
    } catch (error) {
      if (error instanceof StaleCompanySessionError || !isCompanySessionCurrent(token)) return;
      toast(`删除条款失败: ${error instanceof Error ? error.message : '未知错误'}`, 'error');
    }
  }, [deleteArticle]);

  const handleBatchUpdateStatus = useCallback(async (articleIds: string[], status: boolean | null | 'not_applicable') => {
    const token = captureCompanySession();
    try {
      await batchUpdateStatus(articleIds, status);
    } catch (error) {
      if (error instanceof StaleCompanySessionError || !isCompanySessionCurrent(token)) return;
      toast(`批量更新合规状态失败: ${error instanceof Error ? error.message : '未知错误'}`, 'error');
    }
  }, [batchUpdateStatus]);

  const handleExportExcel = useCallback(async () => {
    if (!currentFile) return;
    const token = captureCompanySession();
    if (!token.companyId) return;
    const api = getCompanyScopedAPI(window.electronAPI, token);
    if (!api) return;
    try {
      const result = await api.exportArticlesExcel(currentFile.id);
      if (!isCompanySessionCurrent(token)) return;
      if (result && !result.success && result.error !== '用户取消' && result.code !== 'USER_CANCELED') {
        await api.showMessageBox({
          type: 'error',
          title: '导出失败',
          message: result.error || '导出 Excel 失败',
        });
      }
    } catch (error) {
      if (error instanceof StaleCompanySessionError || !isCompanySessionCurrent(token)) return;
      console.error('导出Excel失败:', error);
    }
  }, [currentFile]);

  const handleArticleExpand = useCallback((articleId: string | null) => {
    setActiveArticle(articleId).catch(err => {
      console.error('法条引力检索失败:', err);
    });
  }, [setActiveArticle]);

  const handleNonComplianceSubmit = useCallback(async (detail: { description: string; remediationPlan: string; responsiblePerson: string; deadline: string }) => {
    if (!selectedArticleId) return;
    const token = captureCompanySession();
    if (!token.companyId) return;
    const api = getCompanyScopedAPI(window.electronAPI, token);
    if (!api) {
      toast('当前环境不支持保存不合规详情', 'error');
      return;
    }
    const targetFileId = useRegulationStore.getState().currentFile?.id;
    try {
      const result = await api.updateArticleNonCompliance(selectedArticleId, detail);
      if (!isCompanySessionCurrent(token)) return;
      if (result && !result.success) {
        toast(`保存不合规详情失败: ${result.error || '未知错误'}`, 'error');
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
      if (!isCompanySessionCurrent(token)) return;
      setShowNonComplianceModal(false);
      setSelectedArticleId(null);
    } catch (error) {
      if (error instanceof StaleCompanySessionError || !isCompanySessionCurrent(token)) return;
      toast(`保存不合规详情失败: ${error instanceof Error ? error.message : '未知错误'}`, 'error');
    }
  }, [selectedArticleId]);

  const handleCloseNonCompliance = useCallback(() => {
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
      toast(`添加条款失败: ${error instanceof Error ? error.message : '未知错误'}`, 'error');
    }
  }, [currentFile, addArticle]);

  if (!activeTab) {
    return (
      <div className="h-full bg-bg-dark flex flex-col">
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
              onClick={() => setActiveTab(tab.id)}
              className={`flex items-center px-4 h-full cursor-pointer transition-colors group relative ${
                tab.id === activeTabId
                  ? 'bg-bg-dark text-text-primary'
                  : 'text-text-muted hover:text-text-secondary hover:bg-bg-hover/50'
              }`}
            >
              {tab.type === 'report' && (
                <svg className="w-3 h-3 mr-1.5 text-accent-purple" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z"/><polyline points="14,2 14,8 20,8"/>
                </svg>
              )}
              <span className="text-xs truncate max-w-[140px] font-medium" title={tab.title}>{tab.title}</span>
              <button
                onClick={(e) => { e.stopPropagation(); closeTab(tab.id); }}
                className="ml-2 w-4 h-4 flex items-center justify-center rounded-md text-text-muted hover:text-danger hover:bg-danger/10 opacity-0 group-hover:opacity-100 transition-all"
              >
                <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
              </button>
              {tab.id === activeTabId && (
                <div className="absolute bottom-0 left-2 right-2 h-[2px] rounded-full" style={{ background: 'var(--brand-gradient)' }} />
              )}
            </div>
          ))}
        </div>
      </div>

      {/* Report content view */}
      {isReportTab ? (
        <ReportRenderer content={reportContent} />
      ) : (
        <>
          {/* Regulation info header */}
          {currentFile && (
            <div className="sticky top-0 z-[20] border-b border-border bg-bg-card/50 backdrop-blur-sm p-5 flex-shrink-0">
              <div className="flex items-start justify-between">
                <div className="flex-1">
                  <h2 className="text-lg font-semibold text-text-heading tracking-tight">{currentFile.regulationName}</h2>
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
                      {currentFile.publishOrg || '未知'}
                    </span>
                    <span>发布: {currentFile.publishDate || '未知'}</span>
                    <span>生效: {currentFile.effectiveDate || '未知'}</span>
                  </div>
                </div>
                <button
                  onClick={() => setShowEditDialog(true)}
                  className="px-3 py-1.5 bg-bg-card border border-border text-text-secondary rounded-lg text-xs hover:bg-bg-hover hover:text-text-primary transition-colors flex items-center gap-1"
                >
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M11 4H4a2 2 0 00-2 2v14a2 2 0 002 2h14a2 2 0 002-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 013 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
                  编辑
                </button>
              </div>
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <StatusBadge label="合规" count={currentFile.compliantCount} variant="success" />
                <StatusBadge label="不合规" count={currentFile.nonCompliantCount} variant="danger" />
                <StatusBadge label="不涉及" count={currentFile.notApplicableCount || 0} variant="info" />
                <StatusBadge label="待确认" count={currentFile.unjudgedCount} variant="warning" />
                <div className="ml-auto flex items-center gap-2">
                  <span className="text-xs text-text-muted">合规率</span>
                  <span className="text-sm font-semibold text-text-heading">{currentFile.complianceRate.toFixed(1)}%</span>
                </div>
              </div>
              <div className="mt-3 h-1.5 bg-bg-dark rounded-full overflow-hidden">
                <div className="h-full rounded-full transition-all" style={{
                  width: `${currentFile.complianceRate}%`,
                  background: 'var(--brand-gradient)',
                }} />
              </div>
            </div>
          )}

          {/* Article table */}
          <div className="flex-1 overflow-hidden">
            {currentFile && (
              <ArticleTable
                articles={articles}
                onUpdateStatus={handleUpdateStatus}
                onUpdateNote={handleUpdateNote}
                onUpdateContent={handleUpdateContent}
                onDeleteArticle={handleDeleteArticle}
                onAddArticle={handleAddArticle}
                onBatchUpdateStatus={handleBatchUpdateStatus}
                onExportExcel={handleExportExcel}
                onArticleExpand={handleArticleExpand}
                scrollToArticleId={scrollToArticleId}
              />
            )}
          </div>
        </>
      )}

      {/* Non-compliance detail modal */}
      {showNonComplianceModal && selectedArticleId && (
        <NonComplianceModal
          articleId={selectedArticleId}
          initialDetail={articles.find(a => a.id === selectedArticleId)?.nonComplianceDetail}
          onSubmit={handleNonComplianceSubmit}
          onClose={handleCloseNonCompliance}
        />
      )}

      {/* File info edit dialog */}
      {showEditDialog && currentFile && (
        <FileInfoEditDialog
          file={currentFile}
          isOpen={showEditDialog}
          onClose={handleEditDialogClose}
          onSave={handleEditDialogSave}
        />
      )}
    </div>
  );
};

export default CenterPanel;
