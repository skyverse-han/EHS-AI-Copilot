import React, { useEffect, useCallback, useState } from 'react';
import { useRegulationStore } from '../store/regulationStore';
import { useUIStore } from '../store/uiStore';
import { useGraphStore } from '../store/graphStore';
import ArticleTable from './table/ArticleTable';
import EmptyState from './EmptyState';
import NonComplianceModal from './NonComplianceModal';
import CategoryBadge from './CategoryBadge';
import FileInfoEditDialog from './FileInfoEditDialog';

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
  const [showNonComplianceModal, setShowNonComplianceModal] = useState(false);
  const [selectedArticleId, setSelectedArticleId] = useState<string | null>(null);
  const [reportContent, setReportContent] = useState<string>('');
  const [reportTitle, setReportTitle] = useState<string>('');
  const [showEditDialog, setShowEditDialog] = useState(false);

  const activeTab = openTabs.find(t => t.id === activeTabId);
  const isReportTab = activeTab?.type === 'report';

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
    if (!window.electronAPI) return;
    try {
      const result = await window.electronAPI.getReports();
      if (result.success) {
        const report = result.data.find((r: any) => r.id === reportId);
        if (report) {
          setReportContent(report.content);
          setReportTitle(report.title);
        }
      }
    } catch (e) {
      console.error('加载报告失败:', e);
    }
  }, []);

  useEffect(() => {
    if (isReportTab && activeTab) {
      loadReport(activeTab.regulationFileId);
    }
  }, [activeTabId, isReportTab, activeTab, loadReport]);

  const handleUpdateStatus = useCallback(async (articleId: string, isCompliant: boolean | null | 'not_applicable') => {
    if (isCompliant === false) {
      const article = articles.find(a => a.id === articleId);
      setSelectedArticleId(articleId);
      setShowNonComplianceModal(true);
    }

    await updateArticleStatus(articleId, isCompliant);
  }, [updateArticleStatus, articles]);

  const handleUpdateNote = useCallback(async (articleId: string, notes: string) => {
    await updateArticleNote(articleId, notes);
  }, [updateArticleNote]);

  const handleExportExcel = useCallback(async () => {
    if (!currentFile || !window.electronAPI) return;
    try {
      const result = await window.electronAPI.exportArticlesExcel(currentFile.id);
      if (result && !result.success && !result.canceled) {
        await window.electronAPI.showMessageBox({
          type: 'error',
          title: '导出失败',
          message: result.error || '导出 Excel 失败',
        });
      }
    } catch (e: any) {
      console.error('导出Excel失败:', e);
    }
  }, [currentFile]);

  const handleArticleExpand = useCallback((articleId: string | null) => {
    setActiveArticle(articleId).catch(err => {
      console.error('法条引力检索失败:', err);
    });
  }, [setActiveArticle]);

  const handleNonComplianceSubmit = useCallback(async (detail: { description: string; remediationPlan: string; responsiblePerson: string; deadline: string }) => {
    if (selectedArticleId && window.electronAPI) {
      await window.electronAPI.updateArticleNonCompliance(selectedArticleId, detail);
      const store = useRegulationStore.getState();
      const updatedArticles = store.articles.map(a =>
        a.id === selectedArticleId ? { ...a, nonComplianceDetail: detail } : a
      );
      useRegulationStore.setState({
        articles: updatedArticles,
        articlesMap: { ...store.articlesMap, [store.currentFile?.id || '']: updatedArticles }
      });
    }
    setShowNonComplianceModal(false);
    setSelectedArticleId(null);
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

  const handleAddArticle = useCallback((num: string, content: string) => {
    if (currentFile) addArticle(currentFile.id, num, content);
  }, [currentFile, addArticle]);

  const renderMarkdown = (md: string) => {
    const lines = md.split('\n');
    const elements: React.ReactNode[] = [];
    let i = 0;

    while (i < lines.length) {
      const line = lines[i];

      if (line.startsWith('| ') && line.includes('|')) {
        const tableRows: string[][] = [];
        while (i < lines.length && lines[i].startsWith('|') && lines[i].includes('|')) {
          const cells = lines[i].split('|').filter(c => c.trim()).map(c => c.trim());
          if (!cells.every(c => /^[-]+$/.test(c))) {
            tableRows.push(cells);
          }
          i++;
        }
        if (tableRows.length > 0) {
          elements.push(
            <table key={`table-${i}`} className="w-full border-collapse my-3">
              <tbody>
                {tableRows.map((row, ri) => (
                  <tr key={ri} className="border-b border-border/30">
                    {row.map((cell, ci) => (
                      <td key={ci} className="px-4 py-2.5 text-sm text-text-primary">{cell}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          );
        }
        continue;
      }

      if (line.startsWith('# ')) { elements.push(<h1 key={i} className="text-xl font-semibold text-text-heading mb-3 mt-5">{line.slice(2)}</h1>); i++; continue; }
      if (line.startsWith('## ')) { elements.push(<h2 key={i} className="text-base font-semibold text-text-heading mb-2 mt-4 pb-2 border-b border-border/50">{line.slice(3)}</h2>); i++; continue; }
      if (line.startsWith('### ')) { elements.push(<h3 key={i} className="text-sm font-medium text-text-primary mb-1.5 mt-3">{line.slice(4)}</h3>); i++; continue; }
      if (line.startsWith('---')) { elements.push(<hr key={i} className="border-border/50 my-4" />); i++; continue; }
      if (line.startsWith('> ')) { elements.push(<blockquote key={i} className="pl-4 border-l-2 border-accent-primary/50 text-sm text-text-secondary my-2 italic">{line.slice(2)}</blockquote>); i++; continue; }
      if (line.startsWith('- [ ] ') || line.startsWith('- [x] ')) {
        const checked = line.startsWith('- [x] ');
        elements.push(<div key={i} className="flex items-center gap-2 text-sm text-text-primary my-1"><span className="opacity-60">{checked ? '☑' : '☐'}</span><span>{line.slice(6)}</span></div>);
        i++; continue;
      }
      if (line.startsWith('- ')) { elements.push(<div key={i} className="text-sm text-text-primary my-1 ml-4">· {line.slice(2)}</div>); i++; continue; }
      if (line.trim() === '') { elements.push(<div key={i} className="h-3" />); i++; continue; }
      elements.push(<p key={i} className="text-sm text-text-primary leading-relaxed my-1">{line}</p>);
      i++;
    }

    return elements;
  };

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
        <div className="flex-1 overflow-y-auto p-8">
          <div className="max-w-[800px] mx-auto bg-bg-card rounded-2xl border border-border p-8">
            {renderMarkdown(reportContent)}
          </div>
        </div>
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
                onUpdateContent={updateArticleContent}
                onDeleteArticle={deleteArticle}
                onAddArticle={handleAddArticle}
                onBatchUpdateStatus={batchUpdateStatus}
                onExportExcel={handleExportExcel}
                onArticleExpand={handleArticleExpand}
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

const StatusBadge: React.FC<{ label: string; count: number; variant: string }> = ({ label, count, variant }) => {
  const styles: Record<string, { bg: string; text: string; border: string }> = {
    success: { bg: 'bg-success/10', text: 'text-success', border: 'border-success/20' },
    danger: { bg: 'bg-danger/10', text: 'text-danger', border: 'border-danger/20' },
    warning: { bg: 'bg-warning/10', text: 'text-warning', border: 'border-warning/20' },
    info: { bg: 'bg-info/10', text: 'text-info', border: 'border-info/20' },
  };
  const s = styles[variant] || styles.info;
  return (
    <span className={`px-2.5 py-1 rounded-lg text-xs font-medium border ${s.bg} ${s.text} ${s.border}`}>
      {count} {label}
    </span>
  );
};

export default CenterPanel;
