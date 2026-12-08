import type { SearchArticlesOptions as DocumentSearchArticlesOptions } from '../contracts/documents';
import { getDB } from './database';
import { RegulationArticle } from '../types';
import { getAssessmentStatus } from '../domain/compliance';
import type { SourceAnchor } from '../contracts/documents';

export interface SearchArticlesOptions extends DocumentSearchArticlesOptions {
  regulationFileIds?: readonly string[];
}

export interface SearchArticleResult {
  article: RegulationArticle;
  regulationName: string;
  regulationFileId: string;
  articleNumber: string;
  title: string | null;
  content: string;
  score?: number;
}

export interface SearchArticlesPage {
  items: SearchArticleResult[];
  total: number;
  page: number;
  limit: number;
  offset: number;
  hasMore: boolean;
}

let ftsConnection: any = null;
let ftsAvailable = false;

function hasTable(db: any, name: string): boolean {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);
}

function ensureFtsTable(db: any): boolean {
  if (ftsConnection !== db) {
    ftsConnection = db;
    ftsAvailable = false;
  }
  // sqlite_master reflects rollback as well as commit; cached JS state does not.
  if (ftsAvailable && hasTable(db, 'articles_fts') && db.prepare(`
    SELECT count(*) AS n FROM sqlite_master WHERE type='trigger' AND name IN (
      'c1_articles_search_insert','c1_articles_search_delete',
      'c1_articles_search_update','c1_regulation_search_update')
  `).get().n === 4) return true;
  try {
    if (hasTable(db, 'articles_fts')) {
      const columns = db.prepare('PRAGMA table_info(articles_fts)').all() as any[];
      if (!columns.some(column => column.name === 'regulation_name')) {
        db.exec('DROP TABLE articles_fts');
      }
    }
    db.exec(`
      CREATE VIRTUAL TABLE IF NOT EXISTS articles_fts USING fts5(
        article_id UNINDEXED,
        regulation_name,
        article_number,
        title,
        content
      )
    `);
    db.transaction(() => {
      db.exec(`
        CREATE TRIGGER IF NOT EXISTS c1_articles_search_insert AFTER INSERT ON articles BEGIN
          INSERT INTO articles_fts(article_id,regulation_name,article_number,title,content)
          SELECT new.id,r.regulation_name,new.article_number,COALESCE(new.title,''),new.content FROM regulation_files r WHERE r.id=new.regulation_file_id;
        END;
        CREATE TRIGGER IF NOT EXISTS c1_articles_search_delete AFTER DELETE ON articles BEGIN
          DELETE FROM articles_fts WHERE article_id=old.id;
        END;
        CREATE TRIGGER IF NOT EXISTS c1_articles_search_update AFTER UPDATE OF id,regulation_file_id,article_number,title,content ON articles BEGIN
          DELETE FROM articles_fts WHERE article_id=old.id;
          INSERT INTO articles_fts(article_id,regulation_name,article_number,title,content)
          SELECT new.id,r.regulation_name,new.article_number,COALESCE(new.title,''),new.content FROM regulation_files r WHERE r.id=new.regulation_file_id;
        END;
        CREATE TRIGGER IF NOT EXISTS c1_regulation_search_update AFTER UPDATE OF regulation_name ON regulation_files BEGIN
          UPDATE articles_fts SET regulation_name=new.regulation_name WHERE article_id IN (SELECT id FROM articles WHERE regulation_file_id=new.id);
        END;
        DELETE FROM articles_fts;
        INSERT INTO articles_fts(article_id,regulation_name,article_number,title,content)
        SELECT a.id,r.regulation_name,a.article_number,COALESCE(a.title,''),a.content FROM articles a JOIN regulation_files r ON r.id=a.regulation_file_id;
      `);
    })();
    ftsAvailable = true;
  } catch {
    // Some SQLite builds omit FTS5.  The parameterised LIKE path below is the
    // supported fallback and does not interpret user text as FTS syntax.
    ftsAvailable = false;
  }
  return ftsAvailable;
}

function syncFtsRows(db: any, regulationFileId?: string): void {
  if (!ensureFtsTable(db)) return;
  if (!regulationFileId) {
    // Full reconciliation also removes rows deleted through direct SQL or a
    // cascade, which cannot emit an application-level index callback.
    db.exec('DELETE FROM articles_fts');
  }
  const rows = regulationFileId
    ? db.prepare(`
        SELECT a.id, r.regulation_name, a.article_number, a.title, a.content
        FROM articles a JOIN regulation_files r ON a.regulation_file_id = r.id
        WHERE a.regulation_file_id = ?
      `).all(regulationFileId) as any[]
    : db.prepare(`
        SELECT a.id, r.regulation_name, a.article_number, a.title, a.content
        FROM articles a JOIN regulation_files r ON a.regulation_file_id = r.id
      `).all() as any[];
  const remove = db.prepare('DELETE FROM articles_fts WHERE article_id = ?');
  const insert = db.prepare(`
    INSERT INTO articles_fts (article_id, regulation_name, article_number, title, content)
    VALUES (?, ?, ?, ?, ?)
  `);
  const sync = db.transaction((items: any[]) => {
    for (const row of items) {
      remove.run(row.id);
      insert.run(row.id, row.regulation_name || '', row.article_number || '', row.title || '', row.content || '');
    }
  });
  sync(rows);
}

export function refreshArticleSearchIndex(articleId: string): void {
  const db = getDB();
  if (!ensureFtsTable(db)) return;
  const row = db.prepare(`
    SELECT a.id, r.regulation_name, a.article_number, a.title, a.content
    FROM articles a JOIN regulation_files r ON a.regulation_file_id = r.id
    WHERE a.id = ?
  `).get(articleId) as any;
  db.prepare('DELETE FROM articles_fts WHERE article_id = ?').run(articleId);
  if (row) {
    db.prepare(`
      INSERT INTO articles_fts (article_id, regulation_name, article_number, title, content)
      VALUES (?, ?, ?, ?, ?)
    `).run(row.id, row.regulation_name || '', row.article_number || '', row.title || '', row.content || '');
  }
}

export function refreshSearchIndexForRegulation(regulationFileId: string): void {
  syncFtsRows(getDB(), regulationFileId);
}

export function removeArticlesFromSearchIndex(regulationFileId: string): void {
  const db = getDB();
  if (!ensureFtsTable(db)) return;
  const ids = db.prepare('SELECT id FROM articles WHERE regulation_file_id = ?').all(regulationFileId) as any[];
  const remove = db.prepare('DELETE FROM articles_fts WHERE article_id = ?');
  const transaction = db.transaction((rows: any[]) => {
    for (const row of rows) remove.run(row.id);
  });
  transaction(ids);
}

export function rebuildArticleSearchIndex(): void {
  const db = getDB();
  if (!ensureFtsTable(db)) return;
  db.exec('DELETE FROM articles_fts');
  syncFtsRows(db);
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, ch => `\\${ch}`);
}

function tokenizeFts(value: string): string[] {
  // Keep CJK out of MATCH: unicode61 treats a run of Chinese characters as
  // one token, so a two-character query must use the LIKE fallback to match a
  // longer Chinese sentence safely.
  return (value.match(/[A-Za-z0-9_]+/g) || [])
    .map(token => token.replace(/"/g, ''))
    .filter(Boolean);
}

function rowToArticle(row: any): RegulationArticle {
  const status = getAssessmentStatus({
    assessment_status: row.assessment_status,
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
    isCompliant: status === 'compliant' ? true
      : status === 'non_compliant' ? false
        : status === 'not_applicable' ? 'not_applicable' : null,
    judgmentMethod: row.judgment_method === 'manual' || row.judgment_method === 'auto'
      ? row.judgment_method : 'pending_review',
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
  if (row.source_anchor) {
    try {
      (article as RegulationArticle & { sourceAnchor?: SourceAnchor }).sourceAnchor = JSON.parse(row.source_anchor);
    } catch {
      // An invalid historical anchor is omitted; search results remain usable.
    }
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

// 与 getAssessmentStatus 保持一致；只纳入合规与不合规，显式四态优先。
const ASSESSED_FILTER = ` AND (CASE
  WHEN a.assessment_status IN ('unassessed', 'compliant', 'non_compliant', 'not_applicable')
    THEN a.assessment_status IN ('compliant', 'non_compliant')
  WHEN a.judgment_method = 'not_applicable' THEN 0
  ELSE COALESCE(a.is_compliant IN (0, 1), 0)
END)`;

function searchScope(regulationFileId?: string, regulationFileIds?: readonly string[], assessedOnly = false): { sql: string; params: string[] } {
  return {
    sql: (regulationFileId ? ' AND a.regulation_file_id = ?' : '')
      + (regulationFileIds === undefined ? '' : ' AND a.regulation_file_id IN (SELECT value FROM json_each(?))')
      + (assessedOnly ? ASSESSED_FILTER : ''),
    params: [...(regulationFileId ? [regulationFileId] : []), ...(regulationFileIds === undefined ? [] : [JSON.stringify(regulationFileIds)])],
  };
}

function selectRowsByLike(
  db: any,
  query: string,
  limit: number,
  offset: number,
  regulationFileId?: string,
  regulationFileIds?: readonly string[],
  assessedOnly = false,
): any[] {
  const pattern = `%${escapeLike(query)}%`;
  const scope = searchScope(regulationFileId, regulationFileIds, assessedOnly);
  const params = [pattern, pattern, pattern, pattern, ...scope.params, limit, offset];
  return db.prepare(`
    SELECT a.*, r.regulation_name
    FROM articles a
    JOIN regulation_files r ON a.regulation_file_id = r.id
    WHERE (r.regulation_name LIKE ? ESCAPE '\\'
       OR a.article_number LIKE ? ESCAPE '\\'
       OR COALESCE(a.title, '') LIKE ? ESCAPE '\\'
       OR a.content LIKE ? ESCAPE '\\')
       ${scope.sql}
    ORDER BY a.rowid
    LIMIT ? OFFSET ?
  `).all(...params);
}

function countRowsByLike(db: any, query: string, regulationFileId?: string, regulationFileIds?: readonly string[], assessedOnly = false): number {
  const pattern = `%${escapeLike(query)}%`;
  const scope = searchScope(regulationFileId, regulationFileIds, assessedOnly);
  const params = [pattern, pattern, pattern, pattern, ...scope.params];
  const row = db.prepare(`
    SELECT COUNT(*) AS count
    FROM articles a
    JOIN regulation_files r ON a.regulation_file_id = r.id
    WHERE (r.regulation_name LIKE ? ESCAPE '\\'
       OR a.article_number LIKE ? ESCAPE '\\'
       OR COALESCE(a.title, '') LIKE ? ESCAPE '\\'
       OR a.content LIKE ? ESCAPE '\\')
       ${scope.sql}
  `).get(...params) as any;
  return Number(row?.count || 0);
}

function selectRowsByFts(
  db: any,
  query: string,
  limit: number,
  offset: number,
  regulationFileId?: string,
  regulationFileIds?: readonly string[],
  assessedOnly = false,
): any[] {
  const tokens = tokenizeFts(query);
  if (!tokens.length) return [];
  const match = tokens.map(token => `"${token}"*`).join(' AND ');
  const scope = searchScope(regulationFileId, regulationFileIds, assessedOnly);
  const params = [match, ...scope.params, limit, offset];
  try {
    return db.prepare(`
      SELECT a.*, r.regulation_name, bm25(articles_fts) AS score
      FROM articles_fts
      JOIN articles a ON a.id = articles_fts.article_id
      JOIN regulation_files r ON a.regulation_file_id = r.id
      WHERE articles_fts MATCH ?
        ${scope.sql}
      ORDER BY score, a.rowid
      LIMIT ? OFFSET ?
    `).all(...params);
  } catch {
    return [];
  }
}

function countRowsByFts(db: any, query: string, regulationFileId?: string, regulationFileIds?: readonly string[], assessedOnly = false): number {
  const tokens = tokenizeFts(query);
  if (!tokens.length) return 0;
  const match = tokens.map(token => `"${token}"*`).join(' AND ');
  const scope = searchScope(regulationFileId, regulationFileIds, assessedOnly);
  try {
    const row = db.prepare(`
      SELECT COUNT(*) AS count
      FROM articles_fts
      JOIN articles a ON a.id = articles_fts.article_id
      WHERE articles_fts MATCH ? ${scope.sql}
    `).get(match, ...scope.params) as any;
    return Number(row?.count || 0);
  } catch {
    return 0;
  }
}

function makeResult(rows: any[]): SearchArticleResult[] {
  return rows.map(row => ({
    article: rowToArticle(row),
    regulationName: row.regulation_name,
    regulationFileId: row.regulation_file_id,
    articleNumber: row.article_number,
    title: row.title,
    content: row.content,
    ...(row.score === undefined ? {} : { score: row.score }),
  }));
}

const GRAVITY_SNIPPET_LENGTH = 120;

function clipLikeHighlightSnippet(content: string): string {
  return content.length > GRAVITY_SNIPPET_LENGTH
    ? content.substring(0, GRAVITY_SNIPPET_LENGTH) + '...'
    : content;
}

function withoutGravityBulkText(row: any, content: string): any {
  const projected = { ...row, content };
  delete projected.notes;
  delete projected.non_compliance_description;
  delete projected.non_compliance_remediation_plan;
  delete projected.non_compliance_responsible_person;
  delete projected.non_compliance_deadline;
  delete projected.reasoning_logic_chain;
  return projected;
}

export function searchArticles(query: string, options: SearchArticlesOptions = {}): SearchArticlesPage {
  const db = getDB();
  const requestedLimit = Number.isFinite(options.limit) ? Number(options.limit) : 50;
  const limit = Math.max(1, Math.min(200, Math.floor(requestedLimit)));
  const page = Math.max(1, Math.floor(Number(options.page) || 1));
  const offset = options.offset === undefined
    ? (page - 1) * limit
    : Math.max(0, Math.floor(Number(options.offset) || 0));
  const effectivePage = options.offset === undefined ? page : Math.floor(offset / limit) + 1;
  const normalizedQuery = String(query || '').trim();

  if (options.gravitySnippet === 120) {
    ensureFtsTable(db);
    // 候选集必须与下面的默认检索相同：英文走 FTS，含汉字或 FTS 无命中时才用 LIKE。
    // 只换成 LIKE 会把 FTS 前 200 名之外的子串也算进来。
    const hasCjkOrPunctuation = /[^A-Za-z0-9_\s]/u.test(normalizedQuery);
    const useLike = !normalizedQuery || hasCjkOrPunctuation || !ftsAvailable;
    let rows = useLike
      ? selectRowsByLike(db, normalizedQuery, limit, offset, options.regulationFileId, options.regulationFileIds, options.assessedOnly)
      : selectRowsByFts(db, normalizedQuery, limit, offset, options.regulationFileId, options.regulationFileIds, options.assessedOnly);
    if (!useLike && rows.length === 0 && (offset === 0 || countRowsByFts(db, normalizedQuery, options.regulationFileId, options.regulationFileIds, options.assessedOnly) === 0)) {
      rows = selectRowsByLike(db, normalizedQuery, limit, offset, options.regulationFileId, options.regulationFileIds, options.assessedOnly);
    }
    // 与原先 renderer 的 content.includes(原词) 一致。LIKE 和 FTS 对英文不区分大小写，不能代替这次判断。
    const needle = String(query ?? '');
    const matched: any[] = [];
    for (const row of rows) {
      const content = typeof row.content === 'string' ? row.content : '';
      if (!content.includes(needle)) continue;
      matched.push(withoutGravityBulkText(row, clipLikeHighlightSnippet(content)));
    }
    const items = makeResult(matched);
    return {
      items,
      total: items.length,
      page: effectivePage,
      limit,
      offset,
      hasMore: rows.length >= limit,
    };
  }

  ensureFtsTable(db);

  let rows: any[];
  let total: number;
  const hasCjkOrPunctuation = /[^A-Za-z0-9_\s]/u.test(normalizedQuery);
  if (!normalizedQuery || hasCjkOrPunctuation || !ftsAvailable) {
    rows = selectRowsByLike(db, normalizedQuery, limit, offset, options.regulationFileId, options.regulationFileIds, options.assessedOnly);
    total = countRowsByLike(db, normalizedQuery, options.regulationFileId, options.regulationFileIds, options.assessedOnly);
  } else {
    rows = selectRowsByFts(db, normalizedQuery, limit, offset, options.regulationFileId, options.regulationFileIds, options.assessedOnly);
    total = countRowsByFts(db, normalizedQuery, options.regulationFileId, options.regulationFileIds, options.assessedOnly);
    if (total === 0) {
      rows = selectRowsByLike(db, normalizedQuery, limit, offset, options.regulationFileId, options.regulationFileIds, options.assessedOnly);
      total = countRowsByLike(db, normalizedQuery, options.regulationFileId, options.regulationFileIds, options.assessedOnly);
    }
  }

  const items = makeResult(rows);
  return {
    items,
    total,
    page: effectivePage,
    limit,
    offset,
    hasMore: offset + items.length < total,
  };
}
