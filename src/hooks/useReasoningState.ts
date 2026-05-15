import { useState, useEffect } from 'react';
import { RegulationArticle, ReasoningResult } from '../types';

export function useReasoningState(article: RegulationArticle) {
  const [reasoningResult, setReasoningResult] = useState<ReasoningResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [adopted, setAdopted] = useState(false);
  const [showDetails, setShowDetails] = useState(false);

  useEffect(() => {
    if (article.reasoningResult) {
      setReasoningResult(transformToReasoningResult(article));
      setAdopted(true);
      setShowDetails(false);
    } else {
      setReasoningResult(null);
      setAdopted(false);
      setShowDetails(false);
    }
  }, [article.id, article.reasoningResult, article.isCompliant, article.judgmentMethod]);

  const startReasoning = () => {
    setLoading(true);
    setError(null);
    setReasoningResult(null);
    setAdopted(false);
    setShowDetails(true);
  };

  const completeReasoning = (result: ReasoningResult) => {
    setReasoningResult(result);
    setLoading(false);
  };

  const failReasoning = (errorMessage: string) => {
    setError(errorMessage);
    setLoading(false);
  };

  const adoptResult = () => {
    setAdopted(true);
    setShowDetails(false);
  };

  const skipResult = () => {
    setReasoningResult(null);
    setAdopted(false);
    setShowDetails(false);
  };

  const toggleDetails = () => {
    setShowDetails(prev => !prev);
  };

  return {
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
  };
}

function transformToReasoningResult(article: RegulationArticle): ReasoningResult {
  if (!article.reasoningResult) {
    throw new Error('Article has no reasoning result');
  }

  return {
    conclusion: article.isCompliant === true ? true : article.isCompliant === false ? false : null,
    confidence: article.reasoningResult.confidence || 0,
    logicChain: normalizeLogicChain(article.reasoningResult.logicChain),
    requiresManualReview: article.judgmentMethod === 'pending_review',
    sourceReference: article.reasoningResult.sourceRegulationName ? {
      regulationName: article.reasoningResult.sourceRegulationName,
      articleNumber: article.reasoningResult.sourceArticleNumber || '',
      similarity: article.reasoningResult.similarity || 0,
    } : undefined,
  };
}

function normalizeLogicChain(logicChain: string | string[] | undefined): string[] {
  if (!logicChain) return [];
  if (Array.isArray(logicChain)) return logicChain;
  return logicChain.split('\n').filter(Boolean);
}