import type { RegulationArticle } from '../types';

export interface KeywordRankedArticle {
  article: RegulationArticle;
  score: number;
}

const CJK_STOPWORDS = new Set([
  '本法', '本条例', '本规定', '有关', '相关', '应当', '可以', '不得', '按照', '根据',
  '国家', '法律', '法规', '规定', '要求', '进行', '实施', '以及', '或者', '及其',
]);

/** Stable lexical ranking only; the score measures text overlap, never compliance likelihood. */
export function rankByKeyword(
  target: Pick<RegulationArticle, 'title' | 'articleNumber' | 'content'>,
  candidates: RegulationArticle[],
): KeywordRankedArticle[] {
  const targetText = `${target.title || ''} ${target.content || ''}`;
  const terms = extractTerms(targetText);
  if (terms.length === 0) return [];

  return candidates
    .map(article => {
      const searchable = `${article.title || ''} ${article.articleNumber || ''} ${article.content || ''}`.toLocaleLowerCase();
      let matchedWeight = 0;
      let totalWeight = 0;
      for (const term of terms) {
        const weight = term.length >= 4 ? 1.5 : 1;
        totalWeight += weight;
        if (searchable.includes(term)) matchedWeight += weight;
      }
      const phraseBonus = targetText.length > 8 && searchable.includes(targetText.slice(0, 8)) ? 0.1 : 0;
      return { article, score: Math.min(100, Math.round((matchedWeight / totalWeight + phraseBonus) * 100)) };
    })
    .filter(item => item.score > 0)
    .sort((a, b) => b.score - a.score || a.article.id.localeCompare(b.article.id));
}

export function extractTerms(value: string, limit = 36): string[] {
  const normalized = value.toLocaleLowerCase();
  const terms = new Set<string>();
  for (const match of normalized.matchAll(/[a-z0-9_]{3,}/g)) terms.add(match[0]);
  for (const run of normalized.match(/[\u3400-\u9fff]{2,}/g) || []) {
    const maxN = Math.min(4, run.length);
    for (let n = maxN; n >= 2; n--) {
      for (let i = 0; i + n <= run.length; i++) {
        const term = run.slice(i, i + n);
        if (!CJK_STOPWORDS.has(term)) terms.add(term);
        if (terms.size >= limit) return [...terms].slice(0, limit);
      }
    }
  }
  return [...terms].slice(0, limit);
}

