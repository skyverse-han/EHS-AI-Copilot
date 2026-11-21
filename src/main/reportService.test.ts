import crypto from 'node:crypto';
import fs from 'fs-extra';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { addArticleEvidence } from './documentService';
import { insertArticle } from '../db/articles';
import { closeDB, getDB } from '../db/database';
import { initDatabase, seedCompanyProfile } from '../db/init';
import { insertRegulationFile } from '../db/regulationFiles';
import { adoptReasoningSuggestion, getReasoningLogsByArticle, saveReasoningLog } from '../db/reasoningLogs';
import { buildComplianceExportSnapshot, buildComplianceReportSnapshot } from './reportService';
import type { RegulationArticle, RegulationFile } from '../types';
import { GroundedReasoningService, type GroundedReasoningApi } from '../services/ReasoningService';
import { applyCompanySession, captureCompanySession } from '../renderer/api/companySession';

const COMPANY_ID = 'report-snapshot-company';
const FILE_ID = 'report-file';
const hash = (text: string) => crypto.createHash('sha256').update(text, 'utf8').digest('hex');

describe('main-process compliance report snapshot', () => {
  let dataPath = '';
  let articles: RegulationArticle[] = [];
  let evidence: ReturnType<typeof addArticleEvidence>;

  beforeEach(() => {
    dataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'compliance-vault-report-'));
    initDatabase(dataPath);
    seedCompanyProfile({ id: COMPANY_ID, name: '报告测试企业', industry: '制造业' });
    const file: RegulationFile = {
      id: FILE_ID, fileName: '消防管理规定.pdf', fileType: 'pdf', uploadTime: Date.now(),
      vaultFilePath: '消防管理规定.md', regulationName: '消防管理规定', publishOrg: '测试发布机构',
      publishDate: '', effectiveDate: '', sourceUrl: null, articleCount: 0, categoryId: null,
      categoryName: null, categoryConfidence: null, categoryManuallySet: false, complianceRate: 0,
      compliantCount: 0, nonCompliantCount: 0, notApplicableCount: 0, unjudgedCount: 0,
      autoJudgedCount: 0, manualJudgedCount: 0,
    };
    insertRegulationFile(file);
    articles = [
      { id: 'report-compliant', regulationFileId: FILE_ID, articleNumber: '第一条', title: '检查', content: '每月检查消防设施。', contentHash: '', isCompliant: true, judgmentMethod: 'manual', judgmentTime: 1, judgmentConfidence: null },
      { id: 'report-noncompliant', regulationFileId: FILE_ID, articleNumber: '第二条', title: '记录', content: '应保存检查记录。', contentHash: '', isCompliant: false, judgmentMethod: 'auto', judgmentTime: 2, judgmentConfidence: 75 },
      { id: 'report-na', regulationFileId: FILE_ID, articleNumber: '第三条', title: '适用性', content: '仅用于适用场所。', contentHash: '', isCompliant: 'not_applicable', judgmentMethod: 'manual', judgmentTime: 3, judgmentConfidence: null },
      { id: 'report-unassessed', regulationFileId: FILE_ID, articleNumber: '第四条', title: '整改', content: '企业应当完成消防设施维修并留存验收记录。', contentHash: '', isCompliant: null, judgmentMethod: 'pending_review', judgmentTime: null, judgmentConfidence: null, sourceAnchor: { kind: 'pdf', pageStart: 12, pageEnd: 13, textStart: 42, textEnd: 72 } },
    ];
    for (const article of articles) insertArticle(article);
    getDB().prepare("UPDATE articles SET judgment_method = 'manual' WHERE id = ?").run('report-unassessed');
    evidence = addArticleEvidence(COMPANY_ID, {
      articleId: 'report-unassessed', fileName: '维修验收记录.pdf',
      bytes: new TextEncoder().encode('test attachment bytes'), note: '9月维修验收记录待复核', mimeType: 'application/pdf',
    });
    const target = articles[3];
    const source = articles[0];
    saveReasoningLog({
      id: crypto.randomUUID(), timestamp: 100, targetArticleId: target.id, targetArticleContent: target.content,
      modelUsed: 'api', matchedArticles: [{ articleId: source.id, regulationName: '消防管理规定', articleNumber: source.articleNumber, content: source.content, similarity: 66, isCompliant: true }],
      conclusion: 'AI建议：不合规（待人工确认）', confidence: 0,
      logicChain: ['企业事实备注与条款要求存在待核对差距。'], requiresManualReview: true, userAction: null,
      provenance: {
        version: 1, promptVersion: 'grounded-compliance-v1', modelId: 'mock-api', modelUsed: 'api', companyId: COMPANY_ID,
        target: { articleId: target.id, contentHash: hash(target.content), content: target.content },
        citations: [{ articleId: source.id, contentHash: hash(source.content), regulationName: '消防管理规定', articleNumber: source.articleNumber, title: source.title, content: source.content, assessmentStatus: 'compliant', textScore: 66 }],
        evidence: [{ id: evidence.id, articleId: target.id, sha256: evidence.sha256, fileName: evidence.fileName, byteSize: evidence.byteSize, mimeType: evidence.mimeType, note: evidence.note, noteSource: 'manual-attachment-note', createdAt: evidence.createdAt }],
        suggestion: { conclusion: false, missingInformation: ['需要核对整改是否完成。'], recommendedActions: ['补充维修验收记录。'] },
        generatedAt: 100,
        inputScope: { candidateArticleIds: [source.id], evidenceIds: [evidence.id], externalProvider: true },
      },
    });
  });

  afterEach(() => {
    closeDB();
    if (dataPath) fs.removeSync(dataPath);
  });

  it('uses one four-state tally and includes retrievable source, evidence, and pending AI details', () => {
    const enterpriseInfo = { name: '报告测试企业', industry: '制造业', scale: '', contactPerson: '', contactEmail: '' };
    const single = buildComplianceReportSnapshot({ companyId: COMPANY_ID, type: 'single', regulationFileId: FILE_ID, enterpriseInfo });
    const enterprise = buildComplianceReportSnapshot({ companyId: COMPANY_ID, type: 'enterprise', enterpriseInfo });
    for (const report of [single.content, enterprise.content]) {
      expect(report).toContain('合规：1 项；不合规：1 项；不涉及：1 项；未判定：1 项');
      expect(report).toContain('自动判定：1 项；人工判定：2 项');
      expect(report).toContain('report-unassessed');
      expect(report).toContain('第 12-13 页');
      expect(report).toContain('维修验收记录.pdf');
      expect(report).toContain(evidence.sha256);
      expect(report).toContain('9月维修验收记录待复核');
      expect(report).toContain('未处理，待人工复核');
      expect(report).toContain('需要核对整改是否完成');
      expect(report).toContain('建议不合规');
      expect(report).toContain('不代表合规概率');
    }
    expect(single.context.suggestions).toHaveLength(1);
    expect(single.files[0]).toMatchObject({ articleCount: 4, compliantCount: 1, nonCompliantCount: 1, notApplicableCount: 1, unjudgedCount: 1, autoJudgedCount: 1, manualJudgedCount: 2 });
    expect(single.files[0].complianceRate).toBeCloseTo(100 / 3);
  });

  it('builds an Excel snapshot scoped to the requested company and file ids', () => {
    const snapshot = buildComplianceExportSnapshot({ companyId: COMPANY_ID, fileIds: [FILE_ID] });
    expect(snapshot.files.map(file => file.id)).toEqual([FILE_ID]);
    expect(snapshot.articles).toHaveLength(4);
    expect(snapshot.articlesByFileId[FILE_ID]).toHaveLength(4);
    expect(snapshot.context.evidence[0].id).toBe(evidence.id);
    expect(() => buildComplianceExportSnapshot({ companyId: 'another-company' })).toThrow(/不属于活动企业/);
  });

  it('keeps a real accepted provenance readable by restoration and report snapshots', async () => {
    const target = articles[3];
    const log = getReasoningLogsByArticle(target.id)[0];
    expect(log).toBeTruthy();
    const adopted = adoptReasoningSuggestion(log.id);
    expect(adopted).toMatchObject({ isCompliant: false, judgmentMethod: 'manual' });

    await applyCompanySession({ companyId: COMPANY_ID, revision: Date.now() });
    const restoreApi = {
      getReasoningLogs: async (articleId?: string) => ({ success: true as const, data: getReasoningLogsByArticle(articleId || target.id) }),
    } as unknown as GroundedReasoningApi;
    const service = new GroundedReasoningService({ api: restoreApi });
    const restored = await service.getLatestResult(target.id, captureCompanySession());
    expect(restored).toMatchObject({ userAction: 'accepted', conclusion: false });
    expect(restored?.citations[0]).toMatchObject({ articleId: articles[0].id, content: articles[0].content });
    expect(restored?.evidence[0]).toMatchObject({ id: evidence.id, sha256: evidence.sha256, note: evidence.note });

    const report = buildComplianceReportSnapshot({
      companyId: COMPANY_ID,
      type: 'single',
      regulationFileId: FILE_ID,
      enterpriseInfo: { name: '报告测试企业', industry: '制造业', scale: '', contactPerson: '', contactEmail: '' },
    });
    expect(report.context.suggestions[0].userAction).toBe('accepted');
    expect(report.content).toContain('人工已采纳');
    expect(report.content).toContain('合规：1 项；不合规：2 项；不涉及：1 项；未判定：0 项。');
  });
});
