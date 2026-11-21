import { createHash } from 'node:crypto';
import type { RiskCandidateCitation } from '../contracts/riskCandidates';
import { getDB } from '../db/database';
import { searchArticles } from '../db/search';

export const MAX_CITATIONS = 6;
const TERMS = [
  '动火', '焊接', '切割', '受限空间', '有限空间', '吊装', '起重', '高处', '检修', '清洗',
  '临时用电', '电气', '电池', '带电', '装卸', '叉车', '运输', '粉尘', '化学品', '锅炉',
  '储罐', '压力容器', '消防', '泄漏', '爆炸', '机械', '喷涂', '应急',
];

export interface CitationSnapshot extends RiskCandidateCitation {
  hash: string;
}

export function hash(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

export function getCitationRow(articleId: string) {
  return getDB().prepare(`
    SELECT a.id, a.regulation_file_id, a.article_number, a.title, a.content, a.content_hash, r.regulation_name
    FROM articles a JOIN regulation_files r ON r.id = a.regulation_file_id WHERE a.id = ?
  `).get(articleId);
}

export function findCitations(name: string, regulationFileIds?: readonly string[]): CitationSnapshot[] {
  const queries = [...new Set([name.trim().slice(0, 160), ...TERMS.filter(term => name.includes(term)).slice(0, 4)])];
  const citations = new Map<string, CitationSnapshot>();
  for (const query of queries.filter(Boolean)) {
    for (const row of searchArticles(query, { limit: MAX_CITATIONS, regulationFileIds }).items) {
      if (citations.has(row.article.id) || !row.content.trim()) continue;
      const source = getCitationRow(row.article.id);
      if (!source) continue;
      const match = row.content.indexOf(query);
      const offset = Math.max(0, match - 80);
      citations.set(row.article.id, {
        articleId: row.article.id,
        regulationName: row.regulationName.slice(0, 160),
        articleNumber: row.articleNumber.slice(0, 80),
        excerpt: row.content.slice(offset, offset + 280),
        hash: hash(source),
      });
      if (citations.size === MAX_CITATIONS) return [...citations.values()];
    }
  }
  return [...citations.values()];
}
