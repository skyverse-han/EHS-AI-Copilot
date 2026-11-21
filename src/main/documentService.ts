import type { SearchArticlesOptions } from '../contracts/documents';
import crypto from 'node:crypto';
import fs from 'fs-extra';
import path from 'node:path';
import type { ZodType } from 'zod';
import { getDB, getDBPath } from '../db/database';
import { updateRegulationStats, getRegulationFileById } from '../db/regulationFiles';
import { refreshArticleSearchIndex, searchArticles as searchArticleRows } from '../db/search';
import type { Category, RegulationFile } from '../types';
import { classifyRegulation } from '../services/classifier';
import {
  DOCUMENT_ORIGINAL_MAX_BYTES,
  addArticleEvidenceInputSchema,
  beginDocumentImportInputSchema,
  commitDocumentImportInputSchema,
  documentDraftSchema,
  documentOriginalRefSchema,
  failDocumentImportInputSchema,
  saveDocumentCheckpointInputSchema,
  saveDocumentDraftInputSchema,
  updateDocumentImportProgressInputSchema,
  type ArticleEvidence,
  type ArticleEvidenceRead,
  type BeginDocumentImportInput,
  type CommitDocumentImportInput,
  type DocumentArticleSearchPage,
  type DocumentDraft,
  type DocumentFileType,
  type DocumentOriginal,
  type DocumentOriginalRef,
  type ImportJob,
  type ImportJobCheckpoint,
  type ImportJobStatus,
} from '../contracts/documents';

const ACTIVE_IMPORT_STATES = new Set<ImportJobStatus>(['pending', 'parsing']);
const RETRIABLE_IMPORT_STATES = new Set<ImportJobStatus>(['failed', 'cancelled', 'interrupted']);
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export class DocumentServiceError extends Error {
  constructor(public readonly code: string, message: string) {
    super(message);
    this.name = 'DocumentServiceError';
  }
}

function invalid(message: string): never {
  throw new DocumentServiceError('INVALID_PARAMS', message);
}

function parseInput<T>(schema: ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) invalid(result.error.issues[0]?.message || '输入参数无效');
  return result.data;
}

function assertCompanyId(companyId: string): string {
  if (typeof companyId !== 'string' || !companyId.trim()) {
    throw new DocumentServiceError('PERMISSION_DENIED', '当前没有有效企业会话');
  }
  const profile = getDB().prepare('SELECT 1 FROM companies WHERE id = ?').get(companyId);
  if (!profile) {
    throw new DocumentServiceError('PERMISSION_DENIED', '企业会话与当前数据库不匹配');
  }
  return companyId;
}

function getDataRoot(): string {
  const root = getDBPath();
  if (!root) throw new DocumentServiceError('DB_NOT_READY', '企业数据库尚未就绪');
  return path.resolve(root);
}

function assetPath(kind: 'originals' | 'evidence', storageName: string): string {
  const root = getDataRoot();
  const rootReal = fs.realpathSync(root);
  const directory = path.resolve(rootReal, kind);
  if (fs.existsSync(directory)) {
    const stat = fs.lstatSync(directory);
    if (!stat.isDirectory() || stat.isSymbolicLink()) {
      throw new DocumentServiceError('INVALID_PATH', '文档资产目录不能是符号链接');
    }
    const realDirectory = fs.realpathSync(directory);
    if (path.relative(rootReal, realDirectory).startsWith('..') || path.isAbsolute(path.relative(rootReal, realDirectory))) {
      throw new DocumentServiceError('INVALID_PATH', '文档资产目录超出当前企业数据目录');
    }
  }
  if (path.basename(storageName) !== storageName || storageName === '.' || storageName === '..') {
    throw new DocumentServiceError('INVALID_PATH', '文档资产文件名无效');
  }
  const resolved = path.resolve(directory, storageName);
  const relative = path.relative(rootReal, resolved);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new DocumentServiceError('INVALID_PATH', '文档资产路径无效');
  }
  if (fs.existsSync(resolved) && fs.lstatSync(resolved).isSymbolicLink()) {
    throw new DocumentServiceError('INVALID_PATH', '文档资产文件不能是符号链接');
  }
  return resolved;
}

function hashBytes(bytes: Uint8Array): string {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

function isByteArray(value: unknown): value is Uint8Array {
  return ArrayBuffer.isView(value) && Object.prototype.toString.call(value) === '[object Uint8Array]';
}

function displayFileName(value: string): string {
  const raw = String(value || '');
  if (/[\\/]/.test(raw) || raw === '.' || raw === '..') invalid('文件名不得包含路径');
  const cleaned = raw.replace(/[\0-\x1f\x7f]/g, '_').trim().slice(0, 255);
  if (!cleaned || cleaned === '.' || cleaned === '..') invalid('文件名无效');
  return cleaned;
}

function documentType(fileName: string, bytes: Uint8Array): DocumentFileType {
  const ext = path.extname(fileName).toLowerCase();
  const prefix = Buffer.from(bytes.buffer, bytes.byteOffset, Math.min(bytes.byteLength, 1024));
  if (ext === '.pdf') {
    if (!prefix.includes(Buffer.from('%PDF-'))) invalid('PDF 文件签名无效');
    return 'pdf';
  }
  if (ext === '.docx') {
    if (bytes.byteLength < 4 || bytes[0] !== 0x50 || bytes[1] !== 0x4b || bytes[2] !== 0x03 || bytes[3] !== 0x04) {
      invalid('DOCX 文件签名无效');
    }
    return 'docx';
  }
  invalid('仅支持 PDF 和 DOCX 文件');
}

function validateOriginal(name: string, bytes: Uint8Array): { fileName: string; fileType: DocumentFileType; sourceHash: string } {
  if (!isByteArray(bytes) || bytes.byteLength < 1 || bytes.byteLength > DOCUMENT_ORIGINAL_MAX_BYTES) {
    invalid(`文件大小必须在 1 至 ${DOCUMENT_ORIGINAL_MAX_BYTES} 字节之间`);
  }
  const fileName = displayFileName(name);
  return { fileName, fileType: documentType(fileName, bytes), sourceHash: hashBytes(bytes) };
}

function validateEvidenceBytes(name: string, bytes: Uint8Array): { fileName: string; sourceHash: string } {
  if (!isByteArray(bytes) || bytes.byteLength < 1 || bytes.byteLength > DOCUMENT_ORIGINAL_MAX_BYTES) {
    invalid(`附件大小必须在 1 至 ${DOCUMENT_ORIGINAL_MAX_BYTES} 字节之间`);
  }
  return { fileName: displayFileName(name), sourceHash: hashBytes(bytes) };
}

function parseStoredJson<T>(value: string | null | undefined): T | undefined {
  if (!value) return undefined;
  try { return JSON.parse(value) as T; } catch { return undefined; }
}

function checkpointRows(jobId: string, companyId: string): ImportJobCheckpoint[] {
  const rows = getDB().prepare(`
    SELECT stage, value_json, completed, attempt, updated_at
    FROM document_import_checkpoints
    WHERE job_id = ? AND company_id = ?
    ORDER BY updated_at, stage
  `).all(jobId, companyId) as any[];
  return rows.map(row => ({
    stage: row.stage,
    value: parseStoredJson(row.value_json),
    completed: row.completed === 1,
    attempt: row.attempt,
    updatedAt: row.updated_at,
  }));
}

function mapJob(row: any, withDetails = false): ImportJob {
  const job: ImportJob = {
    id: row.id,
    companyId: row.company_id,
    fileName: row.file_name,
    fileType: row.file_type,
    sourceHash: row.source_hash,
    status: row.status,
    progress: Math.max(0, Math.min(1, Number(row.progress) || 0)),
    stage: row.stage || null,
    attempt: row.attempt,
    regulationFileId: row.regulation_file_id || null,
    error: row.error || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
  if (withDetails) {
  const draftRow = getDB().prepare(`
      SELECT draft_json FROM document_import_drafts WHERE job_id = ? AND company_id = ?
    `).get(row.id, row.company_id) as any;
    const draft = parseStoredJson<DocumentDraft>(draftRow?.draft_json);
    if (draft && documentDraftSchema.safeParse(draft).success) job.draft = draft;
    job.checkpoints = checkpointRows(row.id, row.company_id);
  }
  return job;
}

function selectJob(companyId: string, id: string): any {
  const row = getDB().prepare(`
    SELECT * FROM document_import_jobs WHERE id = ? AND company_id = ?
  `).get(id, companyId);
  if (!row) throw new DocumentServiceError('FILE_NOT_FOUND', '未找到当前企业的导入任务');
  return row;
}

/**
 * Repair legacy completed tasks whose regulation row was deleted before the
 * delete path learned to reopen imports. Keep original bytes/checkpoints/draft
 * and fence callbacks from the old attempt. A valid review draft goes straight
 * back to needs_review; without one, leave it interrupted so normal retry can
 * reuse any completed parsing checkpoint.
 */
function reopenOrphanedCompletedJob(companyId: string, row: any): any {
  if (row.status !== 'completed') return row;
  if (row.regulation_file_id && getDB().prepare('SELECT 1 FROM regulation_files WHERE id = ?').get(row.regulation_file_id)) {
    return row;
  }

  const db = getDB();
  const draftRow = db.prepare(`
    SELECT draft_json FROM document_import_drafts WHERE job_id = ? AND company_id = ?
  `).get(row.id, companyId) as any;
  const storedDraft = parseStoredJson<DocumentDraft>(draftRow?.draft_json);
  const hasValidDraft = !!storedDraft && documentDraftSchema.safeParse(storedDraft).success;
  const status: ImportJobStatus = hasValidDraft ? 'needs_review' : 'interrupted';
  const now = Date.now();
  db.prepare(`
    UPDATE document_import_jobs SET status = ?, progress = ?, stage = NULL,
      error = ?, regulation_file_id = NULL, attempt = attempt + 1, updated_at = ?
    WHERE id = ? AND company_id = ? AND status = 'completed'
      AND NOT EXISTS (
        SELECT 1 FROM regulation_files WHERE id = document_import_jobs.regulation_file_id
      )
  `).run(
    status,
    hasValidDraft ? 1 : Math.max(0, Math.min(0.99, Number(row.progress) || 0)),
    hasValidDraft
      ? '关联法规已删除，请核对保留的导入草稿后重新确认入库'
      : '关联法规已删除，请重试导入；已完成的解析检查点会保留',
    now,
    row.id,
    companyId,
  );
  return selectJob(companyId, row.id);
}

function requireAttempt(row: any, attempt: number): void {
  if (row.attempt !== attempt) {
    throw new DocumentServiceError('DOCUMENT_ATTEMPT_STALE', '导入任务尝试次数已变化，旧回调已忽略');
  }
}

function requireStoredName(row: any, expectedType?: DocumentFileType): string {
  const storageName = String(row.storage_name || '');
  const ext = row.file_type === 'pdf' ? '.pdf' : row.file_type === 'docx' ? '.docx' : '';
  if (!ext || !UUID_PATTERN.test(storageName.slice(0, -ext.length)) || !storageName.endsWith(ext)) {
    throw new DocumentServiceError('INVALID_PATH', '文档资产索引无效');
  }
  if (expectedType && row.file_type !== expectedType) {
    throw new DocumentServiceError('INVALID_PATH', '文档资产类型不匹配');
  }
  return storageName;
}

function readOriginalRow(row: any): DocumentOriginal {
  const storageName = requireStoredName(row);
  const filePath = assetPath('originals', storageName);
  if (!fs.existsSync(filePath)) throw new DocumentServiceError('FILE_NOT_FOUND', '原始文档文件不存在');
  const stat = fs.lstatSync(filePath);
  if (!stat.isFile() || stat.size > DOCUMENT_ORIGINAL_MAX_BYTES) {
    throw new DocumentServiceError('DOCUMENT_ORIGINAL_INVALID', '原始文档文件类型或大小无效');
  }
  const bytes = fs.readFileSync(filePath);
  if (bytes.byteLength > DOCUMENT_ORIGINAL_MAX_BYTES || hashBytes(bytes) !== row.source_hash) {
    throw new DocumentServiceError('DOCUMENT_ORIGINAL_INVALID', '原始文档大小或哈希校验失败');
  }
  return {
    jobId: row.id,
    fileName: row.file_name,
    fileType: row.file_type,
    sourceHash: row.source_hash,
    bytes: new Uint8Array(bytes),
  };
}

function parseDraft(raw: unknown): DocumentDraft {
  return parseInput<DocumentDraft>(documentDraftSchema, raw);
}

function assertUniqueDraftIds(draft: DocumentDraft): void {
  const ids = new Set<string>();
  for (const clause of draft.clauses) {
    if (!UUID_PATTERN.test(clause.id)) invalid('条款 id 必须是 UUID');
    if (ids.has(clause.id)) invalid('草稿中存在重复的条款 id');
    ids.add(clause.id);
  }
}

function assertCommittableDraft(draft: DocumentDraft): void {
  assertUniqueDraftIds(draft);
  if (!draft.metadata.regulationName.trim()) invalid('法规名称不能为空');
  if (draft.clauses.length === 0) invalid('法规至少需要一条条款');
  for (const clause of draft.clauses) {
    if (!clause.articleNumber.trim()) invalid('条款编号不能为空');
    if (!clause.content.trim()) invalid('条款正文不能为空');
  }
}

function upsertDraft(db: any, companyId: string, jobId: string, draft: DocumentDraft, now: number): void {
  db.prepare(`
    INSERT INTO document_import_drafts (job_id, company_id, draft_json, updated_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(job_id) DO UPDATE SET
      company_id = excluded.company_id,
      draft_json = excluded.draft_json,
      updated_at = excluded.updated_at
  `).run(jobId, companyId, JSON.stringify(draft), now);
}

export function beginDocumentImport(companyId: string, raw: BeginDocumentImportInput): ImportJob {
  companyId = assertCompanyId(companyId);
  const input = parseInput<BeginDocumentImportInput>(beginDocumentImportInputSchema, raw);
  const original = validateOriginal(input.fileName, input.bytes);
  const db = getDB();
  const existing = db.prepare(`
    SELECT * FROM document_import_jobs WHERE company_id = ? AND source_hash = ?
  `).get(companyId, original.sourceHash) as any;
  if (existing) return mapJob(reopenOrphanedCompletedJob(companyId, existing), true);

  const id = crypto.randomUUID();
  const storageName = `${id}.${original.fileType}`;
  const filePath = assetPath('originals', storageName);
  fs.ensureDirSync(path.dirname(filePath));
  let wroteFile = false;
  try {
    fs.writeFileSync(filePath, Buffer.from(input.bytes), { flag: 'wx' });
    wroteFile = true;
    const now = Date.now();
    db.prepare(`
      INSERT INTO document_import_jobs (
        id, company_id, file_name, file_type, source_hash, storage_name,
        status, progress, stage, attempt, error, regulation_file_id, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, 'pending', 0, NULL, 1, NULL, NULL, ?, ?)
    `).run(id, companyId, original.fileName, original.fileType, original.sourceHash, storageName, now, now);
    return mapJob(selectJob(companyId, id), true);
  } catch (error: any) {
    if (wroteFile) {
      try { fs.removeSync(filePath); } catch { /* keep the DB error as the primary failure */ }
    }
    if (String(error?.code || '').includes('SQLITE_CONSTRAINT')) {
      const duplicate = db.prepare(`
        SELECT * FROM document_import_jobs WHERE company_id = ? AND source_hash = ?
      `).get(companyId, original.sourceHash) as any;
      if (duplicate) return mapJob(duplicate, true);
    }
    throw error;
  }
}

export function getDocumentImports(companyId: string): ImportJob[] {
  companyId = assertCompanyId(companyId);
  const rows = getDB().prepare(`
    SELECT * FROM document_import_jobs WHERE company_id = ? ORDER BY updated_at DESC, created_at DESC
  `).all(companyId) as any[];
  return rows.map(row => mapJob(reopenOrphanedCompletedJob(companyId, row)));
}

export function getDocumentImport(companyId: string, id: string): ImportJob {
  companyId = assertCompanyId(companyId);
  return mapJob(reopenOrphanedCompletedJob(companyId, selectJob(companyId, id)), true);
}

export function getDocumentOriginal(companyId: string, rawRef: DocumentOriginalRef): DocumentOriginal {
  companyId = assertCompanyId(companyId);
  const ref = parseInput<DocumentOriginalRef>(documentOriginalRefSchema, rawRef);
  const row = ref.kind === 'job'
    ? getDB().prepare(`
        SELECT * FROM document_import_jobs WHERE id = ? AND company_id = ?
      `).get(ref.id, companyId)
    : getDB().prepare(`
        SELECT * FROM document_import_jobs
        WHERE regulation_file_id = ? AND company_id = ? AND status = 'completed'
        ORDER BY updated_at DESC LIMIT 1
      `).get(ref.id, companyId);
  if (!row) throw new DocumentServiceError('FILE_NOT_FOUND', '未找到当前企业的原始文档');
  return readOriginalRow(row);
}

export function updateDocumentImportProgress(companyId: string, raw: unknown): ImportJob {
  companyId = assertCompanyId(companyId);
  const input = parseInput(updateDocumentImportProgressInputSchema, raw);
  const db = getDB();
  const row = selectJob(companyId, input.id);
  requireAttempt(row, input.attempt);
  if (!ACTIVE_IMPORT_STATES.has(row.status)) {
    throw new DocumentServiceError('DOCUMENT_STATE_CONFLICT', '当前任务状态不允许更新进度');
  }
  const now = Date.now();
  db.prepare(`
    UPDATE document_import_jobs SET status = 'parsing', progress = ?, stage = ?, error = NULL, updated_at = ?
    WHERE id = ? AND company_id = ? AND attempt = ? AND status IN ('pending', 'parsing')
  `).run(input.progress, input.stage || row.stage || null, now, input.id, companyId, input.attempt);
  return getDocumentImport(companyId, input.id);
}

export function saveDocumentCheckpoint(companyId: string, raw: unknown): ImportJob {
  companyId = assertCompanyId(companyId);
  const input = parseInput(saveDocumentCheckpointInputSchema, raw);
  let valueJson: string;
  try { valueJson = JSON.stringify(input.value); } catch { invalid('检查点必须是可序列化数据'); }
  if (typeof valueJson !== 'string') invalid('检查点必须是可序列化 JSON 数据');
  const valueSize = new TextEncoder().encode(valueJson).byteLength;
  const maxCheckpointBytes = 16 * 1024 * 1024;
  const maxCheckpointCount = 100;
  if (valueSize > maxCheckpointBytes) invalid('检查点数据超过 16 MiB 限制');
  const db = getDB();
  const row = selectJob(companyId, input.id);
  requireAttempt(row, input.attempt);
  if (!ACTIVE_IMPORT_STATES.has(row.status)) {
    throw new DocumentServiceError('DOCUMENT_STATE_CONFLICT', '当前任务状态不允许写入检查点');
  }
  const now = Date.now();
  const transaction = db.transaction(() => {
    const existing = db.prepare(`
      SELECT stage, length(CAST(value_json AS BLOB)) AS byte_size
      FROM document_import_checkpoints WHERE job_id = ? AND company_id = ?
    `).all(input.id, companyId) as Array<{ stage: string; byte_size: number }>;
    const current = existing.find(checkpoint => checkpoint.stage === input.stage);
    const nextCount = existing.length + (current ? 0 : 1);
    const nextTotal = existing.reduce((sum, checkpoint) => sum + Number(checkpoint.byte_size || 0), 0)
      - Number(current?.byte_size || 0) + valueSize;
    if (nextCount > maxCheckpointCount) invalid('每个导入任务最多保存 100 个检查点');
    if (nextTotal > maxCheckpointBytes) invalid('检查点总数据超过 16 MiB 限制');
    db.prepare(`
      INSERT INTO document_import_checkpoints (
        job_id, company_id, stage, value_json, completed, attempt, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(job_id, stage) DO UPDATE SET
        company_id = excluded.company_id,
        value_json = CASE
          WHEN document_import_checkpoints.completed = 1 AND excluded.completed = 0
          THEN document_import_checkpoints.value_json ELSE excluded.value_json END,
        completed = MAX(document_import_checkpoints.completed, excluded.completed),
        attempt = excluded.attempt,
        updated_at = excluded.updated_at
    `).run(input.id, companyId, input.stage, valueJson, input.completed ? 1 : 0, input.attempt, now);
    db.prepare(`
      UPDATE document_import_jobs SET status = 'parsing', stage = ?, updated_at = ?
      WHERE id = ? AND company_id = ? AND attempt = ? AND status IN ('pending', 'parsing')
    `).run(input.stage, now, input.id, companyId, input.attempt);
  });
  transaction();
  return getDocumentImport(companyId, input.id);
}

export function saveDocumentDraft(companyId: string, raw: unknown): ImportJob {
  companyId = assertCompanyId(companyId);
  const input = parseInput(saveDocumentDraftInputSchema, raw);
  const draft = parseDraft(input.draft);
  assertUniqueDraftIds(draft);
  const db = getDB();
  const row = selectJob(companyId, input.id);
  requireAttempt(row, input.attempt);
  if (!ACTIVE_IMPORT_STATES.has(row.status) && row.status !== 'needs_review') {
    throw new DocumentServiceError('DOCUMENT_STATE_CONFLICT', '当前任务状态不允许保存核对草稿');
  }
  const now = Date.now();
  const transaction = db.transaction(() => {
    upsertDraft(db, companyId, input.id, draft, now);
    db.prepare(`
      UPDATE document_import_jobs SET status = 'needs_review', progress = 1,
        stage = NULL, error = NULL, updated_at = ?
      WHERE id = ? AND company_id = ? AND attempt = ?
        AND status IN ('pending', 'parsing', 'needs_review')
    `).run(now, input.id, companyId, input.attempt);
  });
  transaction();
  return getDocumentImport(companyId, input.id);
}

export function failDocumentImport(companyId: string, raw: unknown): ImportJob {
  companyId = assertCompanyId(companyId);
  const input = parseInput(failDocumentImportInputSchema, raw);
  const row = selectJob(companyId, input.id);
  requireAttempt(row, input.attempt);
  if (!ACTIVE_IMPORT_STATES.has(row.status)) {
    throw new DocumentServiceError('DOCUMENT_STATE_CONFLICT', '当前任务状态不允许标记失败');
  }
  getDB().prepare(`
    UPDATE document_import_jobs SET status = 'failed', error = ?, stage = NULL, updated_at = ?
    WHERE id = ? AND company_id = ? AND attempt = ? AND status IN ('pending', 'parsing')
  `).run(input.error, Date.now(), input.id, companyId, input.attempt);
  return getDocumentImport(companyId, input.id);
}

export function cancelDocumentImport(companyId: string, id: string): ImportJob {
  companyId = assertCompanyId(companyId);
  const row = selectJob(companyId, id);
  if (row.status === 'cancelled') return getDocumentImport(companyId, id);
  if (row.status === 'completed' || row.status === 'committing') {
    throw new DocumentServiceError('DOCUMENT_STATE_CONFLICT', '当前任务不能取消');
  }
  getDB().prepare(`
    UPDATE document_import_jobs SET status = 'cancelled', error = NULL, stage = NULL, updated_at = ?
    WHERE id = ? AND company_id = ? AND status IN ('pending', 'parsing', 'needs_review', 'failed', 'interrupted')
  `).run(Date.now(), id, companyId);
  return getDocumentImport(companyId, id);
}

export function retryDocumentImport(companyId: string, id: string): ImportJob {
  companyId = assertCompanyId(companyId);
  const db = getDB();
  const row = reopenOrphanedCompletedJob(companyId, selectJob(companyId, id));
  if (row.status === 'completed' || row.status === 'needs_review') return getDocumentImport(companyId, id);
  if (!RETRIABLE_IMPORT_STATES.has(row.status)) {
    throw new DocumentServiceError('DOCUMENT_STATE_CONFLICT', '只有失败、取消或中断的任务可以重试');
  }
  const hasDraft = !!db.prepare(`
    SELECT 1 FROM document_import_drafts WHERE job_id = ? AND company_id = ?
  `).get(id, companyId);
  const now = Date.now();
  const status: ImportJobStatus = hasDraft ? 'needs_review' : 'pending';
  const transaction = db.transaction(() => {
    db.prepare(`
      DELETE FROM document_import_checkpoints
      WHERE job_id = ? AND company_id = ? AND completed = 0
    `).run(id, companyId);
    db.prepare(`
      UPDATE document_import_jobs SET status = ?, progress = ?, stage = NULL,
        attempt = attempt + 1, error = NULL, updated_at = ?
      WHERE id = ? AND company_id = ? AND status IN ('failed', 'cancelled', 'interrupted')
    `).run(status, hasDraft ? 1 : 0, now, id, companyId);
  });
  transaction();
  return getDocumentImport(companyId, id);
}

export function commitDocumentImport(companyId: string, raw: CommitDocumentImportInput): { job: ImportJob; file: RegulationFile } {
  companyId = assertCompanyId(companyId);
  const input = parseInput<CommitDocumentImportInput>(commitDocumentImportInputSchema, raw);
  const db = getDB();
  const row = reopenOrphanedCompletedJob(companyId, selectJob(companyId, input.id));
  if (row.status === 'completed' && row.regulation_file_id) {
    const existingFile = getRegulationFileById(row.regulation_file_id);
    if (!existingFile) throw new DocumentServiceError('FILE_NOT_FOUND', '已提交法规已被删除，不能再次生成');
    return { job: getDocumentImport(companyId, input.id), file: existingFile };
  }
  requireAttempt(row, input.attempt);
  if (row.status !== 'needs_review') {
    throw new DocumentServiceError('DOCUMENT_STATE_CONFLICT', '只有待核对任务可以确认入库');
  }

  const draftRow = db.prepare(`
    SELECT draft_json FROM document_import_drafts WHERE job_id = ? AND company_id = ?
  `).get(input.id, companyId) as any;
  const draft = input.draft ? parseDraft(input.draft) : parseStoredJson<DocumentDraft>(draftRow?.draft_json);
  if (!draft) throw new DocumentServiceError('DOCUMENT_DRAFT_MISSING', '导入任务没有可提交的核对草稿');
  assertCommittableDraft(draft);
  // Check that the persisted, ID-mapped original still exists and matches the
  // immutable hash before beginning the formal database transaction.
  readOriginalRow(row);

  const now = Date.now();
  const prepareCommit = db.transaction(() => {
    upsertDraft(db, companyId, input.id, draft, now);
    db.prepare(`
      UPDATE document_import_jobs SET status = 'committing', stage = 'committing', error = NULL, updated_at = ?
      WHERE id = ? AND company_id = ? AND attempt = ? AND status = 'needs_review'
    `).run(now, input.id, companyId, input.attempt);
  });
  prepareCommit();

  const regulationFileId = crypto.randomUUID();
  try {
    const transaction = db.transaction(() => {
      const categories = (db.prepare(`
        SELECT id, name, parent_id, level, keywords, description, sort_order
        FROM categories ORDER BY level, sort_order
      `).all() as any[]).map(row => ({
        id: row.id,
        name: row.name,
        parentId: row.parent_id || null,
        level: row.level,
        keywords: row.keywords || '[]',
        description: row.description || '',
        sortOrder: row.sort_order || 0,
      })) as Category[];
      const classification = classifyRegulation(
        draft.clauses.map(clause => `${clause.articleNumber} ${clause.title || ''} ${clause.content}`).join('\n'),
        row.file_name,
        draft.metadata.regulationName,
        categories,
      );
      db.prepare(`
        INSERT INTO regulation_files (
          id, file_name, file_type, upload_time, vault_file_path, regulation_name,
          publish_org, publish_date, effective_date, source_url, article_count,
          category_id, category_confidence, category_manually_set,
          compliance_rate, compliant_count, non_compliant_count,
          not_applicable_count, unjudged_count, auto_judged_count, manual_judged_count
        ) VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, 0, ?, ?, 0, 0, 0, 0, 0, 0, 0, 0)
      `).run(
        regulationFileId, row.file_name, row.file_type, now,
        draft.metadata.regulationName.trim(), draft.metadata.publishOrg || null,
        draft.metadata.publishDate || null, draft.metadata.effectiveDate || null,
        draft.metadata.sourceUrl || null, classification.categoryId,
        classification.categoryId ? classification.confidence : null,
      );
      const insertArticle = db.prepare(`
        INSERT INTO articles (
          id, regulation_file_id, article_number, title, content, content_hash,
          is_compliant, source_anchor, assessment_status, judgment_method,
          judgment_time, judgment_confidence
        ) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, 'unassessed', 'pending_review', NULL, NULL)
      `);
      for (const clause of draft.clauses) {
        const contentHash = hashBytes(Buffer.from(clause.content, 'utf8'));
        insertArticle.run(
          clause.id,
          regulationFileId,
          clause.articleNumber,
          clause.title || null,
          clause.content,
          contentHash,
          clause.sourceAnchor ? JSON.stringify(clause.sourceAnchor) : null,
        );
        refreshArticleSearchIndex(clause.id);
      }
      updateRegulationStats(regulationFileId);
      db.prepare(`
        UPDATE document_import_jobs SET status = 'completed', progress = 1,
          stage = NULL, error = NULL, regulation_file_id = ?, updated_at = ?
        WHERE id = ? AND company_id = ? AND attempt = ? AND status = 'committing'
      `).run(regulationFileId, Date.now(), input.id, companyId, input.attempt);
    });
    transaction();
  } catch (error: any) {
    db.prepare(`
      UPDATE document_import_jobs SET status = 'failed', error = ?, stage = NULL, updated_at = ?
      WHERE id = ? AND company_id = ? AND attempt = ? AND status = 'committing'
    `).run(String(error?.message || '提交法规失败').slice(0, 4000), Date.now(), input.id, companyId, input.attempt);
    throw error;
  }

  const file = getRegulationFileById(regulationFileId);
  if (!file) throw new DocumentServiceError('DATABASE_ERROR', '法规已提交，但读取确认结果失败');
  return { job: getDocumentImport(companyId, input.id), file };
}

export function searchArticles(query: string, options: SearchArticlesOptions = {}): DocumentArticleSearchPage {
  return searchArticleRows(query, options);
}

function evidenceFromRow(row: any): ArticleEvidence {
  return {
    id: row.id,
    articleId: row.article_id,
    fileName: row.file_name,
    sha256: row.sha256,
    byteSize: row.byte_size,
    mimeType: row.mime_type,
    note: row.note || '',
    createdAt: row.created_at,
  };
}

function evidenceStorageName(row: any): string {
  const name = String(row.storage_name || '');
  const ext = path.extname(name);
  if (!UUID_PATTERN.test(name.slice(0, -ext.length)) || !/^\.[a-z0-9]{1,10}$/i.test(ext)) {
    throw new DocumentServiceError('INVALID_PATH', '证据附件路径索引无效');
  }
  return name;
}

function readEvidenceRow(row: any): ArticleEvidenceRead {
  const storageName = evidenceStorageName(row);
  const filePath = assetPath('evidence', storageName);
  if (!fs.existsSync(filePath)) throw new DocumentServiceError('FILE_NOT_FOUND', '证据附件文件不存在');
  const stat = fs.lstatSync(filePath);
  if (!stat.isFile() || stat.size > DOCUMENT_ORIGINAL_MAX_BYTES) {
    throw new DocumentServiceError('DOCUMENT_EVIDENCE_INVALID', '证据附件文件类型或大小无效');
  }
  const bytes = fs.readFileSync(filePath);
  if (bytes.byteLength !== row.byte_size || hashBytes(bytes) !== row.sha256) {
    throw new DocumentServiceError('DOCUMENT_EVIDENCE_INVALID', '证据附件大小或哈希校验失败');
  }
  return { evidence: evidenceFromRow(row), bytes: new Uint8Array(bytes) };
}

export function addArticleEvidence(companyId: string, raw: unknown): ArticleEvidence {
  companyId = assertCompanyId(companyId);
  const input = parseInput(addArticleEvidenceInputSchema, raw);
  const metadata = validateEvidenceBytes(input.fileName, input.bytes);
  const db = getDB();
  const article = db.prepare('SELECT id FROM articles WHERE id = ?').get(input.articleId);
  if (!article) throw new DocumentServiceError('FILE_NOT_FOUND', '未找到当前企业的条款');
  const id = crypto.randomUUID();
  const ext = path.extname(metadata.fileName).toLowerCase();
  const safeExt = /^\.[a-z0-9]{1,10}$/i.test(ext) ? ext : '.bin';
  const storageName = `${id}${safeExt}`;
  const filePath = assetPath('evidence', storageName);
  fs.ensureDirSync(path.dirname(filePath));
  let wroteFile = false;
  const now = Date.now();
  try {
    fs.writeFileSync(filePath, Buffer.from(input.bytes), { flag: 'wx' });
    wroteFile = true;
    db.prepare(`
      INSERT INTO article_evidence (
        id, company_id, article_id, file_name, storage_name,
        sha256, byte_size, mime_type, note, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id, companyId, input.articleId, displayFileName(input.fileName), storageName,
      metadata.sourceHash, input.bytes.byteLength, input.mimeType || null, input.note || '', now,
    );
  } catch (error) {
    if (wroteFile) {
      try { fs.removeSync(filePath); } catch { /* do not mask the insert/write error */ }
    }
    throw error;
  }
  const row = db.prepare('SELECT * FROM article_evidence WHERE id = ? AND company_id = ?').get(id, companyId) as any;
  return evidenceFromRow(row);
}

export function listArticleEvidence(companyId: string, articleId: string): ArticleEvidence[] {
  companyId = assertCompanyId(companyId);
  const rows = getDB().prepare(`
    SELECT * FROM article_evidence WHERE company_id = ? AND article_id = ? ORDER BY created_at DESC
  `).all(companyId, articleId) as any[];
  return rows.map(evidenceFromRow);
}

export function readArticleEvidence(companyId: string, id: string): ArticleEvidenceRead {
  companyId = assertCompanyId(companyId);
  const row = getDB().prepare('SELECT * FROM article_evidence WHERE id = ? AND company_id = ?').get(id, companyId);
  if (!row) throw new DocumentServiceError('FILE_NOT_FOUND', '未找到当前企业的证据附件');
  return readEvidenceRow(row);
}

export function deleteArticleEvidence(companyId: string, id: string): void {
  companyId = assertCompanyId(companyId);
  const db = getDB();
  const row = db.prepare('SELECT * FROM article_evidence WHERE id = ? AND company_id = ?').get(id, companyId) as any;
  if (!row) return;
  const storageName = evidenceStorageName(row);
  const sourcePath = assetPath('evidence', storageName);
  const quarantinePath = assetPath('evidence', `${storageName}.delete-${crypto.randomUUID()}`);
  if (!fs.existsSync(sourcePath)) throw new DocumentServiceError('FILE_NOT_FOUND', '证据附件文件不存在，数据库记录已保留');
  fs.renameSync(sourcePath, quarantinePath);
  try {
    const transaction = db.transaction(() => {
      db.prepare('DELETE FROM article_evidence WHERE id = ? AND company_id = ?').run(id, companyId);
    });
    transaction();
  } catch (error) {
    try { fs.renameSync(quarantinePath, sourcePath); } catch { /* retain quarantined bytes for manual recovery */ }
    throw error;
  }
  try {
    fs.removeSync(quarantinePath);
  } catch (error) {
    // Restore both sides if unlinking the quarantined asset failed.
    try {
      const restore = db.transaction(() => {
        db.prepare(`
          INSERT INTO article_evidence (
            id, company_id, article_id, file_name, storage_name,
            sha256, byte_size, mime_type, note, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          row.id, row.company_id, row.article_id, row.file_name, row.storage_name,
          row.sha256, row.byte_size, row.mime_type, row.note, row.created_at,
        );
        fs.renameSync(quarantinePath, sourcePath);
      });
      restore();
    } catch { /* database remains without a dangling reference if recovery is impossible */ }
    throw error;
  }
}

/** Mark jobs left active by process exit or company-session teardown. */
export function recoverInterruptedDocumentImports(): number {
  const result = getDB().prepare(`
    UPDATE document_import_jobs SET status = 'interrupted',
      error = COALESCE(error, '应用关闭时导入任务中断'), stage = NULL, updated_at = ?
    WHERE status IN ('pending', 'parsing', 'committing')
  `).run(Date.now());
  return result.changes;
}
