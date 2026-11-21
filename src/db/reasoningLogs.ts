import crypto from 'node:crypto';
import fs from 'fs-extra';
import path from 'node:path';
import { getDB, getDBPath } from './database';
import { ReasoningLog } from '../types';
import { getArticleById } from './articles';
import { updateRegulationStats } from './regulationFiles';
import { getAssessmentStatus } from '../domain/compliance';

export type ReasoningLogWithProvenance = ReasoningLog & {
  provenance?: Record<string, unknown>;
};

const MAX_EVIDENCE_BYTES = 100 * 1024 * 1024;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

interface SuggestionCitation {
  articleId: string;
  contentHash: string;
  similarity?: number;
  content?: string;
  assessmentStatus?: 'compliant' | 'non_compliant';
}

interface SuggestionEvidence {
  id: string;
  articleId: string;
  sha256: string;
  note?: string;
  noteSource?: 'manual-attachment-note';
}

interface SuggestionProvenance extends Record<string, unknown> {
  version: 1;
  promptVersion: string;
  modelId: string;
  modelUsed: 'local' | 'api';
  target: { articleId: string; contentHash: string; content: string };
  citations: SuggestionCitation[];
  evidence: SuggestionEvidence[];
  suggestion: {
    conclusion: boolean | null;
    missingInformation: string[];
    recommendedActions: string[];
  };
  generatedAt: number;
}

function parseJsonObject(value: string | null | undefined): Record<string, unknown> | undefined {
  if (!value) return undefined;
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function rowToLog(row: any): ReasoningLogWithProvenance {
  const log: ReasoningLogWithProvenance = {
    id: row.id,
    timestamp: row.timestamp,
    targetArticleId: row.target_article_id,
    targetArticleContent: row.target_article_content,
    modelUsed: row.model_used,
    matchedArticles: row.matched_articles ? JSON.parse(row.matched_articles) : [],
    conclusion: row.conclusion,
    confidence: row.confidence,
    logicChain: row.logic_chain ? JSON.parse(row.logic_chain) : [],
    requiresManualReview: row.requires_manual_review === 1,
    userAction: row.user_action,
    overrideValue: row.override_value === 1 ? true : row.override_value === 0 ? false : undefined,
    overrideReason: row.override_reason,
  };
  const provenance = parseJsonObject(row.provenance_json);
  if (provenance) log.provenance = provenance;
  return log;
}

function validateMatchedArticleIds(log: ReasoningLog): void {
  if (log.userAction !== null && log.userAction !== undefined) {
    throw new Error('新推理日志只能以待人工处理状态创建，采纳需调用原子采纳接口');
  }
  const claimedAdoption = (log as ReasoningLogWithProvenance).provenance?.userAdoption;
  if (claimedAdoption !== undefined && claimedAdoption !== null) {
    throw new Error('新推理日志不能伪造人工处理审计记录');
  }
  for (const match of log.matchedArticles || []) {
    if (typeof match.articleId !== 'string' || !match.articleId.trim()) {
      throw new Error('推理日志不能使用空条款 ID 作为引用');
    }
  }
}

function logValues(log: ReasoningLogWithProvenance): unknown[] {
  return [
    log.id, log.timestamp, log.targetArticleId, log.targetArticleContent,
    log.modelUsed, JSON.stringify(log.matchedArticles), log.conclusion,
    log.confidence, JSON.stringify(log.logicChain),
    log.requiresManualReview ? 1 : 0, log.userAction ?? null,
    log.overrideValue === true ? 1 : log.overrideValue === false ? 0 : null,
    log.overrideReason || null,
    log.provenance ? JSON.stringify(log.provenance) : null,
  ];
}

export function insertReasoningLog(log: ReasoningLogWithProvenance): void {
  validateMatchedArticleIds(log);
  getDB().prepare(`
    INSERT INTO reasoning_logs (
      id, timestamp, target_article_id, target_article_content, model_used,
      matched_articles, conclusion, confidence, logic_chain,
      requires_manual_review, user_action, override_value, override_reason, provenance_json
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(...logValues(log));
}

/** Idempotent persistence path for retries that reuse the same reasoning id. */
export function saveReasoningLog(log: ReasoningLogWithProvenance): void {
  validateMatchedArticleIds(log);
  const db = getDB();
  const transaction = db.transaction(() => {
    const existing = db.prepare('SELECT target_article_id, user_action FROM reasoning_logs WHERE id = ?').get(log.id) as any;
    if (existing) {
      if (existing.user_action !== null && existing.user_action !== undefined) {
        throw new Error('已处理的推理日志不能被重试保存覆盖');
      }
      if (existing.target_article_id !== log.targetArticleId) {
        throw new Error('同一推理日志 ID 不得更换目标条款');
      }
      db.prepare(`
        UPDATE reasoning_logs SET
          timestamp = ?, target_article_content = ?, model_used = ?,
          matched_articles = ?, conclusion = ?, confidence = ?, logic_chain = ?,
          requires_manual_review = ?, override_value = ?, override_reason = ?, provenance_json = ?
        WHERE id = ? AND target_article_id = ? AND user_action IS NULL
      `).run(
        log.timestamp, log.targetArticleContent, log.modelUsed,
        JSON.stringify(log.matchedArticles), log.conclusion, log.confidence,
        JSON.stringify(log.logicChain), log.requiresManualReview ? 1 : 0,
        log.overrideValue === true ? 1 : log.overrideValue === false ? 0 : null,
        log.overrideReason || null, log.provenance ? JSON.stringify(log.provenance) : null,
        log.id, log.targetArticleId,
      );
      return;
    }
    db.prepare(`
      INSERT INTO reasoning_logs (
        id, timestamp, target_article_id, target_article_content, model_used,
        matched_articles, conclusion, confidence, logic_chain,
        requires_manual_review, user_action, override_value, override_reason, provenance_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(...logValues(log));
  });
  transaction();
}

export function getReasoningLogById(logId: string): ReasoningLogWithProvenance | null {
  const row = getDB().prepare('SELECT * FROM reasoning_logs WHERE id = ?').get(logId) as any;
  return row ? rowToLog(row) : null;
}

export function getReasoningLogsByArticle(articleId: string): ReasoningLogWithProvenance[] {
  const rows = getDB().prepare('SELECT * FROM reasoning_logs WHERE target_article_id = ? ORDER BY timestamp DESC').all(articleId);
  return rows.map(rowToLog);
}

export function getAllReasoningLogs(limit = 100): ReasoningLogWithProvenance[] {
  const rows = getDB().prepare('SELECT * FROM reasoning_logs ORDER BY timestamp DESC LIMIT ?').all(limit);
  return rows.map(rowToLog);
}

export function updateReasoningLogAction(
  logId: string,
  action: 'accepted' | 'overridden' | 'skipped',
  overrideValue?: boolean,
  overrideReason?: string
): void {
  if (action === 'accepted') throw new Error('推理建议采纳必须调用原子采纳接口');
  const db = getDB();
  const existing = db.prepare('SELECT provenance_json FROM reasoning_logs WHERE id = ?').get(logId) as any;
  const provenance = parseJsonObject(existing?.provenance_json) || {};
  provenance.userAdoption = {
    action,
    overrideValue: overrideValue ?? null,
    overrideReason: overrideReason || null,
    updatedAt: Date.now(),
  };
  db.prepare(`
    UPDATE reasoning_logs SET
      user_action = ?, override_value = ?, override_reason = ?, provenance_json = ?
    WHERE id = ?
  `).run(
    action,
    overrideValue === true ? 1 : overrideValue === false ? 0 : null,
    overrideReason || null,
    JSON.stringify(provenance),
    logId
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function requiredText(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`推理建议缺少有效的${label}`);
  return value;
}

function validateSuggestionProvenance(value: unknown): SuggestionProvenance {
  if (!isRecord(value) || value.version !== 1) throw new Error('该推理日志没有可采纳的结构化来源记录');
  requiredText(value.promptVersion, 'promptVersion');
  requiredText(value.modelId, 'modelId');
  if (value.modelUsed !== 'local' && value.modelUsed !== 'api') throw new Error('推理建议 modelUsed 无效');

  const target = value.target;
  if (!isRecord(target)) throw new Error('推理建议缺少目标快照');
  requiredText(target.articleId, 'target.articleId');
  requiredText(target.contentHash, 'target.contentHash');
  if (typeof target.content !== 'string') throw new Error('推理建议缺少目标条款快照内容');

  if (!Array.isArray(value.citations) || value.citations.length === 0 || value.citations.length > 500) {
    throw new Error('推理建议必须包含有效条款引用');
  }
  for (const citation of value.citations) {
    if (!isRecord(citation)) throw new Error('推理建议条款引用格式无效');
    requiredText(citation.articleId, 'citation.articleId');
    requiredText(citation.contentHash, 'citation.contentHash');
    if (citation.assessmentStatus !== 'compliant' && citation.assessmentStatus !== 'non_compliant') {
      throw new Error('推理建议引用必须包含最终评价状态快照');
    }
    if (typeof citation.content !== 'string') throw new Error('推理建议引用缺少正文快照');
    if (citation.similarity !== undefined
      && (typeof citation.similarity !== 'number' || !Number.isFinite(citation.similarity)
        || citation.similarity < 0 || citation.similarity > 100)) {
      throw new Error('推理建议引用相似度无效');
    }
  }

  if (!Array.isArray(value.evidence) || value.evidence.length === 0 || value.evidence.length > 500) {
    throw new Error('推理建议必须包含当前企业证据');
  }
  for (const evidence of value.evidence) {
    if (!isRecord(evidence)) throw new Error('推理建议证据格式无效');
    requiredText(evidence.id, 'evidence.id');
    requiredText(evidence.articleId, 'evidence.articleId');
    if (typeof evidence.note !== 'string' || !evidence.note.trim() || evidence.note.length > 4000
      || evidence.noteSource !== 'manual-attachment-note') {
      throw new Error('推理建议证据必须包含非空人工事实备注快照');
    }
    if (typeof evidence.sha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(evidence.sha256)) {
      throw new Error('推理建议证据哈希无效');
    }
  }

  const suggestion = value.suggestion;
  if (!isRecord(suggestion) || (suggestion.conclusion !== true && suggestion.conclusion !== false)) {
    throw new Error('只有明确的合规或不合规建议可以采纳');
  }
  if (!Array.isArray(suggestion.missingInformation)
    || !suggestion.missingInformation.every(item => typeof item === 'string' && item.length <= 10_000)
    || suggestion.missingInformation.length > 500) {
    throw new Error('推理建议缺失信息列表无效');
  }
  if (!Array.isArray(suggestion.recommendedActions)
    || !suggestion.recommendedActions.every(item => typeof item === 'string' && item.length <= 10_000)
    || suggestion.recommendedActions.length > 500) {
    throw new Error('推理建议措施列表无效');
  }
  if (typeof value.generatedAt !== 'number' || !Number.isSafeInteger(value.generatedAt) || value.generatedAt < 0) {
    throw new Error('推理建议生成时间无效');
  }
  return value as unknown as SuggestionProvenance;
}

function activeCompanyId(): string {
  const profiles = getDB().prepare('SELECT id, metadata FROM companies').all() as Array<{ id: string; metadata: string | null }>;
  const active = profiles.filter(profile => {
    const metadata = parseJsonObject(profile.metadata);
    return metadata?.legacyPlaceholder !== true;
  });
  if (active.length !== 1) throw new Error('当前数据库没有唯一的已确认企业资料，拒绝采纳推理建议');
  return active[0].id;
}

function verifiedEvidencePath(storageName: unknown): string {
  if (typeof storageName !== 'string') throw new Error('证据附件存储索引无效');
  const extension = path.extname(storageName);
  if (path.basename(storageName) !== storageName
    || !UUID_PATTERN.test(storageName.slice(0, -extension.length))
    || !/^\.[a-z0-9]{1,10}$/i.test(extension)) {
    throw new Error('证据附件存储索引无效');
  }
  const root = getDBPath();
  if (!root) throw new Error('企业数据库尚未就绪');
  const rootReal = fs.realpathSync(root);
  const evidenceDir = path.resolve(rootReal, 'evidence');
  if (!fs.existsSync(evidenceDir)) throw new Error('证据附件文件不存在');
  const dirStat = fs.lstatSync(evidenceDir);
  if (!dirStat.isDirectory() || dirStat.isSymbolicLink()) throw new Error('证据附件目录无效');
  const evidenceReal = fs.realpathSync(evidenceDir);
  const relativeDirectory = path.relative(rootReal, evidenceReal);
  if (!relativeDirectory || relativeDirectory.startsWith('..') || path.isAbsolute(relativeDirectory)) {
    throw new Error('证据附件目录超出当前企业数据目录');
  }
  const filePath = path.resolve(evidenceReal, storageName);
  const relativeFile = path.relative(evidenceReal, filePath);
  if (!relativeFile || relativeFile.startsWith('..') || path.isAbsolute(relativeFile)) {
    throw new Error('证据附件路径无效');
  }
  const stat = fs.lstatSync(filePath);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_EVIDENCE_BYTES) {
    throw new Error('证据附件文件类型或大小无效');
  }
  return filePath;
}

/**
 * Adopt a structured suggestion in one SQLite transaction. Stale sources,
 * invalid evidence, and legacy unstructured logs fail before any row changes.
 */
export function adoptReasoningSuggestion(logId: string) {
  if (typeof logId !== 'string' || !UUID_PATTERN.test(logId)) throw new Error('推理日志 ID 无效');
  const db = getDB();
  const transaction = db.transaction(() => {
    const row = db.prepare('SELECT * FROM reasoning_logs WHERE id = ?').get(logId) as any;
    if (!row) throw new Error('推理日志不存在');
    if (row.user_action === 'accepted') {
      const existing = db.prepare('SELECT regulation_file_id FROM articles WHERE id = ?').get(row.target_article_id) as any;
      if (!existing) throw new Error('推理建议目标条款已不存在');
      const article = getArticleById(row.target_article_id);
      if (!article) throw new Error('推理建议目标条款已不存在');
      return article;
    }
    if (row.user_action !== null && row.user_action !== undefined) throw new Error('该推理日志已被处理，不能重复采纳');

    const provenance = validateSuggestionProvenance(parseJsonObject(row.provenance_json));
    if (row.model_used !== provenance.modelUsed) throw new Error('推理日志模型与来源记录不一致');
    const companyId = activeCompanyId();
    const target = db.prepare(`
      SELECT a.*, r.regulation_name
      FROM articles a JOIN regulation_files r ON r.id = a.regulation_file_id
      WHERE a.id = ?
    `).get(row.target_article_id) as any;
    if (!target) throw new Error('推理建议目标条款不存在');
    if (provenance.target.articleId !== target.id
      || provenance.target.contentHash !== crypto.createHash('sha256').update(String(target.content || ''), 'utf8').digest('hex')
      || provenance.target.content !== target.content
      || row.target_article_content !== target.content) {
      throw new Error('目标条款已变化，推理建议已过期');
    }

    const citationRows: any[] = [];
    const findCitation = db.prepare(`
      SELECT a.id, a.content, a.content_hash, a.article_number, a.assessment_status,
        a.judgment_method, a.is_compliant, r.regulation_name
      FROM articles a JOIN regulation_files r ON r.id = a.regulation_file_id
      WHERE a.id = ?
    `);
    for (const citation of provenance.citations) {
      const cited = findCitation.get(citation.articleId) as any;
      const currentContentHash = cited
        ? crypto.createHash('sha256').update(String(cited.content || ''), 'utf8').digest('hex')
        : '';
      if (!cited || currentContentHash !== citation.contentHash
        || citation.content !== cited.content) {
        throw new Error('引用条款已变化或不属于当前企业数据库');
      }
      const currentStatus = getAssessmentStatus({
        assessment_status: cited.assessment_status,
        judgment_method: cited.judgment_method,
        is_compliant: cited.is_compliant,
      });
      if (currentStatus !== citation.assessmentStatus) throw new Error('引用条款评价状态已变化，推理建议已过期');
      citationRows.push({ ...cited, citation });
    }

    const findEvidence = db.prepare(`
      SELECT * FROM article_evidence WHERE id = ? AND company_id = ? AND article_id = ?
    `);
    for (const evidence of provenance.evidence) {
      if (evidence.articleId !== target.id) throw new Error('证据附件未关联到目标条款');
      const evidenceRow = findEvidence.get(evidence.id, companyId, evidence.articleId) as any;
      if (!evidenceRow || evidenceRow.sha256 !== evidence.sha256) {
        throw new Error('证据附件已变化或不属于当前企业');
      }
      if (evidenceRow.note !== evidence.note || !String(evidenceRow.note || '').trim()) {
        throw new Error('企业证据人工备注已变化或为空，推理建议已过期');
      }
      const filePath = verifiedEvidencePath(evidenceRow.storage_name);
      const bytes = fs.readFileSync(filePath);
      if (bytes.byteLength !== evidenceRow.byte_size || bytes.byteLength > MAX_EVIDENCE_BYTES
        || crypto.createHash('sha256').update(bytes).digest('hex') !== evidence.sha256) {
        throw new Error('证据附件文件大小或哈希校验失败');
      }
    }

    const primaryCitation = citationRows[0];
    const conclusion = provenance.suggestion.conclusion;
    const now = Date.now();
    const confidence = row.confidence === null || row.confidence === undefined
      ? null : Number(row.confidence);
    if (confidence !== null && (!Number.isFinite(confidence) || confidence < 0 || confidence > 100)) {
      throw new Error('推理日志置信度无效');
    }
    let matchedArticles: unknown[] = [];
    try {
      const parsed = JSON.parse(row.matched_articles || '[]');
      if (Array.isArray(parsed)) matchedArticles = parsed;
    } catch { /* legacy/malformed snapshots are not authoritative */ }
    const matchedCitation = matchedArticles.find((match: any) => match?.articleId === primaryCitation.id) as any;
    const candidateSimilarity = primaryCitation.citation.similarity ?? matchedCitation?.similarity;
    const similarity = typeof candidateSimilarity === 'number' && Number.isFinite(candidateSimilarity)
      && candidateSimilarity >= 0 && candidateSimilarity <= 100 ? candidateSimilarity : null;
    const logicChain = (() => {
      try {
        const parsed = JSON.parse(row.logic_chain || '[]');
        return Array.isArray(parsed) ? JSON.stringify(parsed) : String(row.logic_chain || '');
      } catch { return String(row.logic_chain || ''); }
    })();
    const articleUpdate = db.prepare(`
      UPDATE articles SET
        is_compliant = ?, assessment_status = ?, judgment_method = 'manual',
        judgment_time = ?, judgment_confidence = NULL,
        reasoning_source_article_id = ?, reasoning_source_regulation_name = ?,
        reasoning_source_article_number = ?, reasoning_similarity = ?,
        reasoning_logic_chain = ?, reasoning_confidence = ?, reasoning_model_used = ?,
        reasoning_timestamp = ?
      WHERE id = ?
    `).run(
      conclusion ? 1 : 0,
      conclusion ? 'compliant' : 'non_compliant',
      now,
      primaryCitation.id,
      primaryCitation.regulation_name,
      primaryCitation.article_number,
      similarity,
      logicChain,
      confidence,
      provenance.modelUsed,
      provenance.generatedAt,
      target.id,
    );
    if (articleUpdate.changes !== 1) throw new Error('更新目标条款失败');

    const audit = {
      ...provenance,
      userAdoption: { action: 'accepted', conclusion, adoptedAt: now },
    };
    const logUpdate = db.prepare(`
      UPDATE reasoning_logs SET user_action = 'accepted', override_value = NULL,
        override_reason = NULL, provenance_json = ? WHERE id = ?
    `).run(JSON.stringify(audit), logId);
    if (logUpdate.changes !== 1) throw new Error('写入推理建议采纳记录失败');
    updateRegulationStats(target.regulation_file_id);
    const article = getArticleById(target.id);
    if (!article) throw new Error('读取更新后的条款失败');
    return article;
  });

  return transaction();
}
