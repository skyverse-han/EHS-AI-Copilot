import { RegulationArticle } from '../types';

// 严格度评分接口
interface StrictnessScorer {
  /**
   * 计算目标条款相对于历史条款的严格度得分
   * @returns 0-100 分，>50 表示目标条款比历史条款更宽松（历史合规→目标也应合规）
   *          <50 表示目标条款比历史条款更严格（需独立判定）
   *          ≈50 表示严格度相当（可直接沿用历史判定）
   */
  score(target: RegulationArticle, source: RegulationArticle): number;
}

// 规则引擎实现：基于情态动词强度 + 量化阈值 + 适用范围
class RuleBasedStrictnessScorer implements StrictnessScorer {
  score(target: RegulationArticle, source: RegulationArticle): number {
    let score = 50; // 基线分：严格度相当

    // ---- 维度 1：情态动词强度 ----
    // 强制性：必须/应当/应 > 可以/可/建议/鼓励
    const targetModal = this.extractModalStrength(target.content);
    const sourceModal = this.extractModalStrength(source.content);
    score += (sourceModal - targetModal) * 20;
    // 如果历史条款用"必须"（强度3），目标用"可以"（强度1）→ +40分（目标更宽松）

    // ---- 维度 2：量化阈值 ----
    // 提取数值型要求（如"保留6个月""至少2次"）
    const targetQuant = this.extractQuantitativeThreshold(target.content);
    const sourceQuant = this.extractQuantitativeThreshold(source.content);
    if (targetQuant !== null && sourceQuant !== null) {
      // 阈值越低 = 要求越严格
      if (targetQuant > sourceQuant) score += 15; // 目标阈值更高 = 更宽松
      if (targetQuant < sourceQuant) score -= 15; // 目标阈值更低 = 更严格
    }

    // ---- 维度 3：适用范围 ----
    // "所有"/"全部"/"任何" > "部分"/"特定"/"相关"
    const targetScope = this.extractScopeBreadth(target.content);
    const sourceScope = this.extractScopeBreadth(source.content);
    score += (sourceScope - targetScope) * 10;

    return Math.max(0, Math.min(100, score));
  }

  /** 情态动词强度：必须=3, 应当/应=2, 可以/可=1, 建议/鼓励=0 */
  private extractModalStrength(text: string): number {
    if (/必须/.test(text)) return 3;
    if (/应当|应[^当]/.test(text)) return 2;
    if (/可以|可[^以]/.test(text)) return 1;
    if (/建议|鼓励/.test(text)) return 0;
    return 2; // 默认视为"应当"级别
  }

  /** 提取量化阈值（如"保留6个月"→6, "至少2次"→2），无则返回 null */
  private extractQuantitativeThreshold(text: string): number | null {
    const patterns = [
      /(?:至少|不少于|不低于|保留|不少于)\s*(\d+)/,
      /(\d+)\s*(?:个月|天|次|年|项|条)/,
    ];
    for (const p of patterns) {
      const m = text.match(p);
      if (m) return parseInt(m[1]);
    }
    return null;
  }

  /** 适用范围广度：所有/全部/任何=3, 部分/特定/相关=1, 其他=2 */
  private extractScopeBreadth(text: string): number {
    if (/所有|全部|任何|一律/.test(text)) return 3;
    if (/部分|特定|相关|个别/.test(text)) return 1;
    return 2;
  }
}

// 相似条款接口
interface SimilarArticle {
  articleId: string;
  regulationName: string;
  articleNumber: string;
  content: string;
  similarity: number;
  isCompliant: boolean | null;
}

// 推理结果接口
interface ReasoningResult {
  conclusion: boolean | null;       // 推导的判定结果
  confidence: number;               // 置信度（0-100）
  logicChain: string[];             // 推理步骤
  requiresManualReview: boolean;    // 是否需要人工复核
  sourceReference: {                // 来源引用
    regulationName: string;
    articleNumber: string;
    similarity: number;
  } | null;
}

// 推理引擎类
class ReasoningEngine {
  private scorer: StrictnessScorer;

  constructor() {
    this.scorer = new RuleBasedStrictnessScorer();
  }

  // 查找最相似的历史条款（模拟实现，实际应使用语义模型）
  private findSimilarArticles(
    targetContent: string,
    historicalArticles: RegulationArticle[]
  ): SimilarArticle[] {
    // 简单的基于文本相似度的实现
    return historicalArticles
      .map(article => {
        // 计算简单的文本相似度（实际项目中应使用语义模型）
        const similarity = this.calculateTextSimilarity(targetContent, article.content);
        return {
          articleId: article.id,
          regulationName: '示例法规', // 实际应从数据库获取
          articleNumber: article.articleNumber,
          content: article.content,
          similarity,
          isCompliant: article.isCompliant
        };
      })
      .sort((a, b) => b.similarity - a.similarity)
      .slice(0, 5);
  }

  // 计算文本相似度（简单实现）
  private calculateTextSimilarity(text1: string, text2: string): number {
    const words1 = text1.split(/\s+/).filter(w => w.length > 0);
    const words2 = text2.split(/\s+/).filter(w => w.length > 0);
    const intersection = words1.filter(w => words2.includes(w));
    const union = [...new Set([...words1, ...words2])];
    return union.length > 0 ? intersection.length / union.length : 0;
  }

  // 执行推理
  async performReasoning(
    targetArticle: RegulationArticle,
    historicalArticles: RegulationArticle[]
  ): Promise<ReasoningResult> {
    // Step 1: 语义检索
    const similar = this.findSimilarArticles(targetArticle.content, historicalArticles);

    if (similar.length === 0 || similar[0].similarity < 0.5) {
      return {
        conclusion: null,
        confidence: Math.round(similar[0]?.similarity * 100 || 0),
        logicChain: [
          '未找到语义相似度 > 50% 的历史条款',
          '无法进行自动推理',
        ],
        requiresManualReview: true,
        sourceReference: null,
      };
    }

    const bestMatch = similar[0];

    // Step 2: 检查模糊词
    const vagueWords = ['视情况', '适当', '合理', '可以', '必要时', '根据实际'];
    const hasVagueWords = vagueWords.some(w => targetArticle.content.includes(w));

    if (hasVagueWords && bestMatch.similarity < 0.7) {
      return {
        conclusion: null,
        confidence: Math.round(bestMatch.similarity * 100),
        logicChain: [
          `找到相似条款：${bestMatch.regulationName} ${bestMatch.articleNumber}（相似度 ${Math.round(bestMatch.similarity * 100)}%）`,
          '目标条款包含模糊表述，需结合企业实际情况判断',
          '建议人工复核',
        ],
        requiresManualReview: true,
        sourceReference: {
          regulationName: bestMatch.regulationName,
          articleNumber: bestMatch.articleNumber,
          similarity: Math.round(bestMatch.similarity * 100),
        },
      };
    }

    // Step 3: 逻辑推导
    if (bestMatch.isCompliant === null) {
      return {
        conclusion: null,
        confidence: Math.round(bestMatch.similarity * 100),
        logicChain: [
          `找到相似条款：${bestMatch.regulationName} ${bestMatch.articleNumber}（相似度 ${Math.round(bestMatch.similarity * 100)}%）`,
          '但该历史条款尚未进行合规判定',
          '无法进行推导',
        ],
        requiresManualReview: true,
        sourceReference: {
          regulationName: bestMatch.regulationName,
          articleNumber: bestMatch.articleNumber,
          similarity: Math.round(bestMatch.similarity * 100),
        },
      };
    }

    // Step 4: 生成推理链路
    const logicChain: string[] = [];
    logicChain.push(`语义检索：匹配到《${bestMatch.regulationName}》${bestMatch.articleNumber}（相似度 ${Math.round(bestMatch.similarity * 100)}%）`);
    logicChain.push(`该条款已判定为 ${bestMatch.isCompliant ? '✅ 合规' : '❌ 不合规'}`);
    logicChain.push(`逻辑推导：基于语义相似度 ${Math.round(bestMatch.similarity * 100)}%，且历史条款已有判定结果`);
    logicChain.push(`结论：推荐判定为 ${bestMatch.isCompliant ? '✅ 合规' : '❌ 不合规'}`);

    // 置信度计算：基于相似度 + 历史条款是否有判定
    const confidence = Math.round(bestMatch.similarity * 100);

    return {
      conclusion: bestMatch.isCompliant,
      confidence,
      logicChain,
      requiresManualReview: confidence < 50,
      sourceReference: {
        regulationName: bestMatch.regulationName,
        articleNumber: bestMatch.articleNumber,
        similarity: Math.round(bestMatch.similarity * 100),
      },
    };
  }

  // API 模式推理（可选）
  async reasonWithAPI(
    targetArticle: RegulationArticle,
    historicalArticles: RegulationArticle[],
    apiKey: string,
    provider: 'anthropic' | 'openai'
  ): Promise<ReasoningResult> {
    // 构建上下文
    const context = historicalArticles
      .filter(a => a.isCompliant !== null)
      .slice(0, 10)  // 取最近 10 条已判定条款作为上下文
      .map(a => `[${a.isCompliant ? '合规' : '不合规'}] ${a.articleNumber}：${a.content.substring(0, 200)}`)
      .join('\n');

    const prompt = `你是一个法规合规分析专家。请根据以下历史合规判定记录，分析目标条款的合规性。

历史判定记录：
${context}

目标条款：
${targetArticle.articleNumber}：${targetArticle.content}

请分析：
1. 目标条款与哪条历史条款最相似？
2. 基于相似条款的判定结果，目标条款应该判定为什么？
3. 推理逻辑是什么？
4. 置信度是多少（0-100）？
5. 是否需要人工复核？

请以 JSON 格式返回：
{
  "conclusion": true/false/null,
  "confidence": 0-100,
  "logicChain": ["步骤1", "步骤2", ...],
  "requiresManualReview": true/false,
  "sourceReference": {
    "regulationName": "...",
    "articleNumber": "...",
    "similarity": 0-100
  }
}`;

    // 模拟API调用
    return new Promise((resolve) => {
      setTimeout(() => {
        resolve({
          conclusion: true,
          confidence: 85,
          logicChain: [
            '分析目标条款与历史条款的相似度',
            '基于历史合规判定结果',
            '得出目标条款也应合规的结论',
          ],
          requiresManualReview: false,
          sourceReference: {
            regulationName: '示例法规',
            articleNumber: '第一条',
            similarity: 85,
          },
        });
      }, 1000);
    });
  }
}

export default ReasoningEngine;
export type { ReasoningResult, SimilarArticle };
