import { getDB } from './database';
import { ReasoningLog } from '../types';

function rowToLog(row: any): ReasoningLog {
  return {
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
}

export function insertReasoningLog(log: ReasoningLog): void {
  const db = getDB();
  db.prepare(`
    INSERT INTO reasoning_logs (
      id, timestamp, target_article_id, target_article_content, model_used,
      matched_articles, conclusion, confidence, logic_chain,
      requires_manual_review, user_action, override_value, override_reason
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    log.id, log.timestamp, log.targetArticleId, log.targetArticleContent,
    log.modelUsed, JSON.stringify(log.matchedArticles), log.conclusion,
    log.confidence, JSON.stringify(log.logicChain),
    log.requiresManualReview ? 1 : 0, log.userAction,
    log.overrideValue === true ? 1 : log.overrideValue === false ? 0 : null,
    log.overrideReason || null
  );
}

export function getReasoningLogsByArticle(articleId: string): ReasoningLog[] {
  const db = getDB();
  const rows = db.prepare('SELECT * FROM reasoning_logs WHERE target_article_id = ? ORDER BY timestamp DESC').all(articleId);
  return rows.map(rowToLog);
}

export function getAllReasoningLogs(limit = 100): ReasoningLog[] {
  const db = getDB();
  const rows = db.prepare('SELECT * FROM reasoning_logs ORDER BY timestamp DESC LIMIT ?').all(limit);
  return rows.map(rowToLog);
}

export function updateReasoningLogAction(
  logId: string,
  action: 'accepted' | 'overridden' | 'skipped',
  overrideValue?: boolean,
  overrideReason?: string
): void {
  const db = getDB();
  db.prepare(`
    UPDATE reasoning_logs SET
      user_action = ?, override_value = ?, override_reason = ?
    WHERE id = ?
  `).run(
    action,
    overrideValue === true ? 1 : overrideValue === false ? 0 : null,
    overrideReason || null,
    logId
  );
}
