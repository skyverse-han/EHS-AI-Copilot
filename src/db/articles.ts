import { getDB } from './database';
import { RegulationArticle } from '../types';

function rowToArticle(row: any): RegulationArticle {
  const article: RegulationArticle = {
    id: row.id,
    regulationFileId: row.regulation_file_id,
    articleNumber: row.article_number,
    title: row.title,
    content: row.content,
    contentHash: row.content_hash,
    isCompliant: row.is_compliant === null ? null : row.is_compliant === 1 ? true : row.judgment_method === 'not_applicable' ? 'not_applicable' : false,
    judgmentMethod: row.judgment_method || 'pending_review',
    judgmentTime: row.judgment_time,
    judgmentConfidence: row.judgment_confidence,
    notes: row.notes,
  };

  if (row.non_compliance_description) {
    article.nonComplianceDetail = {
      description: row.non_compliance_description,
      remediationPlan: row.non_compliance_remediation_plan || '',
      responsiblePerson: row.non_compliance_responsible_person || '',
      deadline: row.non_compliance_deadline || '',
    };
  }

  if (row.reasoning_source_article_id) {
    article.reasoningResult = {
      sourceArticleId: row.reasoning_source_article_id,
      sourceRegulationName: row.reasoning_source_regulation_name,
      sourceArticleNumber: row.reasoning_source_article_number,
      similarity: row.reasoning_similarity,
      logicChain: row.reasoning_logic_chain,
      confidence: row.reasoning_confidence,
      modelUsed: row.reasoning_model_used,
      timestamp: row.reasoning_timestamp,
    };
  }

  return article;
}

export function getArticlesByRegulationId(regulationFileId: string): RegulationArticle[] {
  const db = getDB();
  const rows = db.prepare('SELECT * FROM articles WHERE regulation_file_id = ? ORDER BY rowid').all(regulationFileId);
  return rows.map(rowToArticle);
}

export function getArticleById(id: string): RegulationArticle | null {
  const db = getDB();
  const row = db.prepare('SELECT * FROM articles WHERE id = ?').get(id);
  return row ? rowToArticle(row) : null;
}

export function insertArticle(article: RegulationArticle): void {
  const db = getDB();
  db.prepare(`
    INSERT INTO articles (
      id, regulation_file_id, article_number, title, content, content_hash,
      is_compliant, judgment_method, judgment_time, judgment_confidence, notes,
      non_compliance_description, non_compliance_remediation_plan,
      non_compliance_responsible_person, non_compliance_deadline,
      reasoning_source_article_id, reasoning_source_regulation_name,
      reasoning_source_article_number, reasoning_similarity,
      reasoning_logic_chain, reasoning_confidence, reasoning_model_used,
      reasoning_timestamp
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    article.id, article.regulationFileId, article.articleNumber, article.title,
    article.content, article.contentHash,
    article.isCompliant === true ? 1 : article.isCompliant === false ? 0 : null,
    article.judgmentMethod, article.judgmentTime, article.judgmentConfidence,
    article.notes || null,
    article.nonComplianceDetail?.description || null,
    article.nonComplianceDetail?.remediationPlan || null,
    article.nonComplianceDetail?.responsiblePerson || null,
    article.nonComplianceDetail?.deadline || null,
    article.reasoningResult?.sourceArticleId || null,
    article.reasoningResult?.sourceRegulationName || null,
    article.reasoningResult?.sourceArticleNumber || null,
    article.reasoningResult?.similarity || null,
    article.reasoningResult?.logicChain || null,
    article.reasoningResult?.confidence || null,
    article.reasoningResult?.modelUsed || null,
    article.reasoningResult?.timestamp || null
  );
}

export function updateArticleStatus(
  articleId: string,
  isCompliant: boolean | null | 'not_applicable',
  method: 'manual' | 'auto',
  confidence?: number
): void {
  const db = getDB();
  const now = Date.now();

  let isCompliantValue: number | null;
  let judgmentMethod: string;

  if (isCompliant === 'not_applicable') {
    isCompliantValue = null;
    judgmentMethod = 'not_applicable';
  } else if (isCompliant === null) {
    isCompliantValue = null;
    judgmentMethod = 'pending_review';
  } else {
    isCompliantValue = isCompliant ? 1 : 0;
    judgmentMethod = method;
  }

  db.prepare(`
    UPDATE articles SET
      is_compliant = ?, judgment_method = ?, judgment_time = ?, judgment_confidence = ?
    WHERE id = ?
  `).run(isCompliantValue, judgmentMethod, now, confidence || null, articleId);

  const article: any = db.prepare('SELECT regulation_file_id FROM articles WHERE id = ?').get(articleId);
  if (article) {
    const { updateRegulationStats } = require('./regulationFiles');
    updateRegulationStats(article.regulation_file_id);
  }
}

export function updateArticleNote(articleId: string, notes: string): void {
  const db = getDB();
  db.prepare('UPDATE articles SET notes = ? WHERE id = ?').run(notes, articleId);
}

export function updateArticleNonCompliance(
  articleId: string,
  detail: { description: string; remediationPlan: string; responsiblePerson: string; deadline: string }
): void {
  const db = getDB();
  db.prepare(`
    UPDATE articles SET
      non_compliance_description = ?, non_compliance_remediation_plan = ?,
      non_compliance_responsible_person = ?, non_compliance_deadline = ?
    WHERE id = ?
  `).run(detail.description, detail.remediationPlan, detail.responsiblePerson, detail.deadline, articleId);
}

export function updateArticleReasoning(
  articleId: string,
  reasoning: {
    sourceArticleId: string;
    sourceRegulationName: string;
    sourceArticleNumber: string;
    similarity: number;
    logicChain: string;
    confidence: number;
    modelUsed: 'local' | 'api';
  }
): void {
  const db = getDB();
  db.prepare(`
    UPDATE articles SET
      reasoning_source_article_id = ?, reasoning_source_regulation_name = ?,
      reasoning_source_article_number = ?, reasoning_similarity = ?,
      reasoning_logic_chain = ?, reasoning_confidence = ?,
      reasoning_model_used = ?, reasoning_timestamp = ?
    WHERE id = ?
  `).run(
    reasoning.sourceArticleId, reasoning.sourceRegulationName,
    reasoning.sourceArticleNumber, reasoning.similarity,
    reasoning.logicChain, reasoning.confidence,
    reasoning.modelUsed, Date.now(), articleId
  );
}

export function getAllJudgedArticles(): RegulationArticle[] {
  const db = getDB();
  const rows = db.prepare(`
    SELECT a.*, r.regulation_name FROM articles a
    JOIN regulation_files r ON a.regulation_file_id = r.id
    WHERE a.is_compliant IS NOT NULL
    ORDER BY a.judgment_time DESC
  `).all();
  return rows.map(rowToArticle);
}

export function batchInsertArticles(articles: RegulationArticle[]): void {
  const db = getDB();
  const insert = db.prepare(`
    INSERT INTO articles (
      id, regulation_file_id, article_number, title, content, content_hash,
      is_compliant, judgment_method, judgment_time, judgment_confidence
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const transaction = db.transaction((arts: RegulationArticle[]) => {
    for (const a of arts) {
      insert.run(
        a.id, a.regulationFileId, a.articleNumber, a.title, a.content, a.contentHash || '',
        null, 'pending_review', null, null
      );
    }
  });

  transaction(articles);
}
