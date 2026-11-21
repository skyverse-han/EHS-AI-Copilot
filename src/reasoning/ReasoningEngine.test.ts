import { describe, expect, it } from 'vitest';
import ReasoningEngine, { rankByKeyword } from './ReasoningEngine';
import type { RegulationArticle } from '../types';

function article(overrides: Partial<RegulationArticle> = {}): RegulationArticle {
  return {
    id: 'article-1', regulationFileId: 'file-1', articleNumber: '第一条', title: '消防设施',
    content: '企业应当定期检查消防设施并保存记录。', contentHash: '', isCompliant: true,
    judgmentMethod: 'manual', judgmentTime: Date.now(), judgmentConfidence: null,
    ...overrides,
  };
}

describe('offline keyword retrieval', () => {
  it('orders lexical matches deterministically and treats score as retrieval only', async () => {
    const target = article({ id: 'target', content: '企业应当定期检查消防设施并保存记录。' });
    const partial = article({ id: 'partial', articleNumber: '第二条', content: '应当检查消防设施。' });
    const exact = article({ id: 'exact', articleNumber: '第三条', content: '企业应当定期检查消防设施并保存记录。' });

    expect(rankByKeyword(target, [partial, exact]).map(item => item.article.id)).toEqual(['exact', 'partial']);
    const result = await new ReasoningEngine().performReasoning(target, [exact]);
    expect(result).toMatchObject({ conclusion: null, confidence: 0, requiresManualReview: true });
    expect(result.logicChain.join(' ')).toContain('不是合规概率');
  });
});
