import { create } from 'zustand';
import type { RegulationFile } from '../types';
import {
  type ArticleEvidence,
  type ArticleEvidenceRead,
  type DocumentArticleSearchPage,
  type DocumentDraft,
  type DocumentOriginal,
  type DocumentOriginalRef,
  type ImportJob,
  PARSED_DOCUMENT_CHECKPOINT_STAGE,
  parsedDocumentCheckpointSchema,
} from '../contracts/documents';
import {
  captureCompanySession,
  createCompanySessionSetter,
  getCompanyScopedAPI,
  isCompanySessionCurrent,
  StaleCompanySessionError,
  type SessionToken,
} from '../renderer/api/companySession';
import { extractMetadata } from '../renderer/utils/fileParser';
import type { SourceTextBlock } from '../renderer/utils/parsers/types';
import { createDocumentImportParseResult, parseDocumentImportFile } from '../renderer/utils/documentImportParser';
import { useRegulationStore } from './regulationStore';
import { useUIStore } from './uiStore';
import { toast } from '../components/ui';

interface ImportAttemptContext {
  id: string;
  attempt: number;
  token: SessionToken;
}

interface ImportRun {
  job: ImportJob;
  token: SessionToken;
}

interface DocumentImportState {
  jobs: ImportJob[];
  selectedJob: ImportJob | null;
  original: DocumentOriginal | null;
  originalReferenceKey: string | null;
  evidence: ArticleEvidence[];
  evidenceArticleId: string | null;
  searchPage: DocumentArticleSearchPage | null;
  workspaceOpen: boolean;
  activeJobId: string | null;
  queuedJobIds: string[];
  committingJobIds: string[];
  isLoading: boolean;
  error: string | null;
  setWorkspaceOpen: (open: boolean) => void;
  loadJobs: () => Promise<void>;
  submitFiles: (files: File[]) => Promise<void>;
  openJob: (id: string) => Promise<void>;
  loadOriginal: (reference: DocumentOriginalRef) => Promise<void>;
  saveDraft: (id: string, draft: DocumentDraft, expectedAttempt?: number) => Promise<void>;
  cancelJob: (id: string) => Promise<void>;
  retryJob: (id: string) => Promise<void>;
  commitJob: (id: string, draft?: DocumentDraft) => Promise<void>;
  search: (query: string, offset?: number) => Promise<void>;
  loadEvidence: (articleId: string) => Promise<void>;
  addEvidence: (input: { articleId: string; fileName: string; bytes: Uint8Array; note?: string; mimeType?: string }) => Promise<ArticleEvidence>;
  readEvidence: (articleId: string, id: string) => Promise<ArticleEvidenceRead>;
  deleteEvidence: (articleId: string, id: string) => Promise<void>;
  clearError: () => void;
}

const PAGE_SIZE = 20;
const controllers = new Map<string, { controller: AbortController; token: SessionToken; attempt: number }>();
let queue: ImportRun[] = [];
let queueRunning = false;
let jobsRequestId = 0;
let openJobRequestId = 0;
let originalRequestId = 0;
let searchRequestId = 0;
let evidenceRequestId = 0;
let evidenceSelectionEpoch = 0;

export class StaleDocumentRequestError extends Error {
  constructor() {
    super('文档任务或条款已变化，已忽略旧请求结果');
    this.name = 'StaleDocumentRequestError';
  }
}

function currentAPI(token: SessionToken) {
  if (!token.companyId || typeof window === 'undefined') throw new Error('尚未选择有效企业');
  return getCompanyScopedAPI(window.electronAPI, token);
}

function asErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : '操作失败，请重试';
}

function attemptContext(job: ImportJob, token: SessionToken): ImportAttemptContext {
  return { id: job.id, attempt: job.attempt, token };
}

function sameAttempt(job: ImportJob | null | undefined, context: ImportAttemptContext): boolean {
  return job?.id === context.id && job.attempt === context.attempt;
}

function isAttemptCurrent(context: ImportAttemptContext): boolean {
  if (!isCompanySessionCurrent(context.token)) return false;
  const state = useDocumentImportStore.getState();
  const newer = (job: ImportJob) => job.id === context.id && job.attempt > context.attempt;
  return !state.jobs.some(newer) && !(state.selectedJob && newer(state.selectedJob));
}

function matchesResponse(job: ImportJob, context: ImportAttemptContext, allowAdvance = false): boolean {
  return job.id === context.id && job.companyId === context.token.companyId
    && (allowAdvance ? job.attempt >= context.attempt : job.attempt === context.attempt);
}

function updateJob(token: SessionToken, job: ImportJob): void {
  const context = attemptContext(job, token);
  if (!isAttemptCurrent(context)) return;
  useDocumentImportStore.setState(state => {
    const selected = state.selectedJob;
    return {
      jobs: [job, ...state.jobs.filter(existing => existing.id !== job.id)]
        .sort((a, b) => b.updatedAt - a.updatedAt),
      selectedJob: selected?.id === job.id
        ? sameAttempt(selected, context)
          ? { ...selected, ...job, draft: job.draft ?? selected.draft, checkpoints: job.checkpoints ?? selected.checkpoints }
          : job
        : selected,
    };
  });
}

function enqueue(job: ImportJob, token: SessionToken): void {
  const context = attemptContext(job, token);
  if (!isAttemptCurrent(context) || !['pending', 'parsing'].includes(job.status)) return;
  if (queue.some(run => sameAttempt(run.job, context) && isCompanySessionCurrent(run.token))) return;
  const active = controllers.get(job.id);
  if (active && active.attempt === job.attempt && !active.controller.signal.aborted && isCompanySessionCurrent(active.token)) return;
  queue.push({ job, token });
}

function setStoreError(token: SessionToken, error: unknown): void {
  if (isCompanySessionCurrent(token)) useDocumentImportStore.setState({ error: asErrorMessage(error) });
}

function abortAllRuns(): void {
  queue = [];
  for (const run of controllers.values()) run.controller.abort();
}

async function processRun({ job, token }: ImportRun): Promise<void> {
  const context = attemptContext(job, token);
  if (!isAttemptCurrent(context)) return;
  const controller = new AbortController();
  const runState = { controller, token, attempt: job.attempt };
  const ownsRun = () => controllers.get(job.id) === runState;
  const isCurrent = () => isAttemptCurrent(context) && ownsRun() && !controller.signal.aborted;
  controllers.set(job.id, runState);
  useDocumentImportStore.setState(state => ({
    activeJobId: job.id,
    queuedJobIds: state.queuedJobIds.filter(id => id !== job.id),
    error: null,
  }));

  let lastPersistedAt = 0;
  let progressWrite = Promise.resolve();
  let progressError: unknown;
  try {
    const api = currentAPI(token);
    const detailResult = await api.getDocumentImport(job.id);
    if (!isCurrent()) return;
    const detail = detailResult.data;
    if (!detail) throw new Error('导入任务已不存在');
    if (!matchesResponse(detail, context)) {
      if (matchesResponse(detail, context, true)) updateJob(token, detail);
      return;
    }
    if (!['pending', 'parsing'].includes(detail.status)) { updateJob(token, detail); return; }
    const checkpointRecord = detail.checkpoints?.find(item => item.stage === PARSED_DOCUMENT_CHECKPOINT_STAGE && item.completed);
    const checkpointParse = checkpointRecord ? parsedDocumentCheckpointSchema.safeParse(checkpointRecord.value) : null;

    let parseResult;
    if (checkpointParse?.success) {
      const checkpoint = checkpointParse.data;
      const metadata = extractMetadata(checkpoint.normalizedText, detail.fileName);
      parseResult = createDocumentImportParseResult(detail.fileName, {
        text: checkpoint.normalizedText,
        metadata,
        sourceBlocks: checkpoint.blocks as SourceTextBlock[],
        warnings: checkpoint.warnings ?? detail.draft?.warnings,
      }, checkpoint.parserVersion);
    } else {
      const originalResult = await api.getDocumentOriginal({ kind: 'job', id: job.id });
      if (!isCurrent()) return;
      const original = originalResult.data;
      const originalBytes = new Uint8Array(original.bytes.byteLength);
      originalBytes.set(original.bytes);
      const file = new File([originalBytes.buffer], original.fileName, {
        type: original.fileType === 'pdf' ? 'application/pdf' : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      });
      await api.updateDocumentImportProgress({ id: job.id, attempt: job.attempt, progress: 0.02, stage: 'parsing' });
      if (!isCurrent()) return;
      parseResult = await parseDocumentImportFile(file, {
        signal: controller.signal,
        onProgress: progress => {
          if (!isCurrent()) return;
          const fraction = Math.max(0.02, Math.min(0.82, progress.progress * 0.8 + 0.02));
          const existing = useDocumentImportStore.getState().jobs.find(item => sameAttempt(item, context)) || job;
          updateJob(token, { ...existing, progress: fraction, stage: progress.stage, status: 'parsing', updatedAt: Date.now() });
          const now = Date.now();
          if (now - lastPersistedAt < 300) return;
          lastPersistedAt = now;
          progressWrite = progressWrite.then(async () => {
            if (!isCurrent()) return;
            await currentAPI(token).updateDocumentImportProgress({
              id: job.id,
              attempt: job.attempt,
              progress: fraction,
              stage: progress.stage.slice(0, 160),
            });
          }).catch(error => { progressError = error; });
        },
      });
      if (!isCurrent()) return;
      await progressWrite;
      if (!isCurrent()) return;
      if (progressError) throw progressError;
      await api.saveDocumentCheckpoint({
        id: job.id,
        attempt: job.attempt,
        stage: PARSED_DOCUMENT_CHECKPOINT_STAGE,
        value: parseResult.checkpoint,
        completed: true,
      });
      if (!isCurrent()) return;
    }

    await api.updateDocumentImportProgress({ id: job.id, attempt: job.attempt, progress: 0.9, stage: 'needs_review' });
    if (!isCurrent()) return;
    const saved = await api.saveDocumentDraft({ id: job.id, attempt: job.attempt, draft: parseResult.draft });
    if (!isCurrent()) return;
    if (!matchesResponse(saved.data, context)) return;
    updateJob(token, saved.data);
    useDocumentImportStore.setState(state => ({
      ...(state.selectedJob === null || (sameAttempt(state.selectedJob, context))
        ? { selectedJob: saved.data, workspaceOpen: true, original: null, originalReferenceKey: null }
        : {}),
    }));
  } catch (error) {
    if (!isCurrent() || error instanceof StaleCompanySessionError) return;
    const message = asErrorMessage(error).slice(0, 4000);
    try {
      const failed = await currentAPI(token).failDocumentImport({ id: job.id, attempt: job.attempt, error: message });
      if (!isCurrent()) return;
      if (!matchesResponse(failed.data, context)) return;
      updateJob(token, failed.data);
    } catch (failError) {
      if (!isCurrent() || failError instanceof StaleCompanySessionError) return;
      setStoreError(token, failError);
    }
    setStoreError(token, error);
  } finally {
    const owned = ownsRun();
    if (owned) controllers.delete(job.id);
    if (owned && isCompanySessionCurrent(token)) {
      useDocumentImportStore.setState(state => ({
        activeJobId: state.activeJobId === job.id ? null : state.activeJobId,
        queuedJobIds: queue.map(run => run.job.id),
      }));
    }
  }
}

async function drainQueue(): Promise<void> {
  if (queueRunning) return;
  queueRunning = true;
  try {
    while (queue.length) {
      const next = queue.shift()!;
      if (isCompanySessionCurrent(next.token)) await processRun(next);
    }
  } finally {
    queueRunning = false;
    const token = captureCompanySession();
    if (isCompanySessionCurrent(token)) {
      useDocumentImportStore.setState(state => ({
        activeJobId: state.activeJobId ? state.activeJobId : null,
        queuedJobIds: queue.map(run => run.job.id),
      }));
    }
    if (queue.length) void drainQueue();
  }
}

export const useDocumentImportStore = create<DocumentImportState>((set, get) => ({
  jobs: [],
  selectedJob: null,
  original: null,
  originalReferenceKey: null,
  evidence: [],
  evidenceArticleId: null,
  searchPage: null,
  workspaceOpen: false,
  activeJobId: null,
  queuedJobIds: [],
  committingJobIds: [],
  isLoading: false,
  error: null,

  setWorkspaceOpen: open => set({ workspaceOpen: open }),
  clearError: () => set({ error: null }),

  loadJobs: async () => {
    const token = captureCompanySession();
    const requestId = ++jobsRequestId;
    const scopedSet = createCompanySessionSetter(set, token);
    if (!token.companyId) return;
    scopedSet({ isLoading: true, error: null });
    try {
      const result = await currentAPI(token).getDocumentImports();
      if (!isCompanySessionCurrent(token) || requestId !== jobsRequestId) return;
      const existingJobs = new Map(get().jobs.map(job => [job.id, job]));
      const jobs = result.data.filter(job => job.companyId === token.companyId)
        .map(job => {
          const existing = existingJobs.get(job.id);
          return existing && existing.attempt > job.attempt ? existing : job;
        });
      // 列表结果不含草稿，只有任务详情能更新核对稿。
      scopedSet({ jobs, isLoading: false });
    } catch (error) {
      if (!isCompanySessionCurrent(token) || requestId !== jobsRequestId || error instanceof StaleCompanySessionError) return;
      scopedSet({ isLoading: false, error: asErrorMessage(error) });
    }
  },

  submitFiles: async files => {
    const token = captureCompanySession();
    if (!token.companyId) {
      set({ error: '请先选择企业，再导入法规文件。' });
      return;
    }
    const scopedSet = createCompanySessionSetter(set, token);
    const accepted = files.filter(file => /\.(pdf|docx)$/i.test(file.name)
      && file.size > 0 && file.size <= 100 * 1024 * 1024);
    const invalid = files.filter(file => !accepted.includes(file));
    if (invalid.length) {
      const reason = invalid.map(file => {
        if (!/\.(pdf|docx)$/i.test(file.name)) return `${file.name}：仅支持 PDF/DOCX`;
        if (!file.size) return `${file.name}：文件为空`;
        return `${file.name}：超过 100 MB 限制`;
      }).join('；');
      scopedSet({ error: reason });
      toast(reason, 'error');
    }
    for (const file of accepted) {
      try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        if (!isCompanySessionCurrent(token)) return;
        const result = await currentAPI(token).beginDocumentImport({ fileName: file.name, bytes });
        const job = result.data;
        if (!isCompanySessionCurrent(token)) return;
        if (job.companyId !== token.companyId || !isAttemptCurrent(attemptContext(job, token))) continue;
        updateJob(token, job);
        scopedSet({ workspaceOpen: true, error: null });
        if (job.status === 'pending' || job.status === 'parsing') {
          enqueue(job, token);
          scopedSet({ queuedJobIds: queue.map(run => run.job.id) });
        } else if (job.status === 'needs_review') {
          await get().openJob(job.id);
        }
      } catch (error) {
        if (!isCompanySessionCurrent(token) || error instanceof StaleCompanySessionError) return;
        scopedSet({ error: asErrorMessage(error) });
        toast(`无法创建导入任务：${asErrorMessage(error)}`, 'error');
      }
    }
    if (isCompanySessionCurrent(token)) void drainQueue();
  },

  openJob: async id => {
    const token = captureCompanySession();
    const requestId = ++openJobRequestId;
    originalRequestId += 1;
    evidenceRequestId += 1;
    evidenceSelectionEpoch += 1;
    const scopedSet = createCompanySessionSetter(set, token);
    scopedSet({
      selectedJob: null,
      original: null,
      originalReferenceKey: null,
      evidence: [],
      evidenceArticleId: null,
      error: null,
      workspaceOpen: true,
    });
    try {
      const result = await currentAPI(token).getDocumentImport(id);
      if (!isCompanySessionCurrent(token) || requestId !== openJobRequestId) return;
      if (!result.data) throw new Error('导入任务不存在');
      if (result.data.id !== id || result.data.companyId !== token.companyId) return;
      if (!isAttemptCurrent(attemptContext(result.data, token))) return;
      updateJob(token, result.data);
      scopedSet({ selectedJob: result.data, original: null, originalReferenceKey: null, error: null });
    } catch (error) {
      if (!isCompanySessionCurrent(token) || requestId !== openJobRequestId || error instanceof StaleCompanySessionError) return;
      scopedSet({ error: asErrorMessage(error) });
    }
  },

  loadOriginal: async reference => {
    const token = captureCompanySession();
    const requestId = ++originalRequestId;
    const referenceKey = `${reference.kind}:${reference.id}`;
    const scopedSet = createCompanySessionSetter(set, token);
    scopedSet({ original: null, originalReferenceKey: referenceKey });
    try {
      const result = await currentAPI(token).getDocumentOriginal(reference);
      if (!isCompanySessionCurrent(token) || requestId !== originalRequestId || get().originalReferenceKey !== referenceKey) return;
      scopedSet({ original: result.data });
    } catch (error) {
      if (!isCompanySessionCurrent(token) || requestId !== originalRequestId || get().originalReferenceKey !== referenceKey || error instanceof StaleCompanySessionError) return;
      scopedSet({ original: null, error: asErrorMessage(error) });
    }
  },

  saveDraft: async (id, draft, expectedAttempt) => {
    const token = captureCompanySession();
    const scopedSet = createCompanySessionSetter(set, token);
    const job = get().selectedJob;
    if (!job || job.id !== id || (expectedAttempt !== undefined && job.attempt !== expectedAttempt)) throw new StaleDocumentRequestError();
    const context = attemptContext(job, token);
    if (!isAttemptCurrent(context)) throw new StaleDocumentRequestError();
    try {
      const result = await currentAPI(token).saveDocumentDraft({ id, attempt: job.attempt, draft });
      if (!isCompanySessionCurrent(token)) throw new StaleCompanySessionError();
      const current = get().selectedJob;
      if (!sameAttempt(current, context) || !isAttemptCurrent(context)) throw new StaleDocumentRequestError();
      if (!matchesResponse(result.data, context)) throw new StaleDocumentRequestError();
      updateJob(token, result.data);
      scopedSet({ selectedJob: result.data, error: null });
    } catch (error) {
      if (!isCompanySessionCurrent(token) || error instanceof StaleCompanySessionError || error instanceof StaleDocumentRequestError || !isAttemptCurrent(context) || !sameAttempt(get().selectedJob, context)) throw error;
      scopedSet({ error: asErrorMessage(error) });
      throw error;
    }
  },

  cancelJob: async id => {
    const token = captureCompanySession();
    const known = get().jobs.find(job => job.id === id) ?? (get().selectedJob?.id === id ? get().selectedJob : null);
    const context = known ? attemptContext(known, token) : null;
    const isCurrent = () => isCompanySessionCurrent(token) && (!context || isAttemptCurrent(context));
    const scopedSet = createCompanySessionSetter(set, token);
    const active = controllers.get(id);
    if (active && isCompanySessionCurrent(active.token)) {
      active.controller.abort();
    }
    queue = queue.filter(run => run.job.id !== id);
    try {
      const result = await currentAPI(token).cancelDocumentImport(id);
      if (!isCompanySessionCurrent(token) || !isAttemptCurrent(attemptContext(result.data, token))) return;
      if (result.data.id !== id || result.data.companyId !== token.companyId
        || (context && !matchesResponse(result.data, context, true))) return;
      updateJob(token, result.data);
      scopedSet({ queuedJobIds: queue.map(run => run.job.id), error: null });
    } catch (error) {
      if (!isCurrent() || error instanceof StaleCompanySessionError) return;
      scopedSet({ error: asErrorMessage(error) });
      toast(`取消任务失败：${asErrorMessage(error)}`, 'error');
    }
  },

  retryJob: async id => {
    const token = captureCompanySession();
    const known = get().jobs.find(job => job.id === id) ?? (get().selectedJob?.id === id ? get().selectedJob : null);
    const context = known ? attemptContext(known, token) : null;
    const isCurrent = () => isCompanySessionCurrent(token) && (!context || isAttemptCurrent(context));
    const scopedSet = createCompanySessionSetter(set, token);
    try {
      const result = await currentAPI(token).retryDocumentImport(id);
      if (!isCompanySessionCurrent(token) || !isAttemptCurrent(attemptContext(result.data, token))) return;
      if (result.data.id !== id || result.data.companyId !== token.companyId
        || (context && !matchesResponse(result.data, context, true))) return;
      updateJob(token, result.data);
      enqueue(result.data, token);
      scopedSet({ queuedJobIds: queue.map(run => run.job.id), error: null, workspaceOpen: true });
      void drainQueue();
    } catch (error) {
      if (!isCurrent() || error instanceof StaleCompanySessionError) return;
      scopedSet({ error: asErrorMessage(error) });
      toast(`重试任务失败：${asErrorMessage(error)}`, 'error');
    }
  },

  commitJob: async (id, draft) => {
    const token = captureCompanySession();
    const scopedSet = createCompanySessionSetter(set, token);
    const selected = get().selectedJob;
    if (!selected || selected.id !== id || selected.status === 'completed') return;
    const attempt = selected.attempt;
    const context = attemptContext(selected, token);
    const isSameReview = () => {
      const current = get().selectedJob;
      return isAttemptCurrent(context) && sameAttempt(current, context);
    };
    if (!isAttemptCurrent(context) || get().committingJobIds.includes(id)) return;
    scopedSet({ committingJobIds: [...get().committingJobIds, id], error: null });
    try {
      const result = await currentAPI(token).commitDocumentImport({ id, attempt, ...(draft ? { draft } : {}) });
      if (!isCompanySessionCurrent(token)) return;
      const { job, file } = result.data as { job: ImportJob; file: RegulationFile };
      if (!matchesResponse(job, context)) return;
      updateJob(token, job);
      if (!isSameReview()) return;
      scopedSet({ selectedJob: job });
      await useRegulationStore.getState().loadRegulationFiles();
      if (!isSameReview()) return;
      const currentFiles = useRegulationStore.getState().regulationFiles;
      const committedFile = currentFiles.find(item => item.id === file.id) || file;
      await useRegulationStore.getState().loadArticles(committedFile.id);
      if (!isSameReview()) return;
      useRegulationStore.getState().setCurrentFile(committedFile);
      useUIStore.getState().openTab(committedFile.id, committedFile.regulationName || committedFile.fileName);
      scopedSet({ selectedJob: job, workspaceOpen: false, original: null, originalReferenceKey: null });
      toast('法规已确认并加入当前企业法规库', 'success');
    } catch (error) {
      if (!isSameReview() || error instanceof StaleCompanySessionError || error instanceof StaleDocumentRequestError) return;
      scopedSet({ error: asErrorMessage(error) });
      toast(`提交法规失败，草稿仍保留：${asErrorMessage(error)}`, 'error');
    } finally {
      if (isCompanySessionCurrent(token)) {
        scopedSet({ committingJobIds: get().committingJobIds.filter(jobId => jobId !== id) });
      }
    }
  },

  search: async (query, offset = 0) => {
    const token = captureCompanySession();
    const requestId = ++searchRequestId;
    const scopedSet = createCompanySessionSetter(set, token);
    scopedSet({ searchPage: null, error: null });
    try {
      const result = await currentAPI(token).searchArticles(query, { limit: PAGE_SIZE, offset });
      if (!isCompanySessionCurrent(token) || requestId !== searchRequestId) return;
      scopedSet({ searchPage: result.data as DocumentArticleSearchPage, error: null });
    } catch (error) {
      if (!isCompanySessionCurrent(token) || requestId !== searchRequestId || error instanceof StaleCompanySessionError) return;
      scopedSet({ searchPage: null, error: asErrorMessage(error) });
    }
  },

  loadEvidence: async articleId => {
    const token = captureCompanySession();
    const requestId = ++evidenceRequestId;
    const selectionEpoch = ++evidenceSelectionEpoch;
    const scopedSet = createCompanySessionSetter(set, token);
    scopedSet({ evidenceArticleId: articleId, evidence: [], error: null });
    try {
      const result = await currentAPI(token).listArticleEvidence(articleId);
      if (!isCompanySessionCurrent(token)
        || requestId !== evidenceRequestId
        || selectionEpoch !== evidenceSelectionEpoch
        || get().evidenceArticleId !== articleId) return;
      scopedSet({ evidence: result.data, error: null });
    } catch (error) {
      if (!isCompanySessionCurrent(token)
        || requestId !== evidenceRequestId
        || selectionEpoch !== evidenceSelectionEpoch
        || get().evidenceArticleId !== articleId
        || error instanceof StaleCompanySessionError) return;
      scopedSet({ evidence: [], error: asErrorMessage(error) });
    }
  },

  addEvidence: async input => {
    const token = captureCompanySession();
    if (get().evidenceArticleId !== input.articleId) throw new StaleDocumentRequestError();
    const selectionEpoch = evidenceSelectionEpoch;
    const result = await currentAPI(token).addArticleEvidence(input);
    if (!isCompanySessionCurrent(token)) throw new StaleCompanySessionError();
    const evidence = result.data;
    if (selectionEpoch === evidenceSelectionEpoch && get().evidenceArticleId === input.articleId) {
      set(state => ({ evidence: [evidence, ...state.evidence.filter(item => item.id !== evidence.id && item.articleId === input.articleId)] }));
    }
    return evidence;
  },

  readEvidence: async (articleId, id) => {
    const token = captureCompanySession();
    if (get().evidenceArticleId !== articleId || !get().evidence.some(item => item.id === id && item.articleId === articleId)) {
      throw new StaleDocumentRequestError();
    }
    const selectionEpoch = evidenceSelectionEpoch;
    const result = await currentAPI(token).readArticleEvidence(id);
    if (!isCompanySessionCurrent(token)) throw new StaleCompanySessionError();
    if (selectionEpoch !== evidenceSelectionEpoch || get().evidenceArticleId !== articleId) throw new StaleDocumentRequestError();
    if (result.data.evidence.articleId !== articleId) throw new Error('证据与当前条款不匹配');
    return result.data;
  },

  deleteEvidence: async (articleId, id) => {
    const token = captureCompanySession();
    if (get().evidenceArticleId !== articleId || !get().evidence.some(item => item.id === id && item.articleId === articleId)) {
      throw new StaleDocumentRequestError();
    }
    const selectionEpoch = evidenceSelectionEpoch;
    const scopedSet = createCompanySessionSetter(set, token);
    try {
      await currentAPI(token).deleteArticleEvidence(id);
      if (selectionEpoch !== evidenceSelectionEpoch || get().evidenceArticleId !== articleId) throw new StaleDocumentRequestError();
      scopedSet({ evidence: get().evidence.filter(item => item.id !== id && item.articleId === articleId), error: null });
    } catch (error) {
      if (!isCompanySessionCurrent(token) || error instanceof StaleCompanySessionError || error instanceof StaleDocumentRequestError) throw error;
      scopedSet({ error: asErrorMessage(error) });
      throw error;
    }
  },
}));

export const resetDocumentImportStore = () => {
  abortAllRuns();
  jobsRequestId += 1;
  openJobRequestId += 1;
  originalRequestId += 1;
  searchRequestId += 1;
  evidenceRequestId += 1;
  evidenceSelectionEpoch += 1;
  useDocumentImportStore.setState({
    jobs: [], selectedJob: null, original: null, originalReferenceKey: null,
    evidence: [], evidenceArticleId: null, searchPage: null,
    workspaceOpen: false, activeJobId: null, queuedJobIds: [], committingJobIds: [],
    isLoading: false, error: null,
  });
};
