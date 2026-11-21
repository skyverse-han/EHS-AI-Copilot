import crypto from 'node:crypto';
import fs from 'fs-extra';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { closeDB, getDB } from './database';
import { initDatabase, seedCompanyProfile } from './init';
import { insertArticle } from './articles';
import { insertRegulationFile } from './regulationFiles';
import { addArticleEvidence } from '../main/documentService';
import { adoptReasoningSuggestion, insertReasoningLog, saveReasoningLog } from './reasoningLogs';

const COMPANY_ID = 'company-reasoning-tests';

describe('atomic reasoning suggestion adoption', () => {
  let dataPath = '';
  let targetArticleId = '';
  let sourceArticleId = '';
  let evidenceId = '';
  let evidenceHash = '';

  function makeLog(id: string, provenance?: Record<string, unknown>) {
    return {
      id,
      timestamp: Date.now(),
      targetArticleId,
      targetArticleContent: '目标条款原文',
      modelUsed: 'local' as const,
      matchedArticles: [{
        articleId: sourceArticleId,
        regulationName: '消防管理规定',
        articleNumber: '第一条',
        content: '引用条款原文',
        similarity: 88,
        isCompliant: true,
      }],
      conclusion: '建议人工确认后采纳',
      confidence: 92,
      logicChain: ['目标存在消防要求', '证据显示现场不符合'],
      requiresManualReview: true,
      userAction: null,
      provenance,
    };
  }

  function validProvenance(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      version: 1,
      promptVersion: 'fire-review-v1',
      modelId: 'local-test-model',
      modelUsed: 'local',
      target: { articleId: targetArticleId, contentHash: crypto.createHash('sha256').update('目标条款原文').digest('hex'), content: '目标条款原文' },
      citations: [{ articleId: sourceArticleId, contentHash: crypto.createHash('sha256').update('引用条款原文').digest('hex'), content: '引用条款原文', assessmentStatus: 'compliant', similarity: 88 }],
      evidence: [{ id: evidenceId, articleId: targetArticleId, sha256: evidenceHash, note: '现场巡检记录', noteSource: 'manual-attachment-note' }],
      suggestion: { conclusion: false, missingInformation: [], recommendedActions: ['整改消防设施'] },
      generatedAt: 123456,
      ...overrides,
    };
  }

  beforeEach(() => {
    dataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'compliance-vault-reasoning-'));
    initDatabase(dataPath);
    seedCompanyProfile({ id: COMPANY_ID, name: '推理测试企业' });
    insertRegulationFile({
      id: 'reasoning-file', fileName: '消防管理规定.pdf', fileType: 'pdf', uploadTime: Date.now(),
      vaultFilePath: '消防管理规定.md', regulationName: '消防管理规定', publishOrg: '',
      publishDate: '', effectiveDate: '', articleCount: 0, categoryId: null, categoryName: null,
      categoryConfidence: null, categoryManuallySet: false, complianceRate: 0, compliantCount: 0,
      nonCompliantCount: 0, notApplicableCount: 0, unjudgedCount: 0, autoJudgedCount: 0, manualJudgedCount: 0,
    });
    targetArticleId = crypto.randomUUID();
    sourceArticleId = crypto.randomUUID();
    insertArticle({
      id: targetArticleId, regulationFileId: 'reasoning-file', articleNumber: '第二条',
      title: '目标条款', content: '目标条款原文', contentHash: 'target-hash', isCompliant: null,
      judgmentMethod: 'pending_review', judgmentTime: null, judgmentConfidence: null,
    });
    insertArticle({
      id: sourceArticleId, regulationFileId: 'reasoning-file', articleNumber: '第一条',
      title: '引用条款', content: '引用条款原文', contentHash: 'source-hash', isCompliant: true,
      judgmentMethod: 'manual', judgmentTime: Date.now(), judgmentConfidence: null,
    });
    const evidenceBytes = new TextEncoder().encode('消防设施现场照片摘要');
    const evidence = addArticleEvidence(COMPANY_ID, {
      articleId: targetArticleId,
      fileName: '现场记录.txt',
      bytes: evidenceBytes,
      note: '现场巡检记录',
    });
    evidenceId = evidence.id;
    evidenceHash = evidence.sha256;
  });

  afterEach(() => {
    closeDB();
    if (dataPath) fs.removeSync(dataPath);
  });

  it('adopts once, writes the source reference and status together, and is idempotent', () => {
    const log = makeLog(crypto.randomUUID(), validProvenance());
    insertReasoningLog(log);

    const adopted = adoptReasoningSuggestion(log.id);
    expect(adopted).toMatchObject({
      id: targetArticleId,
      isCompliant: false,
      judgmentMethod: 'manual',
      reasoningResult: {
        sourceArticleId,
        sourceRegulationName: '消防管理规定',
        sourceArticleNumber: '第一条',
        similarity: 88,
        modelUsed: 'local',
        timestamp: 123456,
      },
    });
    expect(adopted.judgmentTime).toBeGreaterThan(0);
    const storedLog = getDB().prepare('SELECT user_action, override_value, provenance_json FROM reasoning_logs WHERE id = ?').get(log.id) as any;
    expect(storedLog).toMatchObject({ user_action: 'accepted', override_value: null });
    expect(JSON.parse(storedLog.provenance_json).userAdoption).toMatchObject({ action: 'accepted', conclusion: false });
    const judgmentTime = adopted.judgmentTime;
    expect(() => saveReasoningLog({
      ...log,
      conclusion: '伪造的重试结论',
      provenance: validProvenance({ suggestion: { conclusion: true, missingInformation: [], recommendedActions: [] } }),
    })).toThrow(/已处理的推理日志不能被重试保存覆盖/);
    expect(getDB().prepare('SELECT user_action, conclusion, provenance_json FROM reasoning_logs WHERE id = ?').get(log.id))
      .toMatchObject({ user_action: 'accepted', conclusion: '建议人工确认后采纳' });
    expect(adoptReasoningSuggestion(log.id).judgmentTime).toBe(judgmentTime);
  });

  it('rejects legacy, null, ungrounded, and stale suggestions without changing article or log', () => {
    const fixtures = [
      { id: crypto.randomUUID(), provenance: undefined },
      { id: crypto.randomUUID(), provenance: validProvenance({ suggestion: { conclusion: null, missingInformation: [], recommendedActions: [] } }) },
      { id: crypto.randomUUID(), provenance: validProvenance({ citations: [] }) },
      { id: crypto.randomUUID(), provenance: validProvenance({ target: { articleId: targetArticleId, contentHash: 'changed-hash', content: '目标条款原文' } }) },
      { id: crypto.randomUUID(), provenance: validProvenance({ citations: [{ articleId: sourceArticleId, contentHash: 'changed-hash' }] }) },
      { id: crypto.randomUUID(), provenance: validProvenance({ evidence: [{ id: evidenceId, articleId: targetArticleId, sha256: '0'.repeat(64) }] }) },
    ];
    for (const fixture of fixtures) {
      const log = makeLog(fixture.id, fixture.provenance);
      insertReasoningLog(log);
      expect(() => adoptReasoningSuggestion(log.id)).toThrow();
      expect(getDB().prepare('SELECT assessment_status, judgment_method FROM articles WHERE id = ?').get(targetArticleId))
        .toEqual({ assessment_status: 'unassessed', judgment_method: 'pending_review' });
      expect(getDB().prepare('SELECT user_action FROM reasoning_logs WHERE id = ?').get(log.id))
        .toEqual({ user_action: null });
    }
  });

  it('does not allow a pending suggestion save to forge an adoption audit', () => {
    const log = makeLog(crypto.randomUUID(), validProvenance({
      userAdoption: { action: 'accepted', conclusion: false, adoptedAt: Date.now() },
    }));
    expect(() => saveReasoningLog(log)).toThrow(/不能伪造人工处理审计记录/);
    expect(getDB().prepare('SELECT id FROM reasoning_logs WHERE id = ?').get(log.id)).toBeUndefined();
  });

  it('rejects a tampered evidence file before mutating status', () => {
    const row = getDB().prepare('SELECT storage_name FROM article_evidence WHERE id = ?').get(evidenceId) as any;
    fs.writeFileSync(path.join(dataPath, 'evidence', row.storage_name), 'tampered');
    const log = makeLog(crypto.randomUUID(), validProvenance());
    insertReasoningLog(log);
    expect(() => adoptReasoningSuggestion(log.id)).toThrow(/哈希校验失败/);
    expect(getDB().prepare('SELECT assessment_status FROM articles WHERE id = ?').get(targetArticleId))
      .toEqual({ assessment_status: 'unassessed' });
  });

  it('rejects a changed citation status or evidence note without mutating target, log, or counts', () => {
    const beforeStats = getDB().prepare('SELECT article_count, compliant_count, non_compliant_count, not_applicable_count, unjudged_count, compliance_rate FROM regulation_files WHERE id = ?').get('reasoning-file');
    const statusLog = makeLog(crypto.randomUUID(), validProvenance());
    insertReasoningLog(statusLog);
    getDB().prepare("UPDATE articles SET assessment_status = 'non_compliant', is_compliant = 0 WHERE id = ?").run(sourceArticleId);
    expect(() => adoptReasoningSuggestion(statusLog.id)).toThrow(/评价状态已变化/);
    expect(getDB().prepare('SELECT assessment_status, judgment_method FROM articles WHERE id = ?').get(targetArticleId))
      .toEqual({ assessment_status: 'unassessed', judgment_method: 'pending_review' });
    expect(getDB().prepare('SELECT user_action FROM reasoning_logs WHERE id = ?').get(statusLog.id)).toEqual({ user_action: null });
    expect(getDB().prepare('SELECT article_count, compliant_count, non_compliant_count, not_applicable_count, unjudged_count, compliance_rate FROM regulation_files WHERE id = ?').get('reasoning-file')).toEqual(beforeStats);
    getDB().prepare("UPDATE articles SET assessment_status = 'compliant', is_compliant = 1 WHERE id = ?").run(sourceArticleId);

    const noteLog = makeLog(crypto.randomUUID(), validProvenance());
    insertReasoningLog(noteLog);
    getDB().prepare('UPDATE article_evidence SET note = ? WHERE id = ?').run('备注已被更改', evidenceId);
    expect(() => adoptReasoningSuggestion(noteLog.id)).toThrow(/备注已变化/);
    expect(getDB().prepare('SELECT assessment_status, judgment_method FROM articles WHERE id = ?').get(targetArticleId))
      .toEqual({ assessment_status: 'unassessed', judgment_method: 'pending_review' });
    expect(getDB().prepare('SELECT user_action FROM reasoning_logs WHERE id = ?').get(noteLog.id)).toEqual({ user_action: null });
    expect(getDB().prepare('SELECT article_count, compliant_count, non_compliant_count, not_applicable_count, unjudged_count, compliance_rate FROM regulation_files WHERE id = ?').get('reasoning-file')).toEqual(beforeStats);
  });

  it('rolls back article and audit changes when the statistics write fails', () => {
    const log = makeLog(crypto.randomUUID(), validProvenance());
    insertReasoningLog(log);
    getDB().exec(`
      CREATE TRIGGER reject_regulation_stats BEFORE UPDATE ON regulation_files
      BEGIN SELECT RAISE(ABORT, 'forced statistics failure'); END;
    `);
    expect(() => adoptReasoningSuggestion(log.id)).toThrow(/forced statistics failure/);
    expect(getDB().prepare('SELECT assessment_status, judgment_method FROM articles WHERE id = ?').get(targetArticleId))
      .toEqual({ assessment_status: 'unassessed', judgment_method: 'pending_review' });
    expect(getDB().prepare('SELECT user_action FROM reasoning_logs WHERE id = ?').get(log.id))
      .toEqual({ user_action: null });
  });
});
