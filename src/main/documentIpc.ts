import { z } from 'zod';
import { companySessionGate } from './sessionGate';
import { AppError, ErrorCode, wrapIpcHandler } from './ipcWrapper';
import {
  DOCUMENT_IPC_CHANNELS,
  addArticleEvidenceInputSchema,
  adoptReasoningSuggestionInputSchema,
  beginDocumentImportInputSchema,
  commitDocumentImportInputSchema,
  documentIdentitySchema,
  documentOriginalRefSchema,
  evidenceIdentitySchema,
  failDocumentImportInputSchema,
  saveDocumentCheckpointInputSchema,
  saveDocumentDraftInputSchema,
  searchArticlesInputSchema,
  updateDocumentImportProgressInputSchema,
} from '../contracts/documents';
import * as documents from './documentService';
import { adoptReasoningSuggestion } from '../db/reasoningLogs';

export interface IpcMainLike {
  handle(channel: string, listener: (event: unknown, ...args: unknown[]) => unknown): void;
}

const articleIdentitySchema = z.object({ articleId: z.string().min(1).max(512) }).strict();

function input<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) {
    throw new AppError(ErrorCode.INVALID_PARAMS, result.error.issues[0]?.message || '请求参数无效', {
      issues: result.error.issues.map(issue => ({ path: issue.path, message: issue.message })),
    });
  }
  return result.data;
}

function currentCompanyId(): string {
  const companyId = companySessionGate.getSession().companyId;
  if (!companyId) throw new AppError(ErrorCode.PERMISSION_DENIED, '当前没有有效企业会话');
  return companyId;
}

/** Register document handlers only after the main process has initialized its company session gate. */
export function registerDocumentIpc(target?: IpcMainLike): void {
  const ipcMain = target || (require('electron') as { ipcMain: IpcMainLike }).ipcMain;
  const { handle } = ipcMain;
  const register = (channel: string, listener: (event: unknown, ...args: any[]) => unknown) => {
    handle.call(ipcMain, channel, wrapIpcHandler(channel, listener as any) as any);
  };

  register(DOCUMENT_IPC_CHANNELS.beginDocumentImport, (_event, raw) => {
    const payload = input(beginDocumentImportInputSchema, raw);
    return documents.beginDocumentImport(currentCompanyId(), payload);
  });
  register(DOCUMENT_IPC_CHANNELS.getDocumentImports, () => {
    return documents.getDocumentImports(currentCompanyId());
  });
  register(DOCUMENT_IPC_CHANNELS.getDocumentImport, (_event, rawId) => {
    const id = input(documentIdentitySchema, rawId);
    return documents.getDocumentImport(currentCompanyId(), id);
  });
  register(DOCUMENT_IPC_CHANNELS.getDocumentOriginal, (_event, rawRef) => {
    const ref = input(documentOriginalRefSchema, rawRef);
    return documents.getDocumentOriginal(currentCompanyId(), ref);
  });
  register(DOCUMENT_IPC_CHANNELS.updateDocumentImportProgress, (_event, raw) => {
    const payload = input(updateDocumentImportProgressInputSchema, raw);
    return documents.updateDocumentImportProgress(currentCompanyId(), payload);
  });
  register(DOCUMENT_IPC_CHANNELS.saveDocumentCheckpoint, (_event, raw) => {
    const payload = input(saveDocumentCheckpointInputSchema, raw);
    return documents.saveDocumentCheckpoint(currentCompanyId(), payload);
  });
  register(DOCUMENT_IPC_CHANNELS.saveDocumentDraft, (_event, raw) => {
    const payload = input(saveDocumentDraftInputSchema, raw);
    return documents.saveDocumentDraft(currentCompanyId(), payload);
  });
  register(DOCUMENT_IPC_CHANNELS.failDocumentImport, (_event, raw) => {
    const payload = input(failDocumentImportInputSchema, raw);
    return documents.failDocumentImport(currentCompanyId(), payload);
  });
  register(DOCUMENT_IPC_CHANNELS.cancelDocumentImport, (_event, rawId) => {
    const id = input(documentIdentitySchema, rawId);
    return documents.cancelDocumentImport(currentCompanyId(), id);
  });
  register(DOCUMENT_IPC_CHANNELS.retryDocumentImport, (_event, rawId) => {
    const id = input(documentIdentitySchema, rawId);
    return documents.retryDocumentImport(currentCompanyId(), id);
  });
  register(DOCUMENT_IPC_CHANNELS.commitDocumentImport, (_event, raw) => {
    const payload = input(commitDocumentImportInputSchema, raw);
    return documents.commitDocumentImport(currentCompanyId(), payload);
  });
  register(DOCUMENT_IPC_CHANNELS.searchArticles, (_event, raw) => {
    const payload = input(searchArticlesInputSchema, raw);
    return documents.searchArticles(payload.query, payload.options || {});
  });
  register(DOCUMENT_IPC_CHANNELS.addArticleEvidence, (_event, raw) => {
    const payload = input(addArticleEvidenceInputSchema, raw);
    return documents.addArticleEvidence(currentCompanyId(), payload);
  });
  register(DOCUMENT_IPC_CHANNELS.listArticleEvidence, (_event, raw) => {
    const payload = input(articleIdentitySchema, raw);
    return documents.listArticleEvidence(currentCompanyId(), payload.articleId);
  });
  register(DOCUMENT_IPC_CHANNELS.readArticleEvidence, (_event, rawId) => {
    const id = input(evidenceIdentitySchema, rawId);
    return documents.readArticleEvidence(currentCompanyId(), id);
  });
  register(DOCUMENT_IPC_CHANNELS.deleteArticleEvidence, (_event, rawId) => {
    const id = input(evidenceIdentitySchema, rawId);
    return documents.deleteArticleEvidence(currentCompanyId(), id);
  });
  register(DOCUMENT_IPC_CHANNELS.adoptReasoningSuggestion, (_event, raw) => {
    const payload = input(adoptReasoningSuggestionInputSchema, raw);
    // The session gate ensures this database belongs to the active company.
    currentCompanyId();
    return adoptReasoningSuggestion(payload.logId);
  });
}
