import { RegulationArticle } from '../types';

interface StrictnessScorer {
  score(target: RegulationArticle, source: RegulationArticle): number;
}

class RuleBasedStrictnessScorer implements StrictnessScorer {
  score(target: RegulationArticle, source: RegulationArticle): number {
    let score = 50;

    const targetModal = this.extractModalStrength(target.content);
    const sourceModal = this.extractModalStrength(source.content);
    score += (sourceModal - targetModal) * 20;

    const targetQuant = this.extractQuantitativeThreshold(target.content);
    const sourceQuant = this.extractQuantitativeThreshold(source.content);
    if (targetQuant !== null && sourceQuant !== null) {
      if (targetQuant > sourceQuant) score += 15;
      if (targetQuant < sourceQuant) score -= 15;
    }

    const targetScope = this.extractScopeBreadth(target.content);
    const sourceScope = this.extractScopeBreadth(source.content);
    score += (sourceScope - targetScope) * 10;

    return Math.max(0, Math.min(100, score));
  }

  private extractModalStrength(text: string): number {
    if (/必须/.test(text)) return 3;
    if (/应当|应[^当]/.test(text)) return 2;
    if (/可以|可[^以]/.test(text)) return 1;
    if (/建议|鼓励/.test(text)) return 0;
    return 2;
  }

  private extractQuantitativeThreshold(text: string): number | null {
    const result = this.extractThresholdWithDirection(text);
    return result ? result.value : null;
  }

  // Extract threshold with comparison direction
  extractThresholdWithDirection(text: string): { value: number; direction: 'min' | 'max' } | null {
    // Minimum thresholds (must be ≥ value)
    const minPatterns = [
      { re: /(?:大于|不低于|不少于|至少|≥|>=)\s*(\d+(?:\.\d+)?)\s*(cm|mm|m|米|厘米|毫米|度|℃|%)?/i, dir: 'min' as const },
      { re: /(\d+(?:\.\d+)?)\s*(cm|mm|m|米|厘米|毫米|度|℃|%)\s*(?:以上|及以上|之上)/i, dir: 'min' as const },
    ];
    // Maximum thresholds (must be ≤ value)
    const maxPatterns = [
      { re: /(?:小于|不超过|不大于|至多|≤|<=)\s*(\d+(?:\.\d+)?)\s*(cm|mm|m|米|厘米|毫米|度|℃|%)?/i, dir: 'max' as const },
      { re: /(\d+(?:\.\d+)?)\s*(cm|mm|m|米|厘米|毫米|度|℃|%)\s*(?:以下|及以下|以内)/i, dir: 'max' as const },
    ];

    for (const { re, dir } of [...minPatterns, ...maxPatterns]) {
      const m = text.match(re);
      if (m) return { value: parseFloat(m[1]), direction: dir };
    }
    return null;
  }

  private extractScopeBreadth(text: string): number {
    if (/所有|全部|任何|一律/.test(text)) return 3;
    if (/部分|特定|相关|个别/.test(text)) return 1;
    return 2;
  }
}

interface SimilarArticle {
  articleId: string;
  regulationName: string;
  articleNumber: string;
  content: string;
  similarity: number;
  isCompliant: boolean | null | 'not_applicable';
}

export interface ReasoningResult {
  conclusion: boolean | null;
  confidence: number;
  logicChain: string[];
  requiresManualReview: boolean;
  sourceReference: {
    regulationName: string;
    articleNumber: string;
    similarity: number;
  } | null;
}

class ReasoningEngine {
  private scorer: StrictnessScorer;

  constructor() {
    this.scorer = new RuleBasedStrictnessScorer();
  }

  private async findSimilarArticles(
    targetContent: string,
    historicalArticles: RegulationArticle[]
  ): Promise<SimilarArticle[]> {
    try {
      if (window.electronAPI && historicalArticles.length > 0) {
        const candidates = historicalArticles.map(a => a.content);
        const result = await window.electronAPI.computeBatchSimilarity(targetContent, candidates);

        if (result.success && result.data) {
          const similarities = result.data as number[];
          return historicalArticles
            .map((article, i) => ({
              articleId: article.id,
              regulationName: (article as any).regulationName || '未知法规',
              articleNumber: article.articleNumber,
              content: article.content,
              similarity: Math.max(0, similarities[i] || 0),
              isCompliant: article.isCompliant,
            }))
            .toSorted((a, b) => b.similarity - a.similarity)
            .slice(0, 5);
        }
      }
    } catch (error) {
      console.warn('ONNX 语义计算失败，使用规则引擎:', error);
    }

    // 降级为简单文本相似度
    return historicalArticles
      .map(article => {
        const similarity = this.calculateTextSimilarity(targetContent, article.content);
        return {
          articleId: article.id,
          regulationName: (article as any).regulationName || '未知法规',
          articleNumber: article.articleNumber,
          content: article.content,
          similarity,
          isCompliant: article.isCompliant,
        };
      })
      .toSorted((a, b) => b.similarity - a.similarity)
      .slice(0, 5);
  }

  private calculateTextSimilarity(text1: string, text2: string): number {
    const words1 = text1.split(/[\s，。、；：！？""''（）\[\]【】]+/).filter(w => w.length > 1);
    const words2 = text2.split(/[\s，。、；：！？""''（）\[\]【】]+/).filter(w => w.length > 1);
    const intersection = words1.filter(w => words2.includes(w));
    const union = [...new Set([...words1, ...words2])];
    return union.length > 0 ? intersection.length / union.length : 0;
  }

  async performReasoning(
    targetArticle: RegulationArticle,
    historicalArticles: RegulationArticle[]
  ): Promise<ReasoningResult> {
    // 无历史条款时直接返回
    if (historicalArticles.length === 0) {
      return {
        conclusion: null,
        confidence: 0,
        logicChain: [
          '当前没有已判定的历史条款可供比对',
          '请先对其他条款进行合规/不合规判定后再执行推理',
        ],
        requiresManualReview: true,
        sourceReference: null,
      };
    }

    const similar = await this.findSimilarArticles(targetArticle.content, historicalArticles);

    if (similar.length === 0 || similar[0].similarity < 0.3) {
      return {
        conclusion: null,
        confidence: Math.round((similar[0]?.similarity || 0) * 100),
        logicChain: [
          '未找到语义相似度 > 30% 的历史条款',
          '无法进行自动推理',
        ],
        requiresManualReview: true,
        sourceReference: null,
      };
    }

    const bestMatch = similar[0];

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

    // === 定量阈值对比推理 ===
    const targetThreshold = (this.scorer as RuleBasedStrictnessScorer).extractThresholdWithDirection(targetArticle.content);
    const sourceThreshold = (this.scorer as RuleBasedStrictnessScorer).extractThresholdWithDirection(bestMatch.content);

    if (targetThreshold && sourceThreshold && targetThreshold.direction === sourceThreshold.direction) {
      const logicChain: string[] = [];
      const dirLabel = targetThreshold.direction === 'min' ? '最低' : '最高';

      logicChain.push(`定量提取：目标条款要求 ${dirLabel} ${targetThreshold.value}，来源条款要求 ${dirLabel} ${sourceThreshold.value}`);
      logicChain.push(`来源条款已判定为 ${bestMatch.isCompliant === true ? '合规' : '不合规'}`);

      let conclusion: boolean | null = null;
      let confidence = 85;
      let requiresManualReview = false;

      if (targetThreshold.direction === 'min') {
        // 最低要求：source ≥ target → source 更严格，已通过则 target 也通过
        if (bestMatch.isCompliant === true && sourceThreshold.value >= targetThreshold.value) {
          conclusion = true;
          confidence = 90;
          logicChain.push(`数据逻辑：来源要求 ≥${sourceThreshold.value} 已合规，目标仅要求 ≥${targetThreshold.value}，必然满足`);
          logicChain.push('结论：直接判定为 ✅ 合规');
        } else if (bestMatch.isCompliant === true && sourceThreshold.value < targetThreshold.value) {
          conclusion = null;
          confidence = 60;
          requiresManualReview = true;
          logicChain.push(`数据逻辑：来源要求 ≥${sourceThreshold.value} 已合规，但目标要求更高 ≥${targetThreshold.value}，无法直接推导`);
          logicChain.push('结论：⚠️ 需人工复核（目标要求更严格）');
        } else {
          conclusion = false;
          confidence = 75;
          logicChain.push(`数据逻辑：来源要求 ≥${sourceThreshold.value} 已不合规，目标要求 ≥${targetThreshold.value}`);
          logicChain.push('结论：❌ 推荐判定为不合规');
        }
      } else {
        // 最高要求：source ≤ target → source 更宽松，已通过则 target 也通过
        if (bestMatch.isCompliant === true && sourceThreshold.value <= targetThreshold.value) {
          conclusion = true;
          confidence = 90;
          logicChain.push(`数据逻辑：来源要求 ≤${sourceThreshold.value} 已合规，目标允许 ≤${targetThreshold.value}（更宽松），必然满足`);
          logicChain.push('结论：直接判定为 ✅ 合规');
        } else if (bestMatch.isCompliant === true && sourceThreshold.value > targetThreshold.value) {
          conclusion = null;
          confidence = 60;
          requiresManualReview = true;
          logicChain.push(`数据逻辑：来源要求 ≤${sourceThreshold.value} 已合规，但目标更严格 ≤${targetThreshold.value}，无法直接推导`);
          logicChain.push('结论：⚠️ 需人工复核（目标要求更严格）');
        } else {
          conclusion = false;
          confidence = 75;
          logicChain.push(`数据逻辑：来源要求 ≤${sourceThreshold.value} 已不合规，目标要求 ≤${targetThreshold.value}`);
          logicChain.push('结论：❌ 推荐判定为不合规');
        }
      }

      return {
        conclusion,
        confidence,
        logicChain,
        requiresManualReview,
        sourceReference: {
          regulationName: bestMatch.regulationName,
          articleNumber: bestMatch.articleNumber,
          similarity: Math.round(bestMatch.similarity * 100),
        },
      };
    }

    // === 严格度评分推理 ===
    // SimilarArticle 与 RegulationArticle 字段结构差异较大，需通过 unknown 中转断言
    const strictnessScore = this.scorer.score(targetArticle, {
      id: bestMatch.articleId,
      regulationFileId: '',
      articleNumber: bestMatch.articleNumber,
      title: '',
      content: bestMatch.content,
      contentHash: '',
      isCompliant: bestMatch.isCompliant,
      judgmentMethod: 'manual' as const,
      judgmentTime: null,
      judgmentConfidence: null,
    } as unknown as RegulationArticle);
    const logicChain: string[] = [];

    logicChain.push(`语义检索：匹配到《${bestMatch.regulationName}》${bestMatch.articleNumber}（相似度 ${Math.round(bestMatch.similarity * 100)}%）`);
    logicChain.push(`该条款已判定为 ${bestMatch.isCompliant === true ? '合规' : '不合规'}`);

    if (strictnessScore > 60) {
      logicChain.push(`严格度分析：目标条款比历史条款更宽松（得分 ${strictnessScore}）`);
      logicChain.push(`结论：推荐判定为 ${bestMatch.isCompliant === true ? '合规' : '不合规'}（历史条款已通过更严格要求）`);
    } else if (strictnessScore < 40) {
      logicChain.push(`严格度分析：目标条款比历史条款更严格（得分 ${strictnessScore}）`);
      logicChain.push(`结论：建议人工复核（目标要求更高）`);
    } else {
      logicChain.push(`严格度分析：目标条款与历史条款严格度相当（得分 ${strictnessScore}）`);
      logicChain.push(`结论：推荐判定为 ${bestMatch.isCompliant === true ? '合规' : '不合规'}`);
    }

    const confidence = Math.round(bestMatch.similarity * 100 * (strictnessScore > 40 && strictnessScore < 60 ? 1 : 0.8));

    return {
      conclusion: strictnessScore < 40 ? null : bestMatch.isCompliant === true ? true : false,
      confidence,
      logicChain,
      requiresManualReview: confidence < 50 || strictnessScore < 40,
      sourceReference: {
        regulationName: bestMatch.regulationName,
        articleNumber: bestMatch.articleNumber,
        similarity: Math.round(bestMatch.similarity * 100),
      },
    };
  }

  async reasonWithAPI(
    targetArticle: RegulationArticle,
    historicalArticles: RegulationArticle[],
    apiKey: string,
    provider: 'anthropic' | 'openai'
  ): Promise<ReasoningResult> {
    const context = historicalArticles
      .filter(a => a.isCompliant !== null)
      .slice(0, 10)
      .map(a => `[${a.isCompliant === true ? '合规' : a.isCompliant === false ? '不合规' : '未判定'}] ${a.articleNumber}：${a.content.substring(0, 200)}`)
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

    try {
      const url = provider === 'anthropic'
        ? 'https://api.anthropic.com/v1/messages'
        : 'https://api.openai.com/v1/chat/completions';

      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
      };

      let body: string;

      if (provider === 'anthropic') {
        headers['x-api-key'] = apiKey;
        headers['anthropic-version'] = '2023-06-01';
        body = JSON.stringify({
          model: 'claude-sonnet-4-20250514',
          max_tokens: 1024,
          messages: [{ role: 'user', content: prompt }],
        });
      } else {
        headers['Authorization'] = `Bearer ${apiKey}`;
        body = JSON.stringify({
          model: 'gpt-4',
          max_tokens: 1024,
          messages: [{ role: 'user', content: prompt }],
        });
      }

      const response = await fetch(url, { method: 'POST', headers, body });
      const data = await response.json();

      let text: string;
      if (provider === 'anthropic') {
        text = data.content?.[0]?.text || '';
      } else {
        text = data.choices?.[0]?.message?.content || '';
      }

      const jsonMatch = text.match(/\{[\s\S]*\}/);
      if (jsonMatch) {
        return JSON.parse(jsonMatch[0]);
      }
    } catch (error) {
      console.error('API 调用失败:', error);
    }

    return {
      conclusion: null,
      confidence: 0,
      logicChain: ['API 调用失败，无法解析响应'],
      requiresManualReview: true,
      sourceReference: null,
    };
  }
}

export default ReasoningEngine;
export type { SimilarArticle };
