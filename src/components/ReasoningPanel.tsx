import { translate } from '@/i18n/translate';
import React, { useCallback, useMemo } from 'react';
import type { RegulationArticle } from '../types';
import { useRegulationStore } from '../store/regulationStore';
import { useReasoningState } from '../hooks/useReasoningState';
import { GroundedReasoningService } from '../services/ReasoningService';
import { AdoptedResultView } from './reasoning/AdoptedResultView';
import { ReasoningResultView } from './reasoning/ReasoningResultView';
import { ReasoningHeader } from './reasoning/ReasoningHeader';
import { ErrorView } from './reasoning/ErrorView';
import { EmptyState } from './reasoning/EmptyState';
import { captureCompanySession, isCompanySessionCurrent, StaleCompanySessionError } from '../renderer/api/companySession';

interface ReasoningPanelProps { article: RegulationArticle }

const ReasoningPanel: React.FC<ReasoningPanelProps> = ({ article }) => {
  const loadArticles = useRegulationStore(state => state.loadArticles);
  const loadRegulationFiles = useRegulationStore(state => state.loadRegulationFiles);
  const refreshCurrentFile = useRegulationStore(state => state.refreshCurrentFile);
  const service = useMemo(() => new GroundedReasoningService(), []);
  const {
    reasoningResult, loading, actionBusy, error, adopted, showDetails,
    startReasoning, completeReasoning, failReasoning, beginResultAction, adoptResult, skipResult, finishResultAction, toggleDetails,
  } = useReasoningState(article, service);

  const handleReasoning = useCallback(async () => {
    if (loading || actionBusy) return;
    const token = captureCompanySession();
    if (!token.companyId) { failReasoning(translate('当前没有活动企业，无法读取该企业的法规和证据。')); return; }
    const requestGeneration = startReasoning();
    if (requestGeneration === null) return;
    try {
      const result = await service.performReasoning(article, token);
      if (!isCompanySessionCurrent(token)) return;
      completeReasoning(result, requestGeneration);
    } catch (reason) {
      if (reason instanceof StaleCompanySessionError || !isCompanySessionCurrent(token)) return;
      failReasoning(reason instanceof Error ? reason.message : translate('推理过程发生未知错误'), requestGeneration);
    }
  }, [article, loading, actionBusy, service, startReasoning, completeReasoning, failReasoning]);

  const handleAdopt = useCallback(async () => {
    const logId = reasoningResult?.logId;
    if (!reasoningResult || !logId || reasoningResult.conclusion === null || reasoningResult.userAction !== null || actionBusy) return;
    const token = captureCompanySession();
    if (!token.companyId) return;
    const actionGeneration = beginResultAction(logId);
    if (actionGeneration === null) return;
    let adoptedLocally = false;
    try {
      await service.adoptSuggestion(logId, token);
      if (!isCompanySessionCurrent(token)) return;
      if (!adoptResult(logId, actionGeneration)) return;
      adoptedLocally = true;
      useRegulationStore.setState(state => {
        const articlesMap = { ...state.articlesMap };
        delete articlesMap[article.regulationFileId];
        return { articlesMap };
      });
      if (!isCompanySessionCurrent(token)) return;
      await loadArticles(article.regulationFileId);
      if (!isCompanySessionCurrent(token)) return;
      await loadRegulationFiles();
      if (!isCompanySessionCurrent(token)) return;
      await refreshCurrentFile();
      if (!isCompanySessionCurrent(token)) return;
    } catch (reason) {
      if (reason instanceof StaleCompanySessionError || !isCompanySessionCurrent(token)) return;
      const message = reason instanceof Error ? reason.message : String(reason);
      failReasoning(adoptedLocally
        ? translate(`建议已原子采纳，但刷新当前法规数据失败：${message}`)
        : translate(`采纳建议失败；当前评价未更新：${message}`), actionGeneration);
    } finally {
      finishResultAction(logId, actionGeneration);
    }
  }, [reasoningResult, actionBusy, article.regulationFileId, service, beginResultAction, adoptResult, finishResultAction, loadArticles, loadRegulationFiles, refreshCurrentFile, failReasoning]);

  const handleSkip = useCallback(async () => {
    const logId = reasoningResult?.logId;
    if (!reasoningResult || !logId || reasoningResult.userAction !== null || actionBusy) return;
    const token = captureCompanySession();
    const actionGeneration = beginResultAction(logId);
    if (actionGeneration === null) return;
    try {
      await service.skipSuggestion(logId, token);
      if (!isCompanySessionCurrent(token)) return;
      skipResult(logId, actionGeneration);
    } catch (reason) {
      if (reason instanceof StaleCompanySessionError || !isCompanySessionCurrent(token)) return;
      failReasoning(reason instanceof Error ? reason.message : translate('保存跳过操作失败'), actionGeneration);
    } finally {
      finishResultAction(logId, actionGeneration);
    }
  }, [reasoningResult, actionBusy, service, beginResultAction, skipResult, finishResultAction, failReasoning]);

  if (adopted && reasoningResult && !showDetails) {
    return <div className="motion-content"><AdoptedResultView result={reasoningResult} onViewDetails={toggleDetails} onReReason={handleReasoning} disabled={actionBusy} error={error} /></div>;
  }
  return <div className="p-3 sm:p-5"><div aria-busy={loading || actionBusy} className="rounded-xl border border-border bg-bg-dark p-3 sm:p-4">
    <ReasoningHeader loading={loading} disabled={actionBusy} onReasoning={handleReasoning} />
    {error && <div className="motion-feedback" role="alert"><ErrorView error={error} /></div>}
    {reasoningResult && <div className="motion-content" key={reasoningResult.logId}><ReasoningResultView result={reasoningResult} onAdopt={handleAdopt} onReReason={handleReasoning} onSkip={handleSkip} actionBusy={actionBusy} /></div>}
    {!reasoningResult && !error && !loading && <div className="motion-feedback"><EmptyState /></div>}
  </div></div>;
};

export default ReasoningPanel;
