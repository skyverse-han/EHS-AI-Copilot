import type { RegulationArticle, ReasoningResult } from '../types';
export type { ReasoningResult } from '../types';

import { rankByKeyword } from './keywordRanking';
export { rankByKeyword, extractTerms } from './keywordRanking';
export type { KeywordRankedArticle } from './keywordRanking';

/**
 * Compatibility surface for the old demo. The local engine only retrieves
 * comparable historical text and never claims that the target is compliant.
 */
export default class ReasoningEngine {
  async performReasoning(
    target: RegulationArticle,
    historicalArticles: RegulationArticle[],
  ): Promise<ReasoningResult> {
    const match = rankByKeyword(target, historicalArticles)[0];
    const sourceArticle = match?.article as (RegulationArticle & { regulationName?: string }) | undefined;
    return {
      conclusion: null,
      confidence: 0,
      logicChain: match
        ? [
            `关键词检索找到候选条款 ${match.article.articleNumber}，文本相关度为 ${match.score}%。`,
            '该相关度只表示文本重合，不是合规概率；候选条款不能证明本企业已落实要求。',
          ]
        : ['当前企业数据库中没有可用的已判定相似条款。', '离线关键词检索不能单独形成合规结论。'],
      requiresManualReview: true,
      sourceReference: match
        ? {
            regulationName: sourceArticle?.regulationName || '当前企业法规库',
            articleNumber: sourceArticle!.articleNumber,
            similarity: match.score,
          }
        : null,
    };
  }
}
