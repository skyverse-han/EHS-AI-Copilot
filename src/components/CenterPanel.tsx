import React, { useEffect, useRef, useCallback } from 'react';
import { useRegulationStore } from '../store/regulationStore';
import { useUIStore } from '../store/uiStore';
import { useGraphStore } from '../store/graphStore';
import ArticleTable from './table/ArticleTable';
import EmptyState from './EmptyState';
import NonComplianceModal from './NonComplianceModal';
import { RegulationArticle } from '../types';

const CenterPanel: React.FC = () => {
  const { openTabs, activeTabId, closeTab, setActiveTab } = useUIStore();
  const { currentFile, articles, setCurrentFile, updateArticleStatus, updateArticleNote, loadArticles } = useRegulationStore();
  const { updateNodeStatus } = useGraphStore();
  const [showNonComplianceModal, setShowNonComplianceModal] = React.useState(false);
  const [selectedArticleId, setSelectedArticleId] = React.useState<string | null>(null);

  const activeTab = openTabs.find(t => t.id === activeTabId);

  useEffect(() => {
    if (activeTab) {
      const files = useRegulationStore.getState().regulationFiles;
      const file = files.find(f => f.id === activeTab.regulationFileId);
      if (file && currentFile?.id !== file.id) {
        setCurrentFile(file);
        loadArticles(file.id);
      }
    }
  }, [activeTabId, activeTab]);

  const handleUpdateStatus = useCallback(async (articleId: string, isCompliant: boolean | null | 'not_applicable') => {
    if (isCompliant === false) {
      setSelectedArticleId(articleId);
      setShowNonComplianceModal(true);
    }

    await updateArticleStatus(articleId, isCompliant);

    const status = isCompliant === true ? 'compliant'
      : isCompliant === false ? 'non_compliant'
      : isCompliant === 'not_applicable' ? 'pending'
      : 'pending';
    updateNodeStatus(articleId, status as any);
  }, [updateArticleStatus, updateNodeStatus]);

  const handleUpdateNote = useCallback(async (articleId: string, notes: string) => {
    await updateArticleNote(articleId, notes);
  }, [updateArticleNote]);

  const handleNonComplianceSubmit = useCallback(async (detail: { description: string; remediationPlan: string; responsiblePerson: string; deadline: string }) => {
    if (selectedArticleId) {
      await window.electronAPI.updateArticleNonCompliance(selectedArticleId, detail);
    }
    setShowNonComplianceModal(false);
    setSelectedArticleId(null);
  }, [selectedArticleId]);

  if (!activeTab) {
    return (
      <div className="h-full bg-bg-dark flex flex-col">
        <EmptyState />
      </div>
    );
  }

  return (
    <div className="h-full bg-bg-dark flex flex-col">
      {/* 标签页栏 */}
      <div className="flex items-center border-b border-border bg-bg-darkest h-9 flex-shrink-0">
        <div className="flex-1 flex items-center overflow-x-auto">
          {openTabs.map(tab => (
            <div
              key={tab.id}
              onClick={() => setActiveTab(tab.id)}
              className={`flex items-center px-3 h-full cursor-pointer border-r border-border transition-colors group ${
                tab.id === activeTabId
                  ? 'bg-bg-dark text-text-primary'
                  : 'text-text-muted hover:text-text-secondary hover:bg-bg-hover'
              }`}
            >
              <span className="text-xs truncate max-w-[120px]">{tab.title}</span>
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  closeTab(tab.id);
                }}
                className="ml-2 w-4 h-4 flex items-center justify-center rounded text-text-muted hover:text-danger hover:bg-danger/10 opacity-0 group-hover:opacity-100 transition-opacity"
              >
                <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
              </button>
              {tab.id === activeTabId && (
                <div className="absolute bottom-0 left-0 right-0 h-0.5 bg-accent-primary" />
              )}
            </div>
          ))}
        </div>
      </div>

      {/* 法规信息头部 */}
      {currentFile && (
        <div className="border-b border-border bg-bg-card p-4 flex-shrink-0">
          <h2 className="text-lg font-bold text-text-heading">{currentFile.regulationName}</h2>
          <div className="mt-2 flex flex-wrap items-center gap-3 text-xs text-text-secondary">
            <span>发布机构: {currentFile.publishOrg || '未知'}</span>
            <span>发布日期: {currentFile.publishDate || '未知'}</span>
            <span>生效日期: {currentFile.effectiveDate || '未知'}</span>
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            <StatusBadge label="合规" count={currentFile.compliantCount} color="success" />
            <StatusBadge label="不合规" count={currentFile.nonCompliantCount} color="danger" />
            <StatusBadge label="不涉及" count={currentFile.notApplicableCount || 0} color="info" />
            <StatusBadge label="待确认" count={currentFile.unjudgedCount} color="warning" />
            <div className="ml-auto flex items-center space-x-2">
              <span className="text-xs text-text-muted">合规率</span>
              <span className="text-sm font-medium text-text-primary">{currentFile.complianceRate.toFixed(1)}%</span>
            </div>
          </div>
          <div className="mt-2 h-1.5 bg-border rounded-full overflow-hidden">
            <div
              className="h-full bg-success rounded-full transition-all"
              style={{ width: `${currentFile.complianceRate}%` }}
            />
          </div>
        </div>
      )}

      {/* 条款表格 */}
      <div className="flex-1 overflow-hidden">
        {currentFile && (
          <ArticleTable
            articles={articles}
            onUpdateStatus={handleUpdateStatus}
            onUpdateNote={handleUpdateNote}
          />
        )}
      </div>

      {/* 不合规详情弹窗 */}
      {showNonComplianceModal && selectedArticleId && (
        <NonComplianceModal
          articleId={selectedArticleId}
          onSubmit={handleNonComplianceSubmit}
          onClose={() => { setShowNonComplianceModal(false); setSelectedArticleId(null); }}
        />
      )}
    </div>
  );
};

const StatusBadge: React.FC<{ label: string; count: number; color: string }> = ({ label, count, color }) => {
  const colorClasses: Record<string, string> = {
    success: 'bg-success/20 text-success border-success/30',
    danger: 'bg-danger/20 text-danger border-danger/30',
    warning: 'bg-warning/20 text-warning border-warning/30',
    info: 'bg-info/20 text-info border-info/30',
  };
  return (
    <span className={`px-2 py-0.5 rounded text-xs font-medium border ${colorClasses[color]}`}>
      {count} {label}
    </span>
  );
};

export default CenterPanel;
