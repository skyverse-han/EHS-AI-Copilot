import React, { useState } from 'react';
import ReasoningEngine, { ReasoningResult } from '../reasoning/ReasoningEngine';
import { RegulationArticle } from '../types';

const ReasoningTest: React.FC = () => {
  const [targetArticle, setTargetArticle] = useState<RegulationArticle>({
    id: '1',
    regulationFileId: '1',
    articleNumber: '第一条',
    title: '网络安全法第一条',
    content: '为了保障网络安全，维护网络空间主权和国家安全、社会公共利益，保护公民、法人和其他组织的合法权益，促进经济社会信息化健康发展，制定本法。',
    contentHash: '',
    isCompliant: null,
    judgmentMethod: 'pending_review',
    judgmentTime: null,
    judgmentConfidence: null,
  });

  const [historicalArticles, setHistoricalArticles] = useState<RegulationArticle[]>([
    {
      id: '2',
      regulationFileId: '2',
      articleNumber: '第一条',
      title: '数据安全法第一条',
      content: '为了规范数据处理活动，保障数据安全，促进数据开发利用，保护个人、组织的合法权益，维护国家主权、安全和发展利益，制定本法。',
      contentHash: '',
      isCompliant: true,
      judgmentMethod: 'manual',
      judgmentTime: Date.now(),
      judgmentConfidence: 100,
    },
  ]);

  const [reasoningResult, setReasoningResult] = useState<ReasoningResult | null>(null);
  const [loading, setLoading] = useState(false);

  const engine = new ReasoningEngine();

  const handleReasoning = async () => {
    setLoading(true);
    try {
      const result = await engine.performReasoning(targetArticle, historicalArticles);
      setReasoningResult(result);
    } catch (error) {
      console.error('推理失败:', error);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="p-4">
      <h3 className="text-lg font-medium text-text-primary mb-4">推理引擎测试</h3>
      
      <div className="mb-4">
        <h4 className="text-text-secondary mb-2">目标条款</h4>
        <textarea
          value={targetArticle.content}
          onChange={(e) => setTargetArticle({ ...targetArticle, content: e.target.value })}
          className="w-full bg-bg-darkest border border-border rounded-md p-3 text-text-primary"
          rows={4}
        />
      </div>

      <div className="mb-4">
        <h4 className="text-text-secondary mb-2">历史条款</h4>
        <textarea
          value={historicalArticles[0].content}
          onChange={(e) => setHistoricalArticles([{ ...historicalArticles[0], content: e.target.value }])}
          className="w-full bg-bg-darkest border border-border rounded-md p-3 text-text-primary"
          rows={4}
        />
      </div>

      <button
        onClick={handleReasoning}
        disabled={loading}
        className={`px-4 py-2 rounded-md transition-colors ${loading ? 'bg-border text-text-muted' : 'bg-accent-primary text-white hover:bg-accent-primary/80'}`}
      >
        {loading ? '推理中...' : '执行推理'}
      </button>

      {reasoningResult && (
        <div className="mt-4 bg-bg-card p-4 rounded-md">
          <h4 className="font-medium text-text-primary mb-2">推理结果</h4>
          <div className="space-y-2">
            <div>
              <span className="text-text-secondary">结论：</span>
              <span className={`font-medium ${reasoningResult.conclusion === true ? 'text-success' : reasoningResult.conclusion === false ? 'text-danger' : 'text-warning'}`}>
                {reasoningResult.conclusion === true ? '合规' : reasoningResult.conclusion === false ? '不合规' : '需人工复核'}
              </span>
            </div>
            <div>
              <span className="text-text-secondary">置信度：</span>
              <span className="font-medium">{reasoningResult.confidence}%</span>
            </div>
            <div>
              <span className="text-text-secondary">是否需要人工复核：</span>
              <span className={reasoningResult.requiresManualReview ? 'text-warning' : 'text-success'}>
                {reasoningResult.requiresManualReview ? '是' : '否'}
              </span>
            </div>
            {reasoningResult.sourceReference && (
              <div>
                <span className="text-text-secondary">来源条款：</span>
                <span>{reasoningResult.sourceReference.regulationName} {reasoningResult.sourceReference.articleNumber}（相似度 {reasoningResult.sourceReference.similarity}%）</span>
              </div>
            )}
            <div className="mt-2">
              <span className="text-text-secondary">推理逻辑：</span>
              <ul className="mt-1 list-disc list-inside text-text-secondary space-y-1">
                {reasoningResult.logicChain.map((step, index) => (
                  <li key={index}>{step}</li>
                ))}
              </ul>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default ReasoningTest;
