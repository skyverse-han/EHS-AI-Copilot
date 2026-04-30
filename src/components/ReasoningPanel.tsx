import React, { useState, useCallback } from 'react';
import { RegulationArticle } from '../types';
import { useRegulationStore } from '../store/regulationStore';

interface ReasoningPanelProps {
  article: RegulationArticle;
}

const ReasoningPanel: React.FC<ReasoningPanelProps> = ({ article }) => {
  const [reasoningResult, setReasoningResult] = useState<any>(null);
  const [loading, setLoading] = useState(false);
  const { articles: allArticles } = useRegulationStore();

  const handleReasoning = useCallback(async () => {
    setLoading(true);
    try {
      const { default: ReasoningEngine } = await import('../reasoning/ReasoningEngine');
      const engine = new ReasoningEngine();

      const historicalArticles = allArticles.filter(
        a => a.id !== article.id && a.isCompliant !== null
      );

      const result = await engine.performReasoning(article, historicalArticles);
      setReasoningResult(result);

      if (result.conclusion !== null) {
        await window.electronAPI.saveReasoningLog({
          id: `log-${Date.now()}`,
          timestamp: Date.now(),
          targetArticleId: article.id,
          targetArticleContent: article.content.substring(0, 200),
          modelUsed: 'local',
          matchedArticles: result.sourceReference ? [{
            articleId: '',
            regulationName: result.sourceReference.regulationName,
            articleNumber: result.sourceReference.articleNumber,
            content: '',
            similarity: result.sourceReference.similarity,
            isCompliant: result.conclusion,
          }] : [],
          conclusion: result.conclusion ? '合规' : '不合规',
          confidence: result.confidence,
          logicChain: result.logicChain,
          requiresManualReview: result.requiresManualReview,
          userAction: null,
        });
      }
    } catch (error) {
      console.error('推理失败:', error);
    } finally {
      setLoading(false);
    }
  }, [article, allArticles]);

  const existingResult = article.reasoningResult;

  return (
    <div className="p-4">
      <div className="bg-info/8 border-l-3 border-info rounded-r-md p-4" style={{ borderLeftWidth: 3 }}>
        <div className="flex items-center justify-between mb-3">
          <h4 className="text-sm font-medium text-text-primary flex items-center space-x-2">
            <span>智能推理</span>
            <span className="px-1.5 py-0.5 bg-accent-purple/20 text-accent-purple text-xs rounded">本地模型</span>
          </h4>
          <button
            onClick={handleReasoning}
            disabled={loading}
            className={`px-3 py-1 rounded text-xs font-medium transition-colors ${
              loading
                ? 'bg-border text-text-muted cursor-not-allowed'
                : 'bg-accent-primary text-white hover:bg-accent-primary/80'
            }`}
          >
            {loading ? '推理中...' : '执行推理'}
          </button>
        </div>

        {/* 已有的推理结果 */}
        {existingResult && !reasoningResult && (
          <div className="space-y-2 text-sm">
            <div className="flex items-center space-x-2">
              <span className="text-text-secondary">来源：</span>
              <span className="text-accent-primary cursor-pointer hover:underline">
                《{existingResult.sourceRegulationName}》{existingResult.sourceArticleNumber}
              </span>
              <span className="text-text-muted">（相似度 {existingResult.similarity}%）</span>
            </div>
            <div className="flex items-center space-x-2">
              <span className="text-text-secondary">置信度：</span>
              <ConfidenceBar value={existingResult.confidence} />
            </div>
          </div>
        )}

        {/* 新推理结果 */}
        {reasoningResult && (
          <div className="space-y-3">
            <div className="flex items-center space-x-2 text-sm">
              <span className="text-text-secondary">结论：</span>
              <span className={`font-medium ${
                reasoningResult.conclusion === true ? 'text-success' :
                reasoningResult.conclusion === false ? 'text-danger' : 'text-warning'
              }`}>
                {reasoningResult.conclusion === true ? '✅ 合规' :
                 reasoningResult.conclusion === false ? '❌ 不合规' : '⚠️ 需人工复核'}
              </span>
            </div>

            <div className="flex items-center space-x-2 text-sm">
              <span className="text-text-secondary">置信度：</span>
              <ConfidenceBar value={reasoningResult.confidence} />
            </div>

            {reasoningResult.requiresManualReview && (
              <div className="bg-warning/10 border border-warning/30 rounded p-2 text-xs text-warning">
                建议人工复核此条款
              </div>
            )}

            <div className="text-sm">
              <span className="text-text-secondary">推理链路：</span>
              <ol className="mt-1 space-y-1 list-decimal list-inside text-xs text-text-secondary font-mono">
                {reasoningResult.logicChain.map((step: string, i: number) => (
                  <li key={i}>{step}</li>
                ))}
              </ol>
            </div>

            {reasoningResult.sourceReference && (
              <div className="text-sm">
                <span className="text-text-secondary">来源条款：</span>
                <span className="text-accent-primary ml-1 cursor-pointer hover:underline">
                  《{reasoningResult.sourceReference.regulationName}》{reasoningResult.sourceReference.articleNumber}
                </span>
                <span className="text-text-muted ml-1">（相似度 {reasoningResult.sourceReference.similarity}%）</span>
              </div>
            )}

            <div className="flex space-x-2 pt-2">
              <button className="px-3 py-1.5 bg-success text-white rounded text-xs font-medium hover:bg-success/80 transition-colors">
                ✅ 采纳此判定
              </button>
              <button className="px-3 py-1.5 bg-border text-text-secondary rounded text-xs font-medium hover:bg-bg-hover transition-colors">
                ✏️ 修改判定
              </button>
              <button className="px-3 py-1.5 bg-border text-text-secondary rounded text-xs font-medium hover:bg-bg-hover transition-colors">
                ⏭️ 跳过
              </button>
            </div>
          </div>
        )}

        {/* 无推理结果 */}
        {!existingResult && !reasoningResult && (
          <p className="text-xs text-text-muted">点击"执行推理"分析此条款的合规性</p>
        )}
      </div>
    </div>
  );
};

const ConfidenceBar: React.FC<{ value: number }> = ({ value }) => {
  const color = value >= 80 ? 'bg-success' : value >= 50 ? 'bg-info' : 'bg-warning';
  return (
    <div className="flex items-center space-x-2 flex-1">
      <div className="flex-1 h-1.5 bg-border rounded-full overflow-hidden max-w-[120px]">
        <div className={`h-full rounded-full ${color}`} style={{ width: `${value}%` }} />
      </div>
      <span className="text-xs font-medium text-text-primary">{value}%</span>
    </div>
  );
};

export default ReasoningPanel;
