import { AsyncLocalStorage } from 'node:async_hooks';
import { BrowserWindow } from 'electron';
import log from 'electron-log';
import { z } from 'zod';
import { batchUpdateArticleStatusArgsSchema, updateArticleStatusArgsSchema } from '../contracts/ipc';
import { WORK_PERMIT_ACTIONS } from '../contracts/workPermits';
import {
  companySessionGate,
  isSessionMetadata,
  SESSION_CONTROL_CHANNELS,
  SESSION_TRANSITION_CHANNELS,
  SessionGateError,
  type CompanySession,
} from './sessionGate';

export enum ErrorCode {
  DB_NOT_READY = 'DB_NOT_READY',
  DATABASE_ERROR = 'DATABASE_ERROR',
  FILE_NOT_FOUND = 'FILE_NOT_FOUND',
  INVALID_PARAMS = 'INVALID_PARAMS',
  PERMISSION_DENIED = 'PERMISSION_DENIED',
  USER_CANCELED = 'USER_CANCELED',
  SESSION_STALE = 'SESSION_STALE',
  COMPANY_SWITCH_IN_PROGRESS = 'COMPANY_SWITCH_IN_PROGRESS',
  FEATURE_UNAVAILABLE = 'FEATURE_UNAVAILABLE',
  INVALID_PATH = 'INVALID_PATH',
  BACKUP_INVALID = 'BACKUP_INVALID',
  RESTORE_CONFLICT = 'RESTORE_CONFLICT',
  CONFIRMATION_REQUIRED = 'CONFIRMATION_REQUIRED',
}

export class AppError extends Error {
  public readonly code: ErrorCode | string;
  public readonly details?: any;

  constructor(code: ErrorCode | string, message: string, details?: any) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.details = details;
  }
}

interface IpcRequestContext {
  requestId: number;
  signal: AbortSignal;
  session: CompanySession;
}

const requestContext = new AsyncLocalStorage<IpcRequestContext>();
const transitionRequestContext = new AsyncLocalStorage<CompanySession>();

export function getCurrentIpcAbortSignal(): AbortSignal | undefined {
  return requestContext.getStore()?.signal;
}

export function getCurrentIpcRequestId(): number | undefined {
  return requestContext.getStore()?.requestId;
}

/** Revalidate a request after UI/network waits and immediately before it
 * acquires an exclusive backup/restore window. */
export function assertCurrentIpcBusinessRequest(): void {
  const context = requestContext.getStore();
  if (!context) throw new AppError(ErrorCode.INVALID_PARAMS, '业务请求缺少公司会话');
  if (context.signal.aborted) {
    throw new AppError(ErrorCode.COMPANY_SWITCH_IN_PROGRESS, '公司会话已变更，请重试');
  }
  companySessionGate.assertCurrent(context.session);
}

export function assertCurrentIpcTransitionRequest(): void {
  const received = transitionRequestContext.getStore();
  if (!received) throw new AppError(ErrorCode.INVALID_PARAMS, '公司变更请求缺少会话版本');
  companySessionGate.assertCurrent(received);
}

const SYSTEM_ERROR_MESSAGES: Record<string, string> = {
  SQLITE_ERROR: '数据库操作失败，请重试',
  SQLITE_BUSY: '数据库繁忙，请稍后重试',
  SQLITE_CONSTRAINT: '数据约束冲突，请检查输入',
  ENOENT: '文件不存在，请检查文件路径',
  EACCES: '权限不足，无法访问该文件',
  ENOSPC: '磁盘空间不足',
};

function formatErrorMessage(error: any): string {
  if (error instanceof AppError) return error.message;
  if (error.code && SYSTEM_ERROR_MESSAGES[error.code]) return SYSTEM_ERROR_MESSAGES[error.code];
  return error.message || '操作失败';
}

function asAppError(error: any): AppError {
  if (error instanceof AppError) return error;
  if (error instanceof SessionGateError) {
    const code = error.code === 'SESSION_STALE'
      ? ErrorCode.SESSION_STALE
      : ErrorCode.COMPANY_SWITCH_IN_PROGRESS;
    return new AppError(code, error.message, error.details);
  }
  return new AppError(error?.code || ErrorCode.DATABASE_ERROR, formatErrorMessage(error), error?.details);
}

function isTrustedMainFrame(event: any): boolean {
  try {
    const sender = event?.sender;
    if (!sender || sender.isDestroyed?.()) return false;
    const owner = BrowserWindow.getAllWindows().find(window =>
      !window.isDestroyed() && window.webContents === sender,
    );
    if (!owner) return false;
    return !!event.senderFrame && event.senderFrame === sender.mainFrame;
  } catch {
    return false;
  }
}

interface PayloadBudget {
  nodes: number;
  bytes: number;
}

const MAX_IPC_PAYLOAD_BYTES = 105 * 1024 * 1024;

function validateBoundedValue(value: unknown, budget: PayloadBudget, depth = 0): void {
  budget.nodes += 1;
  if (budget.nodes > 50_000 || depth > 24) {
    throw new AppError(ErrorCode.INVALID_PARAMS, 'IPC 参数层级或项目数量超出限制');
  }
  if (value === null || value === undefined || typeof value === 'boolean') return;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new AppError(ErrorCode.INVALID_PARAMS, 'IPC 数值必须是有限值');
    budget.bytes += 8;
    return;
  }
  if (typeof value === 'string') {
    if (value.length > 2 * 1024 * 1024) throw new AppError(ErrorCode.INVALID_PARAMS, 'IPC 文本超出长度限制');
    budget.bytes += value.length * 2;
    return;
  }
  const isUint8Array = ArrayBuffer.isView(value)
    && Object.prototype.toString.call(value) === '[object Uint8Array]';
  if (isUint8Array) {
    const bytes = value as Uint8Array;
    if (bytes.byteLength > 100 * 1024 * 1024) throw new AppError(ErrorCode.INVALID_PARAMS, 'IPC 文件内容超出大小限制');
    budget.bytes += bytes.byteLength;
    return;
  }
  if (Array.isArray(value)) {
    if (value.length > 10_000) throw new AppError(ErrorCode.INVALID_PARAMS, 'IPC 数组超出项目数量限制');
    for (const item of value) validateBoundedValue(item, budget, depth + 1);
    return;
  }
  if (typeof value === 'object') {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      throw new AppError(ErrorCode.INVALID_PARAMS, 'IPC 只接受普通对象');
    }
    const entries = Object.entries(value as Record<string, unknown>);
    if (entries.length > 2_000) throw new AppError(ErrorCode.INVALID_PARAMS, 'IPC 对象字段过多');
    for (const [key, item] of entries) {
      if (key.length > 256 || key === '__proto__' || key === 'prototype' || key === 'constructor') {
        throw new AppError(ErrorCode.INVALID_PARAMS, 'IPC 对象包含非法字段');
      }
      budget.bytes += key.length * 2;
      validateBoundedValue(item, budget, depth + 1);
    }
    return;
  }
  throw new AppError(ErrorCode.INVALID_PARAMS, 'IPC 参数类型不受支持');
}

function boundedId(value: z.ZodTypeAny = z.string().trim().min(1).max(256)) {
  return value;
}

const idSchema = z.string().trim().min(1).max(256);
const pathSchema = z.string().trim().min(1).max(32_767).refine(value => !value.includes('\0'), 'path contains NUL');
const shortText = z.string().max(20_000);
const permitTimeSchema = z.number().int().nonnegative().max(8_640_000_000_000_000);
const anyRecord = z.record(z.string().max(256), z.unknown()).refine(value => Object.keys(value).length <= 2_000);
const stringList = z.array(idSchema).max(5_000);
const recordList = z.array(anyRecord).max(5_000);
const dialogFilters = z.array(z.object({
  name: z.string().min(1).max(200),
  extensions: z.array(z.string().min(1).max(16)).max(32),
}).strict()).max(32);
const settingsRecord = z.record(z.string().max(128), z.union([
  z.string().max(100_000),
  z.number().finite(),
  z.boolean(),
  z.null(),
  z.array(z.string().max(2_000)).max(10_000),
])).refine(value => Object.keys(value).length <= 256);

/** Schemas for high-impact, renderer-facing mutations. Other payloads still
 * pass through the recursive size/type bounds above; document channels add
 * their stricter schemas in documentIpc.ts. */
const mutationSchemas: Record<string, z.ZodTypeAny> = {
  'create-work-permit': z.tuple([z.object({
    companyId: idSchema,
    workTypeId: idSchema,
    workLocation: shortText,
    workStartTime: permitTimeSchema,
    workEndTime: permitTimeSchema,
    workContent: shortText,
    workAreaDescription: shortText.nullish(),
    applicantName: shortText,
    applicantDepartment: shortText.nullish(),
    applicantPhone: shortText.nullish(),
  }).strict()]),
  'transition-work-permit-lifecycle': z.tuple([z.object({
    id: idSchema,
    expectedRevision: z.number().int().nonnegative(),
    action: z.enum(WORK_PERMIT_ACTIONS),
    actor: z.string().trim().min(1).max(300),
    note: z.string().trim().min(1).max(10_000),
  }).strict()]),
  'update-work-permit': z.tuple([idSchema, z.object({
    expectedRevision: z.number().int().nonnegative(),
    workTypeId: idSchema.optional(),
    workLocation: shortText.optional(),
    workStartTime: permitTimeSchema.optional(),
    workEndTime: permitTimeSchema.optional(),
    workContent: shortText.optional(),
    workAreaDescription: shortText.optional(),
    applicantName: shortText.optional(),
    applicantDepartment: shortText.optional(),
    applicantPhone: shortText.optional(),
  }).strict()]),
  'create-company': z.tuple([z.object({
    name: z.string().trim().min(1).max(300),
    industry: z.string().max(512).optional(),
    contactPerson: z.string().max(300).optional(),
    contactEmail: z.string().max(512).optional(),
    basePath: pathSchema.optional(),
  }).strict()]),
  'switch-company': z.tuple([idSchema]),
  'delete-company': z.tuple([idSchema]),
  'recover-company': z.tuple([pathSchema]),
  'update-company-data-path': z.tuple([idSchema, pathSchema]),
  'add-regulation-file': z.tuple([anyRecord, recordList]),
  'update-regulation-file': z.tuple([z.object({
    id: idSchema,
    regulationName: z.string().optional(),
    publishOrg: z.string().optional(),
    publishDate: z.string().optional(),
    effectiveDate: z.string().optional(),
  })]),
  'delete-regulation-file': z.tuple([idSchema]),
  'batch-delete-files': z.tuple([stringList]),
  'add-article': z.tuple([anyRecord]),
  'delete-article': z.tuple([idSchema]),
  'update-article-status': updateArticleStatusArgsSchema,
  'update-article-note': z.tuple([idSchema, shortText]),
  'update-article-content': z.tuple([idSchema, z.string().max(2_000_000)]),
  'update-article-non-compliance': z.tuple([idSchema, anyRecord]),
  'update-article-reasoning': z.tuple([idSchema, anyRecord]),
  'save-reasoning-log': z.tuple([z.object({
    id: idSchema,
    timestamp: z.number().int().nonnegative(),
    targetArticleId: idSchema,
    targetArticleContent: z.string().max(100_000),
    modelUsed: z.enum(['local', 'api']),
    matchedArticles: z.array(z.object({
      articleId: idSchema,
      regulationName: z.string().max(1000),
      articleNumber: z.string().max(512),
      content: z.string().max(100_000),
      similarity: z.number().finite().min(0).max(100),
      isCompliant: z.union([z.boolean(), z.null()]),
    }).strict()).max(5_000),
    conclusion: z.string().max(100_000),
    confidence: z.number().finite().min(0).max(100),
    logicChain: z.array(z.string().max(10_000)).max(1_000),
    requiresManualReview: z.boolean(),
    userAction: z.enum(['accepted', 'overridden', 'skipped']).nullable(),
    overrideValue: z.boolean().optional(),
    overrideReason: z.string().max(10_000).optional(),
    provenance: anyRecord.optional(),
  }).strict()]),
  'get-reasoning-logs': z.tuple([idSchema.optional()]),
  'batch-update-article-status': batchUpdateArticleStatusArgsSchema,
  'batch-update-articles': z.tuple([recordList]),
  'save-settings': z.tuple([settingsRecord]),
  'import-data': z.tuple([pathSchema]),
  'restore-backup-as-company': z.tuple([pathSchema]),
  'export-report': z.tuple([idSchema, pathSchema]),
  'read-file': z.tuple([pathSchema]),
  'write-file': z.tuple([pathSchema, z.string().max(50_000_000)]),
  'import-excel-template': z.tuple([z.array(pathSchema).max(100)]),
  'sync-to-vault': z.tuple([idSchema]),
  'set-vault-path': z.tuple([pathSchema]),
  'show-open-dialog': z.tuple([z.object({
    title: z.string().max(300).optional(),
    defaultPath: pathSchema.optional(),
    buttonLabel: z.string().max(100).optional(),
    filters: dialogFilters.optional(),
    properties: z.array(z.enum([
      'openFile', 'openDirectory', 'multiSelections', 'showHiddenFiles', 'createDirectory',
      'promptToCreate', 'noResolveAliases', 'treatPackageAsDirectory', 'dontAddToRecent',
    ])).max(9).optional(),
    message: z.string().max(1000).optional(),
  }).strict()]),
  'show-save-dialog': z.tuple([z.object({
    title: z.string().max(300).optional(),
    defaultPath: pathSchema.optional(),
    buttonLabel: z.string().max(100).optional(),
    filters: dialogFilters.optional(),
    nameFieldLabel: z.string().max(100).optional(),
    message: z.string().max(1000).optional(),
    promptToCreate: z.boolean().optional(),
    createDirectory: z.boolean().optional(),
    showOverwriteConfirmation: z.boolean().optional(),
    dontAddToRecent: z.boolean().optional(),
  }).strict()]),
  'show-message-box': z.tuple([z.object({
    type: z.enum(['none', 'info', 'error', 'question', 'warning']).optional(),
    buttons: z.array(z.string().max(200)).max(8).optional(),
    defaultId: z.number().int().min(0).max(7).optional(),
    cancelId: z.number().int().min(0).max(7).optional(),
    title: z.string().max(300).optional(),
    message: z.string().max(4000).optional(),
    detail: z.string().max(20_000).optional(),
    checkboxLabel: z.string().max(200).optional(),
    checkboxChecked: z.boolean().optional(),
    noLink: z.boolean().optional(),
  }).strict()]),
};

function validateChannelArguments(channel: string, args: unknown[]): void {
  const budget = { nodes: 0, bytes: 0 };
  validateBoundedValue(args, budget);
  if (budget.bytes > MAX_IPC_PAYLOAD_BYTES) {
    throw new AppError(ErrorCode.INVALID_PARAMS, 'IPC 请求总大小超出限制');
  }
  const schema = mutationSchemas[channel];
  if (!schema) return;
  const parsed = schema.safeParse(args);
  if (!parsed.success) {
    throw new AppError(ErrorCode.INVALID_PARAMS, '请求参数不符合接口约束', {
      issues: parsed.error.issues.map(issue => ({ path: issue.path, message: issue.message })),
    });
  }
}

export function wrapIpcHandler<T = any>(
  channel: string,
  handler: (event: any, ...args: any[]) => Promise<T> | T,
) {
  return async (event: any, ...args: any[]): Promise<
    | { success: true; data: T }
    | { success: false; error: string; code?: string; details?: unknown }
  > => {
    let release: (() => void) | undefined;
    try {
      if (!isTrustedMainFrame(event)) {
        throw new AppError(ErrorCode.PERMISSION_DENIED, 'IPC 来源窗口无权访问');
      }

      let handlerArgs = args;
      const last = args[args.length - 1];
      const metadata = isSessionMetadata(last) ? last : undefined;
      if (metadata) handlerArgs = args.slice(0, -1);

      validateChannelArguments(channel, handlerArgs);
      let transitionSession: CompanySession | undefined;

      if (SESSION_TRANSITION_CHANNELS.has(channel)) {
        if (!metadata) throw new AppError(ErrorCode.INVALID_PARAMS, '公司变更请求缺少会话版本');
        companySessionGate.assertCurrent(metadata);
        transitionSession = metadata;
      } else if (!SESSION_CONTROL_CHANNELS.has(channel)) {
        if (!metadata) throw new AppError(ErrorCode.INVALID_PARAMS, '业务请求缺少公司会话');
        if (!companySessionGate.getSession().companyId) {
          throw new AppError(ErrorCode.DB_NOT_READY, '当前没有活动企业');
        }
        const controller = new AbortController();
        const lease = companySessionGate.enter(metadata, () => controller.abort());
        release = lease.release;
        const session = companySessionGate.getSession();
        const result = await requestContext.run(
          { requestId: lease.requestId, signal: controller.signal, session },
          () => handler(event, ...handlerArgs),
        );
        return { success: true, data: result };
      }

      const result = transitionSession
        ? await transitionRequestContext.run(transitionSession, () => handler(event, ...handlerArgs))
        : await handler(event, ...handlerArgs);
      return { success: true, data: result };
    } catch (error: any) {
      const appError = asAppError(error);
      if (appError.code !== ErrorCode.USER_CANCELED) {
        log.error(`[IPC] ${channel} 失败:`, error);
      }
      return {
        success: false,
        error: appError.message,
        code: String(appError.code),
        ...(appError.details === undefined ? {} : { details: appError.details }),
      };
    } finally {
      release?.();
    }
  };
}
