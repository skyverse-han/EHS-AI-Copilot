import crypto from 'node:crypto';
import { getDB } from '../db/database';
import { getArticlesByRegulationId } from '../db/articles';
import { getAllRegulationFiles } from '../db/regulationFiles';
import { getRegulationVersionMetadata } from '../db/regulationVersions';
import { LEGAL_STATUS_LABELS } from '../contracts/regulationVersions';
import type { RegulationScopeInput, RegulationScopeSnapshot } from '../contracts/regulationScope';
import { resolveRegulationScope } from '../db/regulationScope';
import { getReasoningLogsByArticle } from '../db/reasoningLogs';
import { calculateComplianceStats, getAssessmentStatus } from '../domain/compliance';
import { groundedProvenanceSchema, type GroundingReportContext, type GroundingReportEvidence, type GroundingReportSuggestion } from '../contracts/grounding';
import type { EnterpriseInfo, RegulationArticle, RegulationFile } from '../types';
import { generateEnterpriseReport, generateSingleRegulationReport } from '../templates/reportGenerator';

export type ComplianceReportType = 'single' | 'enterprise';

export interface BuildComplianceReportSnapshotInput {
  companyId: string;
  type: ComplianceReportType;
  regulationFileId?: string;
  fileIds?: string[];
  regulationScope?: RegulationScopeInput;
  enterpriseInfo: EnterpriseInfo;
}

export interface ComplianceReportSnapshot {
  type: ComplianceReportType;
  title: string;
  content: string;
  files: RegulationFile[];
  articles: RegulationArticle[];
  context: GroundingReportContext;
}

export interface BuildComplianceExportSnapshotInput {
  companyId: string;
  fileIds?: string[];
}

export interface ComplianceExportSnapshot {
  files: RegulationFile[];
  articles: RegulationArticle[];
  articlesByFileId: Record<string, RegulationArticle[]>;
  context: GroundingReportContext;
}

/** Builds report inputs from one active company DB snapshot; never reads attachment bytes. */
export function buildComplianceReportSnapshot(input: BuildComplianceReportSnapshotInput): ComplianceReportSnapshot {
  return inCompanySnapshot(input.companyId, () => {
    const scope = input.regulationScope === undefined ? undefined : resolveRegulationScope(input.regulationScope);
    const scopedIds = scope?.files.map(file => file.fileId);
    if (scopedIds && (input.type === 'single'
      ? scopedIds.length !== 1 || scopedIds[0] !== input.regulationFileId
      : scopedIds.some(id => input.fileIds && !input.fileIds.includes(id)))) {
      throw new ReportServiceError('INVALID_PARAMS', '确认的法规依据超出本次报告范围');
    }
    const { files, articlesByFileId, articles } = collectRegulations(scopedIds ?? input.fileIds,
      input.regulationFileId, scope !== undefined);
    const appendix = scope ? renderScopeAppendix(scope, articles) : renderVersionAppendix(files);
    const context = collectGroundingContext(input.companyId, files, articles);
    const remediations = collectLinkedRemediations(input.companyId, articles);
    if (input.type === 'single') {
      const file = files.find(item => item.id === input.regulationFileId);
      if (!file) throw new ReportServiceError('FILE_NOT_FOUND', '法规文件不存在');
      return {
        type: 'single',
        title: `合规报告 - ${file.regulationName}`,
        content: generateSingleRegulationReport(file, articlesByFileId[file.id] || [], input.enterpriseInfo, context, remediations) + appendix,
        files,
        articles,
        context,
      };
    }
    return {
      type: 'enterprise',
      title: `企业整体合规报告 - ${input.enterpriseInfo.name || '当前企业'}`,
      content: generateEnterpriseReport(files, articles, input.enterpriseInfo, context, remediations) + appendix,
      files,
      articles,
      context,
    };
  });
}

function collectLinkedRemediations(companyId: string, articles: RegulationArticle[]) {
  const result: Record<string, Array<{ id: string; title: string; status: string }>> = Object.create(null);
  const ids = articles.filter(article => getAssessmentStatus(article) === 'non_compliant').map(article => article.id);
  if (ids.length === 0) return result;
  const orders = getDB().prepare(`
    SELECT order_row.id, order_row.source_id AS articleId, order_row.status,
      CASE WHEN json_valid(order_row.payload) THEN json_extract(order_row.payload, '$.title') END AS title
    FROM remediation_orders order_row
    JOIN json_each(?) source ON source.value = order_row.source_id
    WHERE order_row.company_id = ? AND order_row.source_kind = 'article'
    ORDER BY order_row.updated_at DESC, order_row.id
  `).all(JSON.stringify(ids), companyId) as Array<{ id: string; articleId: string; status: string; title: unknown }>;
  for (const { id, articleId, status, title } of orders) {
    (result[articleId] ??= []).push({ id, status, title: typeof title === 'string' ? title : id });
  }
  return result;
}

function markdownCell(value?: string): string {
  return String(value || '—').replace(/\s+/g, ' ').replace(/[&<>|\\`*_\[\]~]/g, char => `&#${char.charCodeAt(0)};`);
}

function renderScopeAppendix(scope: RegulationScopeSnapshot, articles: RegulationArticle[]): string {
  const rows = scope.files.map(file => '| ' + [file.title, file.label || '未关联版本', file.documentNumber, file.publishDate, file.effectiveDate,
    file.expiresOn, file.legalStatus && LEGAL_STATUS_LABELS[file.legalStatus], file.jurisdiction,
    file.fileId, file.explanation].map(markdownCell).join(' | ') + ' |');
  const revisions = articles.map(article => '| ' + [article.regulationFileId, article.articleNumber, article.id,
    hashReportSourceText(article.content)].map(markdownCell).join(' | ') + ' |');
  return ['\n## 附录：本次评价的法规依据', '', `法规依据截至日期：${scope.asOf}`,
    '法规依据日期用于筛选版本。评价结论以生成报告时保存的条款评价为准。',
    ...(scope.reason ? ['', `选用理由：${markdownCell(scope.reason)}`] : []), '',
    ...(rows.length ? ['| 法规 | 版本 | 文号 | 发布日期 | 生效日期 | 失效日期 | 记录效力 | 地区 | 文件 ID | 选用依据 |',
      '|---|---|---|---|---|---|---|---|---|---|', ...rows] : ['本次未选用法规文件。']),
    ...(revisions.length ? ['', '### 纳入评价的条款内容指纹', '',
      '| 文件 ID | 条款 | 条款 ID | 内容 SHA-256 |', '|---|---|---|---|', ...revisions] : []), ''].join('\n');
}

function renderVersionAppendix(files: RegulationFile[]): string {
  const values = files.flatMap(file => {
    const version = getRegulationVersionMetadata(file.id);
    return version ? [{ file, version }] : [];
  });
  if (!values.length) return '';
  const text = (value?: string) => String(value || '—').replace(/\s+/g, ' ').replace(/[<>|\\]/g,
    char => ({ '<': '&lt;', '>': '&gt;', '|': '&#124;', '\\': '&#92;' })[char]);
  return '\n## 附录：评价所依据的法规版本\n\n'
    + '报告包含所选法规文件；版本顺序与效力分别记录。\n\n'
    + '| 法规 | 版本 | 文号 | 发布日期 | 生效日期 | 地区 | 记录效力 | 失效日期 | 文件 ID |\n'
    + '|---|---|---|---|---|---|---|---|---|\n'
    + values.map(({ file, version }) => '| ' + [file.regulationName, version.label, version.documentNumber,
      file.publishDate, file.effectiveDate, version.jurisdiction, LEGAL_STATUS_LABELS[version.legalStatus],
      version.expiresOn, file.id].map(text).join(' | ') + ' |').join('\n') + '\n';
}

/** Snapshot consumed by main-process Excel exporters for identical counts and traceable sources. */
export function buildComplianceExportSnapshot(input: BuildComplianceExportSnapshotInput): ComplianceExportSnapshot {
  return inCompanySnapshot(input.companyId, () => {
    const { files, articlesByFileId, articles } = collectRegulations(input.fileIds);
    return {
      files,
      articles,
      articlesByFileId,
      context: collectGroundingContext(input.companyId, files, articles),
    };
  });
}

export class ReportServiceError extends Error {
  constructor(public readonly code: 'INVALID_PARAMS' | 'DB_NOT_READY' | 'FILE_NOT_FOUND', message: string) {
    super(message);
    this.name = 'ReportServiceError';
  }
}

function inCompanySnapshot<T>(companyId: string, build: () => T): T {
  if (typeof companyId !== 'string' || !companyId.trim()) {
    throw new ReportServiceError('INVALID_PARAMS', '当前企业 ID 无效');
  }
  const db = getDB();
  const company = db.prepare('SELECT id FROM companies WHERE id = ?').get(companyId);
  if (!company) throw new ReportServiceError('DB_NOT_READY', '当前数据库不属于活动企业');
  return db.transaction(build)();
}

function collectRegulations(fileIds?: string[], singleFileId?: string, scopeResolved = false): {
  files: RegulationFile[];
  articlesByFileId: Record<string, RegulationArticle[]>;
  articles: RegulationArticle[];
} {
  const requested = singleFileId ? [singleFileId] : fileIds;
  if (!scopeResolved && requested && (requested.length > 1000 || requested.some(id => typeof id !== 'string' || !id.trim()))) {
    throw new ReportServiceError('INVALID_PARAMS', '法规文件范围无效');
  }
  const allFiles = getAllRegulationFiles();
  const allById = requested && new Map(allFiles.map(file => [file.id, file]));
  let files = requested
    ? [...new Set(requested)].map(id => allById.get(id))
    : allFiles;
  if (requested && files.some(file => !file)) throw new ReportServiceError('FILE_NOT_FOUND', '指定的法规文件不存在');
  files = files as RegulationFile[];
  const articlesByFileId: Record<string, RegulationArticle[]> = {};
  const articles = files.flatMap(file => {
    const rows = getArticlesByRegulationId(file.id);
    articlesByFileId[file.id] = rows;
    const stats = calculateComplianceStats(rows);
    Object.assign(file, {
      articleCount: stats.total,
      compliantCount: stats.compliant,
      nonCompliantCount: stats.nonCompliant,
      notApplicableCount: stats.notApplicable,
      unjudgedCount: stats.unjudged,
      autoJudgedCount: stats.autoJudged,
      manualJudgedCount: stats.manualJudged,
      complianceRate: stats.complianceRate,
    });
    return rows;
  });
  return { files, articlesByFileId, articles };
}

function collectGroundingContext(
  companyId: string,
  files: RegulationFile[],
  articles: RegulationArticle[],
): GroundingReportContext {
  const db = getDB();
  const articleById = new Map(articles.map(article => [article.id, article]));
  const fileById = new Map(files.map(file => [file.id, file]));
  const articleIds = [...articleById.keys()];
  const evidence: GroundingReportEvidence[] = [];
  const suggestions: GroundingReportSuggestion[] = [];
  if (articleIds.length === 0) return { evidence, suggestions };

  const selectEvidence = db.prepare(`
    SELECT e.id, e.article_id, e.file_name, e.sha256, e.byte_size, e.note, e.created_at,
      a.regulation_file_id, a.article_number, a.source_anchor, r.regulation_name
    FROM article_evidence e
    JOIN articles a ON a.id = e.article_id
    JOIN regulation_files r ON r.id = a.regulation_file_id
    WHERE e.company_id = ? AND a.id = ?
    ORDER BY e.created_at DESC
  `);
  const allLogs = [] as Array<{ id: string; timestamp: number; targetArticleId: string; modelUsed: 'local' | 'api'; userAction: any; provenance?: Record<string, unknown> }>;
  for (const articleId of articleIds) {
    const article = articleById.get(articleId)!;
    const file = fileById.get(article.regulationFileId);
    const rows = selectEvidence.all(companyId, articleId) as any[];
    for (const row of rows) {
      evidence.push({
        id: row.id,
        articleId: row.article_id,
        regulationFileId: row.regulation_file_id,
        regulationName: row.regulation_name || file?.regulationName || '未知法规',
        articleNumber: row.article_number || article.articleNumber,
        sourceAnchor: parseAnchor(row.source_anchor) || article.sourceAnchor,
        fileName: row.file_name,
        sha256: row.sha256,
        byteSize: row.byte_size,
        note: row.note || '',
        createdAt: row.created_at,
      });
    }
    allLogs.push(...getReasoningLogsByArticle(articleId).map(log => ({
      id: log.id,
      timestamp: log.timestamp,
      targetArticleId: log.targetArticleId,
      modelUsed: log.modelUsed,
      userAction: log.userAction,
      provenance: log.provenance,
    })));
  }
  const orderedLogs = allLogs.sort((a, b) => b.timestamp - a.timestamp);
  const maxSuggestions = 500;
  for (const log of orderedLogs.slice(0, maxSuggestions)) {
    const parsed = groundedProvenanceSchema.safeParse(log.provenance);
    if (!parsed.success) continue;
    const provenance = parsed.data;
    if (provenance.companyId && provenance.companyId !== companyId) continue;
    const target = articleById.get(log.targetArticleId);
    const targetFile = target ? fileById.get(target.regulationFileId) : undefined;
    if (!target || !targetFile) continue;
    suggestions.push({
      logId: log.id,
      targetArticleId: target.id,
      targetRegulationName: targetFile.regulationName,
      targetArticleNumber: target.articleNumber,
      conclusion: provenance.suggestion.conclusion,
      citations: provenance.citations.map(citation => ({
        articleId: citation.articleId,
        contentHash: citation.contentHash,
        regulationName: citation.regulationName,
        articleNumber: citation.articleNumber,
        sourceAnchor: citation.sourceAnchor,
      })),
      evidenceIds: provenance.evidence.map(item => item.id),
      missingInformation: provenance.suggestion.missingInformation,
      recommendedActions: provenance.suggestion.recommendedActions,
      modelId: provenance.modelId,
      modelUsed: provenance.modelUsed,
      generatedAt: provenance.generatedAt,
      userAction: log.userAction || null,
    });
  }
  return {
    evidence,
    suggestions,
    omittedSuggestionCount: Math.max(0, orderedLogs.length - maxSuggestions),
  };
}

function parseAnchor(value: unknown): RegulationArticle['sourceAnchor'] | undefined {
  if (typeof value !== 'string' || !value) return undefined;
  try {
    return JSON.parse(value) as RegulationArticle['sourceAnchor'];
  } catch {
    return undefined;
  }
}

/** Reusable hash helper for tests and diagnostics; report snapshots never read evidence bytes. */
export function hashReportSourceText(content: string): string {
  return crypto.createHash('sha256').update(content, 'utf8').digest('hex');
}
