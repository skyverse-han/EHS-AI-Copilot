import { getDB } from './database';
import { RegulationArticle } from '../types';
import { updateRegulationStats } from './regulationFiles';
import {
  AssessmentStatus,
  assessmentStatusToLegacyValue,
  getAssessmentStatus,
} from '../domain/compliance';
import { refreshArticleSearchIndex } from './search';
import type { SourceAnchor } from '../contracts/documents';

// 数据库行数据接口定义
interface ArticleRow {
  id: string;
  regulation_file_id: string;
  article_number: string;
  title: string;
  content: string;
  content_hash: string;
  is_compliant: number | null;  // 1=合规, 0=不合规, null=未判定
  assessment_status: AssessmentStatus | null;
  judgment_method: string | null;
  judgment_time: number | null;
  judgment_confidence: number | null;
  notes: string | null;
  non_compliance_description: string | null;
  non_compliance_remediation_plan: string | null;
  non_compliance_responsible_person: string | null;
  non_compliance_deadline: string | null;
  reasoning_source_article_id: string | null;
  reasoning_source_regulation_name: string | null;
  reasoning_source_article_number: string | null;
  reasoning_similarity: number | null;
  reasoning_logic_chain: string | null;
  reasoning_confidence: number | null;
  reasoning_model_used: string | null;
  reasoning_timestamp: number | null;
  regulation_name?: string;
  source_anchor?: string | null;
}

type ArticleWithSourceAnchor = RegulationArticle & { sourceAnchor?: SourceAnchor };

function parseSourceAnchor(value: string | null | undefined): SourceAnchor | undefined {
  if (!value) return undefined;
  try {
    return JSON.parse(value) as SourceAnchor;
  } catch {
    return undefined;
  }
}

/**
 * 将数据库中的 is_compliant 值映射为业务层的 isCompliant 状态
 *
 * 映射规则：
 * - null → null（未判定）
 * - 1 → true（合规）
 * - 0 → false（不合规），但需要特殊处理 'not_applicable' 情况
 * - 当 judgment_method 为 'not_applicable' 时，返回 'not_applicable'（不涉及）
 *
 * @param dbValue 数据库中的 is_compliant 值（1、0 或 null）
 * @param judgmentMethod 判定方式，用于识别 'not_applicable' 状态
 * @returns 业务层的 isCompliant 状态
 */
export function mapIsCompliantFromDb(
  dbValue: number | null,
  judgmentMethod: string | null,
  assessmentStatus?: string | null,
): boolean | null | 'not_applicable' {
  if (assessmentStatus === 'not_applicable') return 'not_applicable';
  if (assessmentStatus === 'compliant') return true;
  if (assessmentStatus === 'non_compliant') return false;
  if (assessmentStatus === 'unassessed') return null;
  // 未判定情况
  if (dbValue === null) {
    return null;
  }

  // 合规情况
  if (dbValue === 1) {
    return true;
  }

  // 不合规情况中，需要区分"不涉及"和普通"不合规"
  if (judgmentMethod === 'not_applicable') {
    return 'not_applicable';
  }

  // 普通不合规情况
  return false;
}

/**
 * 将业务层的 isCompliant 状态映射为数据库中的 is_compliant 值
 *
 * 映射规则：
 * - true → 1（合规）
 * - false → 0（不合规）
 * - null → null（未判定）
 * - 'not_applicable' → null（不涉及，数据库中通过 judgment_method 区分）
 *
 * @param businessValue 业务层的 isCompliant 状态
 * @returns 数据库中的 is_compliant 值（1、0 或 null）
 */
export function mapIsCompliantToDb(
  businessValue: boolean | null | 'not_applicable'
): number | null {
  if (businessValue === true) {
    return 1;
  }
  if (businessValue === false) {
    return 0;
  }
  // null 和 'not_applicable' 都映射为 null
  return null;
}

function rowToArticle(row: ArticleRow): RegulationArticle {
  const status = getAssessmentStatus({
    assessmentStatus: row.assessment_status,
    is_compliant: row.is_compliant,
    judgment_method: row.judgment_method,
  });
  const article: RegulationArticle = {
    id: row.id,
    regulationFileId: row.regulation_file_id,
    articleNumber: row.article_number,
    title: row.title,
    content: row.content,
    contentHash: row.content_hash,
    isCompliant: mapIsCompliantFromDb(row.is_compliant, row.judgment_method, status),
    judgmentMethod: (row.judgment_method === 'manual' || row.judgment_method === 'auto'
      ? row.judgment_method : 'pending_review'),
    judgmentTime: row.judgment_time,
    judgmentConfidence: row.judgment_confidence,
    notes: row.notes,
  };

  const sourceAnchor = parseSourceAnchor(row.source_anchor);
  if (sourceAnchor) (article as ArticleWithSourceAnchor).sourceAnchor = sourceAnchor;

  if (row.non_compliance_description) {
    article.nonComplianceDetail = {
      description: row.non_compliance_description,
      remediationPlan: row.non_compliance_remediation_plan || '',
      responsiblePerson: row.non_compliance_responsible_person || '',
      deadline: row.non_compliance_deadline || '',
    };
  }

  if (row.regulation_name !== undefined) {
    (article as RegulationArticle & { regulationName?: string }).regulationName = row.regulation_name;
  }

  if (row.reasoning_source_article_id) {
    article.reasoningResult = {
      sourceArticleId: row.reasoning_source_article_id,
      sourceRegulationName: row.reasoning_source_regulation_name,
      sourceArticleNumber: row.reasoning_source_article_number,
      similarity: row.reasoning_similarity,
      logicChain: row.reasoning_logic_chain,
      confidence: row.reasoning_confidence,
      modelUsed: row.reasoning_model_used as 'local' | 'api',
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
  const status = getAssessmentStatus(article);
  db.prepare(`
    INSERT INTO articles (
      id, regulation_file_id, article_number, title, content, content_hash,
      is_compliant, assessment_status, judgment_method, judgment_time, judgment_confidence, notes, source_anchor,
      non_compliance_description, non_compliance_remediation_plan,
      non_compliance_responsible_person, non_compliance_deadline,
      reasoning_source_article_id, reasoning_source_regulation_name,
      reasoning_source_article_number, reasoning_similarity,
      reasoning_logic_chain, reasoning_confidence, reasoning_model_used,
      reasoning_timestamp
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    article.id, article.regulationFileId, article.articleNumber, article.title,
    article.content, article.contentHash,
    assessmentStatusToLegacyValue(status),
    status,
    status === 'unassessed'
      ? 'pending_review'
      : (article.judgmentMethod === 'manual' || article.judgmentMethod === 'auto'
        ? article.judgmentMethod : 'pending_review'),
    article.judgmentTime, article.judgmentConfidence,
    article.notes || null,
    (article as ArticleWithSourceAnchor).sourceAnchor
      ? JSON.stringify((article as ArticleWithSourceAnchor).sourceAnchor)
      : null,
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
  refreshArticleSearchIndex(article.id);
}

export function updateArticleStatus(
  articleId: string,
  isCompliant: boolean | null | 'not_applicable',
  method: 'manual' | 'auto',
  confidence?: number
): void {
  const db = getDB();
  const now = Date.now();

  const status: AssessmentStatus = isCompliant === true
    ? 'compliant'
    : isCompliant === false
      ? 'non_compliant'
      : isCompliant === 'not_applicable'
        ? 'not_applicable'
        : 'unassessed';
  const isCompliantValue = assessmentStatusToLegacyValue(status);
  const judgmentMethod = status === 'unassessed' ? 'pending_review' : method;

  db.prepare(`
    UPDATE articles SET
      is_compliant = ?, assessment_status = ?, judgment_method = ?, judgment_time = ?, judgment_confidence = ?
    WHERE id = ?
  `).run(isCompliantValue, status, judgmentMethod, now, confidence || null, articleId);

  const article: any = db.prepare('SELECT regulation_file_id FROM articles WHERE id = ?').get(articleId);
  if (article) {
    updateRegulationStats(article.regulation_file_id);
  }
}

export interface ArticleStatusUpdate {
  articleId?: string;
  id?: string;
  isCompliant?: boolean | null | 'not_applicable';
  status?: AssessmentStatus;
  method?: 'manual' | 'auto' | 'pending_review' | string;
  judgmentMethod?: 'manual' | 'auto' | 'pending_review' | string;
  confidence?: number;
  judgmentConfidence?: number;
  notes?: string | null;
  nonComplianceDetail?: {
    description?: string;
    remediationPlan?: string;
    responsiblePerson?: string;
    deadline?: string;
  } | null;
}

function normaliseStatus(value: boolean | null | 'not_applicable' | undefined, explicit?: AssessmentStatus): AssessmentStatus {
  if (explicit && ['unassessed', 'compliant', 'non_compliant', 'not_applicable'].includes(explicit)) {
    return explicit;
  }
  return value === true ? 'compliant'
    : value === false ? 'non_compliant'
      : value === 'not_applicable' ? 'not_applicable' : 'unassessed';
}

/** Atomically apply one state to many articles and refresh every file's stats. */
export function batchUpdateArticleStatus(
  articleIds: string[],
  isCompliant: boolean | null | 'not_applicable',
  method: 'manual' | 'auto' | 'pending_review' | string = 'manual',
  confidence?: number,
): number {
  const db = getDB();
  const ids = [...new Set((articleIds || []).filter(id => typeof id === 'string' && id.length > 0))];
  if (!ids.length) return 0;
  const status = normaliseStatus(isCompliant);
  const source = method === 'auto' || method === 'manual' ? method : 'pending_review';
  const now = Date.now();
  const fileIds = new Set<string>();
  const transaction = db.transaction(() => {
    const select = db.prepare('SELECT regulation_file_id FROM articles WHERE id = ?');
    const update = db.prepare(`
      UPDATE articles SET
        is_compliant = ?, assessment_status = ?, judgment_method = ?,
        judgment_time = ?, judgment_confidence = ?
      WHERE id = ?
    `);
    for (const id of ids) {
      const row = select.get(id) as any;
      if (!row) continue;
      fileIds.add(row.regulation_file_id);
      update.run(
        assessmentStatusToLegacyValue(status),
        status,
        status === 'unassessed' ? 'pending_review' : source,
        now,
        confidence || null,
        id,
      );
    }
    for (const fileId of fileIds) updateRegulationStats(fileId);
  });
  transaction();
  return ids.filter(id => !!db.prepare('SELECT 1 FROM articles WHERE id = ?').get(id)).length;
}

/** Compatibility adapter for importers that already carry per-row updates. */
export function batchUpdateArticles(updates: ArticleStatusUpdate[]): number {
  const db = getDB();
  const rows = (updates || [])
    .map(update => ({ ...update, articleId: update?.articleId || update?.id }))
    .filter(update => update && typeof update.articleId === 'string') as Array<ArticleStatusUpdate & { articleId: string }>;
  if (!rows.length) return 0;
  let updatedCount = 0;
  const transaction = db.transaction(() => {
    for (const update of rows) {
      const status = normaliseStatus(update.isCompliant, update.status);
      const requestedMethod = update.method || update.judgmentMethod;
      const method = requestedMethod === 'auto' || requestedMethod === 'manual' ? requestedMethod : 'pending_review';
      const result = db.prepare(`
        UPDATE articles SET
          is_compliant = ?, assessment_status = ?, judgment_method = ?,
          judgment_time = ?, judgment_confidence = ?, notes = ?,
          non_compliance_description = ?, non_compliance_remediation_plan = ?,
          non_compliance_responsible_person = ?, non_compliance_deadline = ?
        WHERE id = ?
      `).run(
        assessmentStatusToLegacyValue(status),
        status,
        status === 'unassessed' ? 'pending_review' : method,
        Date.now(),
        update.confidence ?? update.judgmentConfidence ?? null,
        update.notes ?? null,
        update.nonComplianceDetail?.description ?? null,
        update.nonComplianceDetail?.remediationPlan ?? null,
        update.nonComplianceDetail?.responsiblePerson ?? null,
        update.nonComplianceDetail?.deadline ?? null,
        update.articleId,
      );
      updatedCount += result.changes;
    }
    const fileIds = db.prepare(`
      SELECT DISTINCT regulation_file_id FROM articles
      WHERE id IN (${rows.map(() => '?').join(',')})
    `).all(...rows.map(row => row.articleId)) as any[];
    for (const file of fileIds) updateRegulationStats(file.regulation_file_id);
  });
  transaction();
  return updatedCount;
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
    WHERE COALESCE(a.assessment_status,
      CASE WHEN a.judgment_method = 'not_applicable' THEN 'not_applicable'
           WHEN a.is_compliant = 1 THEN 'compliant'
           WHEN a.is_compliant = 0 THEN 'non_compliant'
           ELSE 'unassessed' END
    ) IN ('compliant', 'non_compliant', 'not_applicable')
    ORDER BY a.judgment_time DESC
  `).all();
  return rows.map(rowToArticle);
}

export function batchInsertArticles(articles: RegulationArticle[]): void {
  const db = getDB();
  const insert = db.prepare(`
    INSERT INTO articles (
      id, regulation_file_id, article_number, title, content, content_hash,
      is_compliant, assessment_status, judgment_method, judgment_time, judgment_confidence, source_anchor
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const transaction = db.transaction((arts: RegulationArticle[]) => {
    for (const a of arts) {
      insert.run(
        a.id, a.regulationFileId, a.articleNumber, a.title, a.content, a.contentHash || '',
        null, 'unassessed', 'pending_review', null, null,
        (a as ArticleWithSourceAnchor).sourceAnchor
          ? JSON.stringify((a as ArticleWithSourceAnchor).sourceAnchor)
          : null
      );
      refreshArticleSearchIndex(a.id);
    }
  });

  transaction(articles);
}
