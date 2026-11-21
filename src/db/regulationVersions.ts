import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import type {
  LinkRegulationVersionsInput,
  RegulationVersionArticle,
  RegulationVersionChange,
  RegulationVersionChangeDetail,
  RegulationVersionComparison,
  RegulationVersionComparisonDetail,
  RegulationVersionFile,
  RegulationVersionImpact,
  RegulationVersionMetadata,
  RegulationVersionOverview,
  SetRegulationVersionReviewInput,
  UpdateRegulationVersionMetadataInput,
} from '../contracts/regulationVersions';
import { getDB } from './database';

type VersionRow = Omit<RegulationVersionMetadata, 'isLatest'> & { isLatest: 0 | 1 };
type FileRow = Omit<RegulationVersionFile, 'version'> & Partial<VersionRow>;
type ChangeRow = RegulationVersionChange & {
  beforeJson: string;
  afterJson: string;
  impactsJson: string;
};

export class RegulationVersionError extends Error {
  constructor(readonly code: 'INVALID_PARAMS' | 'FILE_NOT_FOUND', message: string) {
    super(message);
  }
}

const versionFields = `
  member.series_id AS seriesId, member.sequence, member.label,
  member.legal_status AS legalStatus, member.expires_on AS expiresOn,
  member.document_number AS documentNumber, member.jurisdiction,
  NOT EXISTS (
    SELECT 1 FROM regulation_version_members later
    WHERE later.series_id = member.series_id AND later.sequence > member.sequence
  ) AS isLatest
`;
const comparisonFields = `
  comp.id, comp.older_file_id AS olderFileId, comp.newer_file_id AS newerFileId,
  comp.unchanged_count AS unchangedCount, comp.created_at AS createdAt,
  (SELECT COUNT(*) FROM regulation_version_changes WHERE comparison_id = comp.id) AS changeCount,
  (SELECT COUNT(*) FROM regulation_version_changes
   WHERE comparison_id = comp.id AND review_status = 'pending') AS pendingCount
`;
const changeFields = `
  id, number AS articleNumber, kind, review_status AS status, review_note AS note,
  reviewed_at AS reviewedAt, impact_count AS impactCount
`;

function versionFromRow(row: VersionRow): RegulationVersionMetadata {
  return {
    seriesId: row.seriesId, sequence: row.sequence, label: row.label, legalStatus: row.legalStatus,
    expiresOn: row.expiresOn ?? undefined, documentNumber: row.documentNumber ?? undefined,
    jurisdiction: row.jurisdiction ?? undefined, isLatest: row.isLatest === 1,
  };
}

export function getRegulationVersionMetadata(fileId: string): RegulationVersionMetadata | undefined {
  const row = getDB().prepare(`
    SELECT ${versionFields}
    FROM regulation_version_members member WHERE member.file_id = ?
  `).get(fileId) as VersionRow | undefined;
  return row && versionFromRow(row);
}

export function getRegulationVersionOverview(): RegulationVersionOverview {
  const db = getDB();
  const rows = db.prepare(`
    SELECT file.id, file.regulation_name AS title, file.file_name AS fileName,
      file.publish_org AS publishOrg, file.publish_date AS publishDate,
      file.effective_date AS effectiveDate, file.source_url AS sourceUrl, ${versionFields}
    FROM regulation_files file
    LEFT JOIN regulation_version_members member ON member.file_id = file.id
    ORDER BY file.upload_time DESC, file.id
  `).all() as FileRow[];
  const files = rows.map((row): RegulationVersionFile => ({
    id: row.id, title: row.title, fileName: row.fileName,
    publishOrg: row.publishOrg ?? undefined, publishDate: row.publishDate ?? undefined,
    effectiveDate: row.effectiveDate ?? undefined, sourceUrl: row.sourceUrl ?? undefined,
    version: row.seriesId ? versionFromRow(row as VersionRow) : undefined,
  }));
  const comparisons = db.prepare(`
    SELECT ${comparisonFields} FROM regulation_version_comparisons comp
    ORDER BY comp.created_at DESC, comp.rowid DESC
  `).all() as RegulationVersionComparison[];
  return { files, comparisons };
}

function getComparison(id: string): RegulationVersionComparison {
  const comparison = getDB().prepare(`
    SELECT ${comparisonFields} FROM regulation_version_comparisons comp WHERE comp.id = ?
  `).get(id) as RegulationVersionComparison | undefined;
  if (!comparison) throw new RegulationVersionError('FILE_NOT_FOUND', '未找到此版本比较');
  return comparison;
}

function normalizeText(value: string): string {
  return value.trim().replace(/\s+/gu, ' ')
    .replace(/(?<=[\p{Script=Han}，。；、：！？（）]) | (?=[\p{Script=Han}，。；、：！？（）])/gu, '');
}

function normalizeNumber(value: string): string {
  // 合并常见的数字宽度和排版空白。保留编号层级、标点和原有编号体系。
  return normalizeText(value)
    .replace(/[０-９（）．]/gu, character => String.fromCharCode(character.charCodeAt(0) - 0xfee0))
    .replace(/^\(\s*([^()]+?)\s*\)$/u, '($1)');
}

function comparableArticleText(value: string): string {
  // 同一标点的全角和半角排版等价，保留标点本身和正文用字。
  return normalizeText(value.replace(/[,:;!?()]/g, character => String.fromCharCode(character.charCodeAt(0) + 0xfee0)));
}

interface ArticlePair {
  number: string;
  before: RegulationVersionArticle[];
  after: RegulationVersionArticle[];
}

function buildPairs(before: RegulationVersionArticle[], after: RegulationVersionArticle[]): ArticlePair[] {
  const groups = new Map<string, ArticlePair>();
  for (const [side, articles] of [['before', before], ['after', after]] as const) {
    for (const article of articles) {
      const key = normalizeNumber(article.number);
      let pair = groups.get(key);
      if (!pair) {
        pair = { number: article.number.trim(), before: [], after: [] };
        groups.set(key, pair);
      }
      pair[side].push(article);
    }
  }
  return [...groups.values()];
}

function classifyPair(pair: ArticlePair): RegulationVersionChange['kind'] | 'unchanged' {
  const { before, after } = pair;
  if (!pair.number || before.length > 1 || after.length > 1) return 'ambiguous';
  if (!before.length) return 'added';
  if (!after.length) return 'removed';
  return comparableArticleText(before[0].title) === comparableArticleText(after[0].title)
    && comparableArticleText(before[0].content) === comparableArticleText(after[0].content)
    ? 'unchanged' : 'changed';
}

function listArticles(db: Database.Database, fileId: string): RegulationVersionArticle[] {
  return db.prepare(`
    SELECT id AS articleId, regulation_file_id AS fileId, article_number AS number,
      COALESCE(title, '') AS title, content, assessment_status AS assessmentStatus
    FROM articles WHERE regulation_file_id = ? ORDER BY rowid
  `).all(fileId) as RegulationVersionArticle[];
}

function impactsForArticles(db: Database.Database, articles: RegulationVersionArticle[]) {
  const impacts = new Map<string, RegulationVersionImpact[]>();
  if (!articles.length) return impacts;

  // 既有历史字段可能包含无效 JSON。只读取明确的 articleId，绕过损坏的记录。
  const rows = db.prepare(`
    WITH source_articles AS (
      SELECT CAST(value AS TEXT) AS id FROM json_each(?)
    ),
    references_found(kind, entityId, title, articleId) AS (
      SELECT 'reasoning', log.id,
        COALESCE(NULLIF(subject.title, ''), subject.article_number, '条款推理记录'),
        log.target_article_id
      FROM reasoning_logs log LEFT JOIN articles subject ON subject.id = log.target_article_id
      JOIN source_articles source ON source.id = log.target_article_id
      UNION ALL
      SELECT 'reasoning', log.id,
        COALESCE(NULLIF(subject.title, ''), subject.article_number, '条款推理记录'), source.id
      FROM reasoning_logs log LEFT JOIN articles subject ON subject.id = log.target_article_id
      JOIN json_each(CASE WHEN json_valid(log.matched_articles) THEN log.matched_articles END) citation
      JOIN source_articles source
        ON source.id = CASE WHEN citation.type = 'object' THEN json_extract(citation.value, '$.articleId') END
      UNION ALL
      SELECT 'risk', CAST(risk.id AS TEXT), risk.hazard_source, source.id
      FROM risk_candidate_adoptions adoption
      JOIN dp_risk_items risk ON risk.id = adoption.risk_id AND risk.company_id = adoption.company_id
      JOIN json_each(CASE WHEN json_valid(adoption.citations_json) THEN adoption.citations_json END) citation
      JOIN source_articles source
        ON source.id = CASE WHEN citation.type = 'object' THEN json_extract(citation.value, '$.articleId') END
      UNION ALL
      SELECT CASE adoption.kind WHEN 'control' THEN 'measure' ELSE 'inspection' END,
        CAST(adoption.item_id AS TEXT), COALESCE(measure.content, inspection.content), source.id
      FROM risk_followup_adoptions adoption
      JOIN dp_risk_items risk ON risk.id = adoption.risk_id AND risk.company_id = adoption.company_id
      LEFT JOIN dp_control_measures measure ON adoption.kind = 'control'
        AND measure.id = adoption.item_id AND measure.risk_item_id = risk.id
      LEFT JOIN dp_inspection_items inspection ON adoption.kind = 'inspection'
        AND inspection.id = adoption.item_id AND inspection.risk_item_id = risk.id
      JOIN json_each(CASE WHEN json_valid(adoption.citations_json) THEN adoption.citations_json END) citation
      JOIN source_articles source
        ON source.id = CASE WHEN citation.type = 'object' THEN json_extract(citation.value, '$.articleId') END
      WHERE measure.id IS NOT NULL OR inspection.id IS NOT NULL
      UNION ALL
      SELECT 'training', job.id,
        COALESCE(NULLIF(CASE WHEN json_valid(job.input) THEN json_extract(job.input, '$.topic') END, ''), '安全培训任务'),
        source.id
      FROM st_training_jobs job
      JOIN json_each(CASE WHEN json_valid(job.stage2_output) THEN job.stage2_output END, '$.regulations') citation
      JOIN source_articles source
        ON source.id = CASE WHEN citation.type = 'object' THEN json_extract(citation.value, '$.articleId') END
    )
    SELECT DISTINCT kind, entityId, title, articleId
    FROM references_found ORDER BY kind, entityId, articleId
  `).all(JSON.stringify(articles.map(article => article.articleId))) as RegulationVersionImpact[];

  for (const article of articles) {
    impacts.set(article.articleId, article.assessmentStatus === 'unassessed' ? [] : [{
      kind: 'assessment', entityId: article.articleId, articleId: article.articleId,
      title: [article.number, article.title].filter(Boolean).join(' ') || '已评价条款',
    }]);
  }
  for (const impact of rows) impacts.get(impact.articleId)?.push(impact);
  return impacts;
}

export function linkRegulationVersions(input: LinkRegulationVersionsInput): RegulationVersionComparison {
  const { olderFileId, newerFileId } = input;
  if (olderFileId === newerFileId) throw new RegulationVersionError('INVALID_PARAMS', '请选择两份不同的法规');

  const db = getDB();
  return db.transaction(() => {
    const existing = db.prepare(`
      SELECT id FROM regulation_version_comparisons WHERE older_file_id = ? AND newer_file_id = ?
    `).get(olderFileId, newerFileId) as { id: string } | undefined;
    if (existing) return getComparison(existing.id);

    const findFile = db.prepare('SELECT id FROM regulation_files WHERE id = ?');
    if (!findFile.get(olderFileId) || !findFile.get(newerFileId)) {
      throw new RegulationVersionError('FILE_NOT_FOUND', '未找到所选法规');
    }
    const older = getRegulationVersionMetadata(olderFileId);
    if (getRegulationVersionMetadata(newerFileId)) {
      throw new RegulationVersionError('INVALID_PARAMS', '新版已加入版本系列，请选择未关联的法规');
    }
    if (older && !older.isLatest) {
      throw new RegulationVersionError('INVALID_PARAMS', '请选择版本系列中最新的成员作为旧版');
    }

    const seriesId = older?.seriesId ?? randomUUID();
    const sequence = (older?.sequence ?? 1) + 1;
    const addMember = db.prepare(`
      INSERT INTO regulation_version_members(file_id, series_id, sequence, label) VALUES (?, ?, ?, ?)
    `);
    if (!older) addMember.run(olderFileId, seriesId, 1, input.olderLabel || '第 1 版');
    addMember.run(newerFileId, seriesId, sequence, input.newerLabel || `第 ${sequence} 版`);

    const pairs = buildPairs(listArticles(db, olderFileId), listArticles(db, newerFileId))
      .map(pair => ({ ...pair, kind: classifyPair(pair) }));
    const changes = pairs.filter(pair => pair.kind !== 'unchanged');
    const impacts = impactsForArticles(db, changes.flatMap(pair => pair.before));
    const id = randomUUID();
    db.prepare(`
      INSERT INTO regulation_version_comparisons(id, older_file_id, newer_file_id, unchanged_count, created_at)
      VALUES (?, ?, ?, ?, ?)
    `).run(id, olderFileId, newerFileId, pairs.length - changes.length, Date.now());
    const addChange = db.prepare(`
      INSERT INTO regulation_version_changes
        (id, comparison_id, position, number, kind, before_json, after_json, impacts_json, impact_count)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    changes.forEach((pair, position) => {
      const references = pair.before.flatMap(article => impacts.get(article.articleId) ?? []);
      addChange.run(randomUUID(), id, position, pair.number, pair.kind,
        JSON.stringify(pair.before), JSON.stringify(pair.after), JSON.stringify(references), references.length);
    });
    return getComparison(id);
  }).immediate();
}

export function updateRegulationVersionMetadata(input: UpdateRegulationVersionMetadataInput): RegulationVersionMetadata {
  const result = getDB().prepare(`
    UPDATE regulation_version_members
    SET label = ?, legal_status = ?, expires_on = ?, document_number = ?, jurisdiction = ?
    WHERE file_id = ?
  `).run(input.label, input.legalStatus, input.expiresOn || null, input.documentNumber || null,
    input.jurisdiction || null, input.fileId);
  if (!result.changes) throw new RegulationVersionError('FILE_NOT_FOUND', '该法规尚未关联版本');
  return getRegulationVersionMetadata(input.fileId)!;
}

function summarizeChange(row: RegulationVersionChange): RegulationVersionChange {
  return {
    id: row.id, articleNumber: row.articleNumber, kind: row.kind, status: row.status,
    note: row.note, reviewedAt: row.reviewedAt ?? undefined, impactCount: row.impactCount,
  };
}

export function getRegulationVersionComparison(comparisonId: string): RegulationVersionComparisonDetail {
  const comparison = getComparison(comparisonId);
  const rows = getDB().prepare(`
    SELECT ${changeFields} FROM regulation_version_changes WHERE comparison_id = ? ORDER BY position
  `).all(comparisonId) as RegulationVersionChange[];
  return { comparison, changes: rows.map(summarizeChange) };
}

export function getRegulationVersionChange(changeId: string): RegulationVersionChangeDetail {
  const row = getDB().prepare(`
    SELECT ${changeFields}, before_json AS beforeJson, after_json AS afterJson, impacts_json AS impactsJson
    FROM regulation_version_changes WHERE id = ?
  `).get(changeId) as ChangeRow | undefined;
  if (!row) throw new RegulationVersionError('FILE_NOT_FOUND', '未找到此条款变动');
  return {
    change: summarizeChange(row),
    before: JSON.parse(row.beforeJson),
    after: JSON.parse(row.afterJson),
    impacts: JSON.parse(row.impactsJson),
  };
}

export function setRegulationVersionReview(input: SetRegulationVersionReviewInput): RegulationVersionChange {
  const row = getDB().prepare(`
    UPDATE regulation_version_changes SET review_status = ?, review_note = ?, reviewed_at = ?
    WHERE id = ? RETURNING ${changeFields}
  `).get(input.status, input.note, input.status === 'reviewed' ? Date.now() : null, input.changeId) as
    RegulationVersionChange | undefined;
  if (!row) throw new RegulationVersionError('FILE_NOT_FOUND', '未找到此条款变动');
  return summarizeChange(row);
}
