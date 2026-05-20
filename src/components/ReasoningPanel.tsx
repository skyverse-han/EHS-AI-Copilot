import React, { useMemo, useCallback } from 'react';
import { RegulationArticle } from '../types';
import { useRegulationStore } from '../store/regulationStore';
import { useReasoningState } from '../hooks/useReasoningState';
import { ReasoningService } from '../services/ReasoningService';
import { AdoptedResultView } from './reasoning/AdoptedResultView';
import { ReasoningResultView } from './reasoning/ReasoningResultView';
import { ReasoningHeader } from './reasoning/ReasoningHeader';
import { ErrorView } from './reasoning/ErrorView';
import { EmptyState } from './reasoning/EmptyState';

interface ReasoningPanelProps {
  article: RegulationArticle;
}

const ReasoningPanel: React.FC<ReasoningPanelProps> = ({ article }) => {
  const allArticles = useRegulationStore(s => s.articles);
  const updateArticleStatus = useRegulationStore(s => s.updateArticleStatus);
  const updateArticleReasoning = useRegulationStore(s => s.updateArticleReasoning);

  const {
    reasoningResult,
    loading,
    error,
    adopted,
    showDetails,
    startReasoning,
    completeReasoning,
    failReasoning,
    adoptResult,
    skipResult,
    toggleDetails,
  } = useReasoningState(article);

  // 推理服务实例，依赖 store 数据时自动重建
  const reasoningService = useMemo(() => new ReasoningService({
    getHistoricalArticles: () => allArticles,
    updateArticleStatus,
    updateArticleReasoning,
    saveReasoningLog: window.electronAPI?.saveReasoningLog,
  }), [allArticles, updateArticleStatus, updateArticleReasoning]);

  // 执行推理流程
  const handleReasoning = useCallback(async () => {
    if (loading) return;

    startReasoning();

    try {
      const result = await reasoningService.performReasoning(article);
      completeReasoning(result);
      reasoningService.saveReasoningLog(article, result);
    } catch (err: any) {
      failReasoning(err?.message || '推理过程发生未知错误');
    }
  }, [article, loading, reasoningService, startReasoning, completeReasoning, failReasoning]);

  // 采纳推理结果
  const handleAdopt = useCallback(async () => {
    if (!reasoningResult) return;

    await reasoningService.adoptReasoning(article.id, reasoningResult);
    adoptResult();
  }, [article.id, reasoningResult, reasoningService, adoptResult]);

  // 已采纳状态：仅显示摘要卡片
  if (adopted && reasoningResult && !showDetails) {
    return (
      <AdoptedResultView
        result={reasoningResult}
        onViewDetails={toggleDetails}
        onReReason={handleReasoning}
      />
    );
  }

  // 默认视图：组装各子组件
  return (
    <div className="p-5">
      <div className="bg-bg-dark rounded-xl border border-border p-4">
        <ReasoningHeader
          loading={loading}
          onReasoning={handleReasoning}
        />

        {error && <ErrorView error={error} />}

        {reasoningResult && (
          <ReasoningResultView
            result={reasoningResult}
            onAdopt={handleAdopt}
            onReReason={handleReasoning}
            onSkip={skipResult}
          />
        )}

        {!reasoningResult && !error && !loading && <EmptyState />}
      </div>
    </div>
  );
};

export default ReasoningPanel;
