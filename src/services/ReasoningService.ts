import { RegulationArticle, ReasoningResult, ReasoningServiceDependencies } from '../types';

export class ReasoningService {
  constructor(private dependencies: ReasoningServiceDependencies) {}

  async performReasoning(article: RegulationArticle): Promise<ReasoningResult> {
    const { default: ReasoningEngine } = await import('../reasoning/ReasoningEngine');
    const engine = new ReasoningEngine();

    const historicalArticles = this.dependencies.getHistoricalArticles().filter(
      a => a.id !== article.id && a.isCompliant !== null && a.isCompliant !== 'not_applicable'
    );

    return await engine.performReasoning(article, historicalArticles);
  }

  async saveReasoningLog(article: RegulationArticle, result: ReasoningResult): Promise<void> {
    if (!this.dependencies.saveReasoningLog || result.conclusion === null) {
      return;
    }

    await this.dependencies.saveReasoningLog({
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
      conclusion: this.formatConclusion(result.conclusion),
      confidence: result.confidence,
      logicChain: result.logicChain,
      requiresManualReview: result.requiresManualReview,
      userAction: null,
    }).catch(() => {});
  }

  async adoptReasoning(articleId: string, result: ReasoningResult): Promise<void> {
    const newStatus = this.conclusionToStatus(result.conclusion);
    await this.dependencies.updateArticleStatus(articleId, newStatus);

    const reasoningData = {
      sourceArticleId: result.sourceReference ? '' : '',
      sourceRegulationName: result.sourceReference?.regulationName || '',
      sourceArticleNumber: result.sourceReference?.articleNumber || '',
      similarity: result.sourceReference?.similarity || 0,
      logicChain: Array.isArray(result.logicChain)
        ? result.logicChain.join('\n')
        : result.logicChain || '',
      confidence: result.confidence || 0,
      modelUsed: 'local' as const,
    };
    await this.dependencies.updateArticleReasoning(articleId, reasoningData);
  }

  private formatConclusion(conclusion: boolean | null): string {
    if (conclusion === true) return '合规';
    if (conclusion === false) return '不合规';
    return '待确认';
  }

  private conclusionToStatus(conclusion: boolean | null): boolean | null {
    if (conclusion === true) return true;
    if (conclusion === false) return false;
    return null;
  }
}