import crypto from 'node:crypto';
import fs from 'fs-extra';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { closeDB, getDB } from '../db/database';
import { initDatabase, seedCompanyProfile } from '../db/init';
import { deleteRegulationFile } from '../db/regulationFiles';
import {
  beginDocumentImport,
  cancelDocumentImport,
  commitDocumentImport,
  deleteArticleEvidence,
  getDocumentImport,
  getDocumentImports,
  getDocumentOriginal,
  listArticleEvidence,
  readArticleEvidence,
  recoverInterruptedDocumentImports,
  retryDocumentImport,
  saveDocumentCheckpoint,
  saveDocumentDraft,
  updateDocumentImportProgress,
  addArticleEvidence,
} from './documentService';
import { PARSED_DOCUMENT_CHECKPOINT_STAGE, parsedDocumentCheckpointSchema } from '../contracts/documents';

const COMPANY_ID = 'company-document-tests';
const PDF_BYTES = new TextEncoder().encode('%PDF-1.7\nunit fixture\n');

function draft(articleNumber = '第一条', content = '消防设施应当保持完好。') {
  return {
    metadata: {
      regulationName: '测试消防法规', publishOrg: '测试机关',
      sourceUrl: 'https://example.test/regulation',
    },
    clauses: [{
      id: crypto.randomUUID(), articleNumber, title: '消防设施管理', content,
      sourceAnchor: { kind: 'pdf' as const, pageStart: 1, pageEnd: 1, textStart: 0, textEnd: content.length },
    }],
    parserVersion: 'test-parser-1',
  };
}

describe('document persistence service', () => {
  let dataPath = '';

  beforeEach(() => {
    dataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'compliance-vault-documents-'));
    initDatabase(dataPath);
    seedCompanyProfile({ id: COMPANY_ID, name: '文档测试企业' });
  });

  afterEach(() => {
    closeDB();
    if (dataPath) fs.removeSync(dataPath);
  });

  it('stores originals under generated names and deduplicates same-company bytes', () => {
    const first = beginDocumentImport(COMPANY_ID, { fileName: '消防法规.pdf', bytes: PDF_BYTES });
    const duplicate = beginDocumentImport(COMPANY_ID, { fileName: 'renamed.pdf', bytes: PDF_BYTES });
    expect(duplicate.id).toBe(first.id);
    expect(duplicate.sourceHash).toBe(crypto.createHash('sha256').update(PDF_BYTES).digest('hex'));
    expect(duplicate.fileName).toBe('消防法规.pdf');

    const row = getDB().prepare('SELECT storage_name FROM document_import_jobs WHERE id = ?').get(first.id) as any;
    expect(row.storage_name).toMatch(/^[0-9a-f-]{36}\.pdf$/i);
    expect(fs.readFileSync(path.join(dataPath, 'originals', row.storage_name))).toEqual(Buffer.from(PDF_BYTES));
    expect(getDocumentOriginal(COMPANY_ID, { kind: 'job', id: first.id }).sourceHash).toBe(first.sourceHash);
    expect(getDocumentOriginal(COMPANY_ID, { kind: 'job', id: first.id }).jobId).toBe(first.id);

    getDB().prepare('UPDATE document_import_jobs SET storage_name = ? WHERE id = ?')
      .run('../../outside.pdf', first.id);
    expect(() => getDocumentOriginal(COMPANY_ID, { kind: 'job', id: first.id }))
      .toThrow(/资产索引无效/);
    expect(() => beginDocumentImport(COMPANY_ID, { fileName: 'wrong.docx', bytes: PDF_BYTES }))
      .toThrow(/签名无效/);
    expect(() => beginDocumentImport(COMPANY_ID, { fileName: '..\\..\\outside.pdf', bytes: PDF_BYTES }))
      .toThrow(/文件名不得包含路径/);
  });

  it('keeps unconfirmed drafts out of formal tables and commits once with source anchors', () => {
    const job = beginDocumentImport(COMPANY_ID, { fileName: '消防法规.pdf', bytes: PDF_BYTES });
    updateDocumentImportProgress(COMPANY_ID, { id: job.id, attempt: job.attempt, progress: 0.5, stage: 'extracting' });
    const incomplete = {
      metadata: { regulationName: '测试消防法规' },
      clauses: [{ id: crypto.randomUUID(), articleNumber: '', content: '' }],
      parserVersion: 'test-parser-1',
    };
    const review = saveDocumentDraft(COMPANY_ID, { id: job.id, attempt: job.attempt, draft: incomplete });
    expect(review.status).toBe('needs_review');
    expect(getDocumentImports(COMPANY_ID)[0]).not.toHaveProperty('draft');
    expect(getDocumentImports(COMPANY_ID)[0]).not.toHaveProperty('checkpoints');
    expect(getDocumentImport(COMPANY_ID, job.id).draft).toEqual(incomplete);
    expect(getDB().prepare('SELECT COUNT(*) AS count FROM regulation_files').get()).toEqual({ count: 0 });
    expect(getDB().prepare('SELECT COUNT(*) AS count FROM articles').get()).toEqual({ count: 0 });
    expect(() => commitDocumentImport(COMPANY_ID, { id: job.id, attempt: job.attempt }))
      .toThrow(/编号不能为空/);
    expect(getDocumentImport(COMPANY_ID, job.id).status).toBe('needs_review');

    const completeDraft = draft();
    const completed = commitDocumentImport(COMPANY_ID, {
      id: job.id, attempt: job.attempt, draft: completeDraft,
    });
    const repeated = commitDocumentImport(COMPANY_ID, { id: job.id, attempt: job.attempt });
    expect(completed.job.status).toBe('completed');
    expect(completed.file).toMatchObject({
      categoryId: 'cat-safety-fire',
      categoryManuallySet: false,
      sourceUrl: 'https://example.test/regulation',
    });
    expect(repeated.file.id).toBe(completed.file.id);
    expect(getDB().prepare('SELECT COUNT(*) AS count FROM regulation_files').get()).toEqual({ count: 1 });
    expect(getDB().prepare('SELECT COUNT(*) AS count FROM articles').get()).toEqual({ count: 1 });
    const storedAnchor = getDB().prepare('SELECT source_anchor FROM articles WHERE id = ?')
      .get(completeDraft.clauses[0].id) as { source_anchor: string };
    expect(JSON.parse(storedAnchor.source_anchor)).toEqual(completeDraft.clauses[0].sourceAnchor);
    expect(getDocumentOriginal(COMPANY_ID, { kind: 'regulation', id: completed.file.id }).sourceHash)
      .toBe(job.sourceHash);
    expect(getDocumentOriginal(COMPANY_ID, { kind: 'regulation', id: completed.file.id }).jobId).toBe(job.id);
  });

  it('reopens a deleted completed import for review while preserving the original and rejecting old attempts', () => {
    const sourceText = '消防设施应当保持完好并记录检查结果。';
    const importedDraft = draft('第一条', sourceText);
    const job = beginDocumentImport(COMPANY_ID, { fileName: '消防法规.pdf', bytes: PDF_BYTES });
    saveDocumentCheckpoint(COMPANY_ID, {
      id: job.id, attempt: job.attempt, stage: PARSED_DOCUMENT_CHECKPOINT_STAGE,
      value: {
        version: 1, parserVersion: 'test-parser-1', normalizedText: sourceText,
        blocks: [{ kind: 'pdf', page: 1, textStart: 0, textEnd: sourceText.length }],
      }, completed: true,
    });
    saveDocumentDraft(COMPANY_ID, { id: job.id, attempt: job.attempt, draft: importedDraft });
    const firstCommit = commitDocumentImport(COMPANY_ID, { id: job.id, attempt: job.attempt });
    expect(firstCommit.job.status).toBe('completed');
    expect(getDB().prepare('SELECT COUNT(*) AS count FROM regulation_files').get()).toEqual({ count: 1 });

    const duplicateWhilePresent = beginDocumentImport(COMPANY_ID, { fileName: 'renamed.pdf', bytes: PDF_BYTES });
    expect(duplicateWhilePresent).toMatchObject({
      id: job.id, status: 'completed', attempt: job.attempt, regulationFileId: firstCommit.file.id,
    });
    expect(getDB().prepare('SELECT COUNT(*) AS count FROM regulation_files').get()).toEqual({ count: 1 });

    deleteRegulationFile(firstCommit.file.id);
    expect(getDB().prepare('SELECT COUNT(*) AS count FROM regulation_files').get()).toEqual({ count: 0 });
    const reopenedSummary = getDocumentImports(COMPANY_ID)[0];
    expect(reopenedSummary).toMatchObject({
      id: job.id, status: 'needs_review', attempt: job.attempt + 1, regulationFileId: null,
    });
    expect(reopenedSummary).not.toHaveProperty('draft');

    const uploadedAgain = beginDocumentImport(COMPANY_ID, { fileName: '消防法规-重传.pdf', bytes: PDF_BYTES });
    expect(uploadedAgain).toMatchObject({
      id: job.id, sourceHash: job.sourceHash, status: 'needs_review', attempt: job.attempt + 1,
      regulationFileId: null, draft: importedDraft,
    });
    expect(uploadedAgain.checkpoints?.some(checkpoint => checkpoint.stage === PARSED_DOCUMENT_CHECKPOINT_STAGE && checkpoint.completed)).toBe(true);
    const retainedOriginal = getDocumentOriginal(COMPANY_ID, { kind: 'job', id: job.id });
    expect(retainedOriginal).toMatchObject({ jobId: job.id, sourceHash: job.sourceHash });
    expect(Array.from(retainedOriginal.bytes)).toEqual(Array.from(PDF_BYTES));
    expect(() => commitDocumentImport(COMPANY_ID, { id: job.id, attempt: job.attempt }))
      .toThrow(/尝试次数已变化/);
    expect(() => saveDocumentDraft(COMPANY_ID, { id: job.id, attempt: job.attempt, draft: importedDraft }))
      .toThrow(/尝试次数已变化/);

    const secondCommit = commitDocumentImport(COMPANY_ID, { id: job.id, attempt: uploadedAgain.attempt });
    expect(secondCommit.job.status).toBe('completed');
    expect(secondCommit.file.id).not.toBe(firstCommit.file.id);
    expect(secondCommit.job.sourceHash).toBe(job.sourceHash);
    expect(getDB().prepare('SELECT COUNT(*) AS count FROM regulation_files').get()).toEqual({ count: 1 });
    expect(getDB().prepare('SELECT COUNT(*) AS count FROM articles').get()).toEqual({ count: 1 });

    const duplicateAfterReimport = beginDocumentImport(COMPANY_ID, { fileName: 'renamed-again.pdf', bytes: PDF_BYTES });
    expect(duplicateAfterReimport).toMatchObject({
      id: job.id, status: 'completed', attempt: uploadedAgain.attempt, regulationFileId: secondCommit.file.id,
    });
    expect(getDB().prepare('SELECT COUNT(*) AS count FROM regulation_files').get()).toEqual({ count: 1 });
  });

  it('repairs an orphan completed job created by the former ON DELETE SET NULL behavior', () => {
    const parsedText = '消防设施应保持完好。';
    const job = beginDocumentImport(COMPANY_ID, { fileName: '消防法规.pdf', bytes: PDF_BYTES });
    saveDocumentCheckpoint(COMPANY_ID, {
      id: job.id, attempt: 1, stage: PARSED_DOCUMENT_CHECKPOINT_STAGE,
      value: { version: 1, parserVersion: 'test-parser-1', normalizedText: parsedText, blocks: [{ kind: 'pdf', page: 1, textStart: 0, textEnd: parsedText.length }] },
      completed: true,
    });
    const savedDraft = draft('第一条', parsedText);
    saveDocumentDraft(COMPANY_ID, { id: job.id, attempt: 1, draft: savedDraft });
    const committed = commitDocumentImport(COMPANY_ID, { id: job.id, attempt: 1 });
    getDB().prepare('DELETE FROM regulation_files WHERE id = ?').run(committed.file.id);
    expect(getDB().prepare('SELECT status, regulation_file_id FROM document_import_jobs WHERE id = ?').get(job.id))
      .toEqual({ status: 'completed', regulation_file_id: null });

    const summary = getDocumentImports(COMPANY_ID)[0];
    expect(summary).toMatchObject({ status: 'needs_review', attempt: 2, regulationFileId: null });
    expect(beginDocumentImport(COMPANY_ID, { fileName: 'same-bytes.pdf', bytes: PDF_BYTES }))
      .toMatchObject({ id: job.id, status: 'needs_review', attempt: 2, draft: savedDraft });
    expect(retryDocumentImport(COMPANY_ID, job.id)).toMatchObject({ status: 'needs_review', attempt: 2 });
    expect(() => commitDocumentImport(COMPANY_ID, { id: job.id, attempt: 1 })).toThrow(/尝试次数已变化/);

    const recommitted = commitDocumentImport(COMPANY_ID, { id: job.id, attempt: 2 });
    expect(recommitted.job.status).toBe('completed');
    expect(recommitted.job.sourceHash).toBe(job.sourceHash);
    expect(getDB().prepare('SELECT COUNT(*) AS count FROM regulation_files').get()).toEqual({ count: 1 });
  });

  it('recovers interrupted work, advances attempt and preserves completed checkpoints and review drafts', () => {
    const job = beginDocumentImport(COMPANY_ID, { fileName: '消防法规.pdf', bytes: PDF_BYTES });
    saveDocumentCheckpoint(COMPANY_ID, {
      id: job.id, attempt: 1, stage: 'extract', value: { text: '保留' }, completed: true,
    });
    saveDocumentCheckpoint(COMPANY_ID, {
      id: job.id, attempt: 1, stage: 'classify', value: { partial: true }, completed: false,
    });
    updateDocumentImportProgress(COMPANY_ID, { id: job.id, attempt: 1, progress: 0.4, stage: 'extract' });
    closeDB();
    initDatabase(dataPath);
    seedCompanyProfile({ id: COMPANY_ID, name: '文档测试企业' });
    expect(recoverInterruptedDocumentImports()).toBe(1);
    expect(getDocumentImport(COMPANY_ID, job.id).status).toBe('interrupted');
    const retried = retryDocumentImport(COMPANY_ID, job.id);
    expect(retried).toMatchObject({ attempt: 2, status: 'pending' });
    expect(retried.checkpoints?.map(checkpoint => checkpoint.stage)).toEqual(['extract']);
    expect(() => updateDocumentImportProgress(COMPANY_ID, {
      id: job.id, attempt: 1, progress: 0.9, stage: 'late-result',
    })).toThrow(/尝试次数已变化/);

    saveDocumentDraft(COMPANY_ID, { id: job.id, attempt: 2, draft: draft() });
    const review = getDocumentImport(COMPANY_ID, job.id);
    const preserved = retryDocumentImport(COMPANY_ID, job.id);
    expect(preserved.status).toBe('needs_review');
    expect(preserved.attempt).toBe(review.attempt);
    expect(preserved.draft).toEqual(review.draft);
  });

  it('rejects late cancelled saves and rolls back a failed commit before retry', () => {
    const job = beginDocumentImport(COMPANY_ID, { fileName: '消防法规.pdf', bytes: PDF_BYTES });
    cancelDocumentImport(COMPANY_ID, job.id);
    expect(() => saveDocumentDraft(COMPANY_ID, { id: job.id, attempt: 1, draft: draft() }))
      .toThrow(/状态不允许/);
    expect(getDB().prepare('SELECT COUNT(*) AS count FROM regulation_files').get()).toEqual({ count: 0 });

    const retry = retryDocumentImport(COMPANY_ID, job.id);
    expect(retry.attempt).toBe(2);
    expect(() => saveDocumentCheckpoint(COMPANY_ID, {
      id: job.id, attempt: 1, stage: 'late', value: {}, completed: false,
    })).toThrow(/尝试次数已变化/);
    const parsedCheckpoint = {
      version: 1 as const,
      parserVersion: 'test-parser-1',
      normalizedText: '消防设施应当保持完好。',
      blocks: [{ kind: 'pdf' as const, page: 1, textStart: 0, textEnd: 11 }],
    };
    expect(parsedDocumentCheckpointSchema.safeParse(parsedCheckpoint).success).toBe(true);
    expect(parsedDocumentCheckpointSchema.safeParse({
      ...parsedCheckpoint,
      blocks: [{ kind: 'docx', paragraph: 2, textStart: 0, textEnd: 99 }],
    }).success).toBe(false);
    saveDocumentCheckpoint(COMPANY_ID, {
      id: job.id, attempt: 2, stage: PARSED_DOCUMENT_CHECKPOINT_STAGE,
      value: parsedCheckpoint, completed: true,
    });
    saveDocumentDraft(COMPANY_ID, { id: job.id, attempt: retry.attempt, draft: draft() });

    getDB().exec(`CREATE TRIGGER force_document_article_failure BEFORE INSERT ON articles
      BEGIN SELECT RAISE(ABORT, 'fixture failure'); END;`);
    expect(() => commitDocumentImport(COMPANY_ID, { id: job.id, attempt: retry.attempt }))
      .toThrow(/fixture failure/);
    expect(getDB().prepare('SELECT COUNT(*) AS count FROM regulation_files').get()).toEqual({ count: 0 });
    expect(getDB().prepare('SELECT COUNT(*) AS count FROM articles').get()).toEqual({ count: 0 });
    expect(getDocumentImport(COMPANY_ID, job.id).status).toBe('failed');
    expect(getDocumentImport(COMPANY_ID, job.id).draft?.clauses).toHaveLength(1);

    getDB().exec('DROP TRIGGER force_document_article_failure');
    const secondRetry = retryDocumentImport(COMPANY_ID, job.id);
    expect(secondRetry).toMatchObject({ attempt: 3, status: 'needs_review' });
    expect(secondRetry.draft?.clauses).toHaveLength(1);
    const committed = commitDocumentImport(COMPANY_ID, { id: job.id, attempt: 3 });
    expect(committed.job.status).toBe('completed');
    expect(getDB().prepare('SELECT COUNT(*) AS count FROM regulation_files').get()).toEqual({ count: 1 });
  });

  it('hashes, scopes and removes evidence assets without leaving references on failed writes', () => {
    const job = beginDocumentImport(COMPANY_ID, { fileName: '消防法规.pdf', bytes: PDF_BYTES });
    const articleDraft = draft();
    saveDocumentDraft(COMPANY_ID, { id: job.id, attempt: 1, draft: articleDraft });
    const { file } = commitDocumentImport(COMPANY_ID, { id: job.id, attempt: 1 });
    const articleId = articleDraft.clauses[0].id;
    const evidenceBytes = new TextEncoder().encode('inspection evidence');
    const evidence = addArticleEvidence(COMPANY_ID, {
      articleId, fileName: 'record.txt', bytes: evidenceBytes,
      note: '现场检查记录', mimeType: 'text/plain',
    });
    expect(evidence).toMatchObject({
      fileName: 'record.txt',
      sha256: crypto.createHash('sha256').update(evidenceBytes).digest('hex'),
      byteSize: evidenceBytes.byteLength,
      note: '现场检查记录',
    });
    expect(listArticleEvidence(COMPANY_ID, articleId)).toEqual([evidence]);
    expect(Array.from(readArticleEvidence(COMPANY_ID, evidence.id).bytes)).toEqual(Array.from(evidenceBytes));
    expect(() => listArticleEvidence('another-company', articleId)).toThrow(/不匹配/);

    getDB().prepare('UPDATE article_evidence SET storage_name = ? WHERE id = ?')
      .run('../../private.txt', evidence.id);
    expect(() => readArticleEvidence(COMPANY_ID, evidence.id)).toThrow(/路径索引无效/);
    getDB().prepare('UPDATE article_evidence SET storage_name = ? WHERE id = ?')
      .run(`${evidence.id}.txt`, evidence.id);
    deleteArticleEvidence(COMPANY_ID, evidence.id);
    expect(listArticleEvidence(COMPANY_ID, articleId)).toEqual([]);
    expect(fs.readdirSync(path.join(dataPath, 'evidence'))).toEqual([]);

    getDB().exec(`CREATE TRIGGER force_evidence_failure BEFORE INSERT ON article_evidence
      BEGIN SELECT RAISE(ABORT, 'fixture failure'); END;`);
    expect(() => addArticleEvidence(COMPANY_ID, {
      articleId, fileName: 'rollback.bin', bytes: evidenceBytes,
    })).toThrow(/fixture failure/);
    expect(getDB().prepare('SELECT COUNT(*) AS count FROM article_evidence').get()).toEqual({ count: 0 });
    expect(fs.readdirSync(path.join(dataPath, 'evidence'))).toEqual([]);
    expect(file.id).toBeTruthy();
  });

  it('rejects non-JSON checkpoint values without mutating the task', () => {
    const job = beginDocumentImport(COMPANY_ID, { fileName: '消防法规.pdf', bytes: PDF_BYTES });
    expect(() => saveDocumentCheckpoint(COMPANY_ID, {
      id: job.id, attempt: job.attempt, stage: 'undefined', value: undefined, completed: false,
    })).toThrow(/可序列化 JSON/);
    expect(getDocumentImport(COMPANY_ID, job.id).status).toBe('pending');
    expect(getDB().prepare('SELECT COUNT(*) AS count FROM document_import_checkpoints').get()).toEqual({ count: 0 });
  });
});
