import { useEffect, useRef, useState } from 'react';
import type { RegulationArticle } from '../types';
import type { GroundedReasoningResult } from '../contracts/grounding';
import { captureCompanySession, isCompanySessionCurrent, StaleCompanySessionError, subscribeCompanySession } from '../renderer/api/companySession';
import type { GroundedReasoningService } from '../services/ReasoningService';

export function useReasoningState(article: RegulationArticle, service: GroundedReasoningService) {
  const [loading, setLoading] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [adopted, setAdopted] = useState(false);
  const [showDetails, setShowDetails] = useState(true);
  const [result, setResult] = useState<GroundedReasoningResult | null>(null);
  const generation = useRef(0);
  const currentResult = useRef<GroundedReasoningResult | null>(null);
  const activeAction = useRef<{ generation: number; logId: string } | null>(null);

  const setCurrentResult = (next: GroundedReasoningResult | null) => {
    currentResult.current = next;
    setResult(next);
  };

  const resetForNewScope = () => {
    generation.current += 1;
    activeAction.current = null;
    currentResult.current = null;
    setResult(null);
    setLoading(false);
    setActionBusy(false);
    setAdopted(false);
    setError(null);
    setShowDetails(true);
  };

  useEffect(() => {
    const requestGeneration = ++generation.current;
    let active = true;
    const token = captureCompanySession();
    activeAction.current = null;
    currentResult.current = null;
    setResult(null);
    setLoading(false);
    setActionBusy(false);
    setAdopted(false);
    setError(null);
    setShowDetails(true);

    void service.getLatestResult(article.id, token).then(value => {
      if (!active || requestGeneration !== generation.current || !isCompanySessionCurrent(token)) return;
      setCurrentResult(value);
      setAdopted(value?.userAction === 'accepted');
      setShowDetails(value?.userAction !== 'accepted');
    }).catch(reason => {
      if (!active || requestGeneration !== generation.current || reason instanceof StaleCompanySessionError || !isCompanySessionCurrent(token)) return;
      setError(reason instanceof Error ? reason.message : '读取已保存建议失败');
    });
    const unsubscribe = subscribeCompanySession(() => {
      if (!active) return;
      resetForNewScope();
    });
    return () => { active = false; unsubscribe(); };
  }, [article.id, service]);

  const startReasoning = (): number | null => {
    if (activeAction.current) return null;
    const requestGeneration = ++generation.current;
    currentResult.current = null;
    setLoading(true);
    setError(null);
    setCurrentResult(null);
    setAdopted(false);
    setShowDetails(true);
    return requestGeneration;
  };

  const completeReasoning = (next: GroundedReasoningResult, requestGeneration: number): boolean => {
    if (generation.current !== requestGeneration) return false;
    setCurrentResult(next);
    setLoading(false);
    setAdopted(false);
    return true;
  };

  const failReasoning = (message: string, requestGeneration?: number) => {
    if (requestGeneration !== undefined && generation.current !== requestGeneration) return;
    setError(message);
    setLoading(false);
    if (activeAction.current && (requestGeneration === undefined || activeAction.current.generation === requestGeneration)) {
      activeAction.current = null;
      setActionBusy(false);
    }
  };

  const beginResultAction = (logId: string): number | null => {
    if (activeAction.current || currentResult.current?.logId !== logId) return null;
    const actionGeneration = ++generation.current;
    activeAction.current = { generation: actionGeneration, logId };
    setActionBusy(true);
    setError(null);
    return actionGeneration;
  };

  const isActiveAction = (logId: string, actionGeneration: number): boolean =>
    generation.current === actionGeneration
      && activeAction.current?.generation === actionGeneration
      && activeAction.current.logId === logId;

  const isCurrentAction = (logId: string, actionGeneration: number): boolean =>
    isActiveAction(logId, actionGeneration) && currentResult.current?.logId === logId;

  const adoptResult = (logId: string, actionGeneration: number): boolean => {
    if (!isCurrentAction(logId, actionGeneration) || !currentResult.current) return false;
    const next = { ...currentResult.current, userAction: 'accepted' as const };
    setCurrentResult(next);
    setAdopted(true);
    setShowDetails(false);
    setError(null);
    return true;
  };

  const skipResult = (logId: string, actionGeneration: number): boolean => {
    if (!isCurrentAction(logId, actionGeneration)) return false;
    setCurrentResult(null);
    setAdopted(false);
    setShowDetails(false);
    setError(null);
    return true;
  };

  const finishResultAction = (logId: string, actionGeneration: number) => {
    if (!isActiveAction(logId, actionGeneration)) return;
    activeAction.current = null;
    setActionBusy(false);
  };

  return {
    reasoningResult: result,
    loading,
    actionBusy,
    error,
    adopted,
    showDetails,
    startReasoning,
    completeReasoning,
    failReasoning,
    beginResultAction,
    adoptResult,
    skipResult,
    finishResultAction,
    toggleDetails: () => setShowDetails(previous => !previous),
  };
}
