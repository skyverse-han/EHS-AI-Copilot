import React from 'react';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ElectronAPI } from '../contracts/electronApi';
import type { DocumentDraft, ImportJob, ParsedDocumentCheckpoint } from '../contracts/documents';
import type { DocumentArticleSearchPage } from '../contracts/documents';
import { PARSED_DOCUMENT_CHECKPOINT_STAGE } from '../contracts/documents';
import type { DocumentImportParseResult } from '../renderer/utils/documentImportParser';
import * as documentParser from '../renderer/utils/documentImportParser';
import { applyCompanySession } from '../renderer/api/companySession';
import { useDocumentImportStore } from './documentImportStore';
import { useRegulationStore } from './regulationStore';
import EmptyState from '../components/EmptyState';
import FileUpload from '../components/FileUpload';
import DocumentReview from '../components/documents/DocumentReview';
import DocumentSearchPanel from '../components/documents/DocumentSearchPanel';
import { useGraphStore } from './graphStore';
import { useUIStore } from './uiStore';

function job(overrides: Partial<ImportJob> = {}): ImportJob {
  const now = Date.now();
  return {
    id: crypto.randomUUID(), companyId: 'company-a', fileName: 'safety.PDF', fileType: 'pdf',
    sourceHash: 'a'.repeat(64), status: 'pending', progress: 0, attempt: 1,
    createdAt: now, updatedAt: now, ...overrides,
  };
}

function parsedBundle(): DocumentImportParseResult {
  const normalizedText = '第一条 条款内容。';
  const checkpoint: ParsedDocumentCheckpoint = {
    version: 1, parserVersion: 'test-v1', normalizedText,
    blocks: [{ kind: 'pdf', page: 1, textStart: 0, textEnd: normalizedText.length }],
  };
  const draft: DocumentDraft = {
    metadata: { regulationName: '测试法规', publishOrg: null, publishDate: null, effectiveDate: null },
    clauses: [{ id: crypto.randomUUID(), articleNumber: '第一条', content: '条款内容。', sourceAnchor: { kind: 'pdf', pageStart: 1, pageEnd: 1, textStart: 0, textEnd: normalizedText.length } }],
    parserVersion: 'test-v1',
  };
  return { checkpoint, draft };
}

function file(name = 'safety.pdf'): File {
  const result = new File(['PDF test bytes'], name, { type: 'application/pdf' });
  Object.defineProperty(result, 'arrayBuffer', {
    value: async () => new TextEncoder().encode('PDF test bytes').buffer,
  });
  return result;
}

function installAPI(initialJobs: ImportJob[] = []) {
  const jobs = new Map(initialJobs.map(item => [item.id, item]));
  const handlers = {
    beginDocumentImport: vi.fn(async ({ fileName }: { fileName: string }) => {
      const next = job({ fileName, status: 'pending' });
      jobs.set(next.id, next);
      return { success: true as const, data: next };
    }),
    getDocumentImports: vi.fn(async () => ({ success: true as const, data: Array.from(jobs.values()) })),
    getDocumentImport: vi.fn(async (id: string) => ({ success: true as const, data: jobs.get(id) || null })),
    getDocumentOriginal: vi.fn(async ({ id }: { id: string }) => ({ success: true as const, data: {
      jobId: id, fileName: jobs.get(id)?.fileName || 'safety.pdf', fileType: 'pdf' as const,
      sourceHash: 'a'.repeat(64), bytes: new Uint8Array([37, 80, 68, 70, 45]),
    } })),
    updateDocumentImportProgress: vi.fn(async (input: { id: string; progress: number; stage?: string }) => {
      const current = jobs.get(input.id)!;
      const next = { ...current, status: 'parsing' as const, progress: input.progress, stage: input.stage || null, updatedAt: Date.now() };
      jobs.set(input.id, next);
      return { success: true as const, data: next };
    }),
    saveDocumentCheckpoint: vi.fn(async (input: { id: string; attempt: number; stage: string; value: unknown; completed: boolean }) => {
      const current = jobs.get(input.id)!;
      const next = { ...current, checkpoints: [...(current.checkpoints || []), { ...input, updatedAt: Date.now() }] };
      jobs.set(input.id, next);
      return { success: true as const, data: next };
    }),
    saveDocumentDraft: vi.fn(async (input: { id: string; attempt: number; draft: DocumentDraft }) => {
      const current = jobs.get(input.id)!;
      const next = { ...current, status: 'needs_review' as const, progress: 1, draft: input.draft, updatedAt: Date.now() };
      jobs.set(input.id, next);
      return { success: true as const, data: next };
    }),
    failDocumentImport: vi.fn(async (input: { id: string; error: string }) => {
      const current = jobs.get(input.id)!;
      const next = { ...current, status: 'failed' as const, error: input.error };
      jobs.set(input.id, next);
      return { success: true as const, data: next };
    }),
    cancelDocumentImport: vi.fn(async (id: string) => {
      const current = jobs.get(id)!;
      const next = { ...current, status: 'cancelled' as const };
      jobs.set(id, next);
      return { success: true as const, data: next };
    }),
    retryDocumentImport: vi.fn<ElectronAPI['retryDocumentImport']>(async (id: string) => {
      const current = jobs.get(id)!;
      const next = { ...current, status: 'pending' as const, attempt: current.attempt + 1, progress: 0, error: null };
      jobs.set(id, next);
      return { success: true as const, data: next };
    }),
    commitDocumentImport: vi.fn<ElectronAPI['commitDocumentImport']>(async ({ id }) => {
      const current = jobs.get(id)!;
      const next = { ...current, status: 'completed' as const };
      jobs.set(id, next);
      return { success: true as const, data: { job: next, file: committedFile(id) } };
    }),
    searchArticles: vi.fn<ElectronAPI['searchArticles']>(async () => ({ success: true as const, data: { items: [], total: 0, page: 1, limit: 20, offset: 0, hasMore: false } })),
    addArticleEvidence: vi.fn<ElectronAPI['addArticleEvidence']>(async () => ({ success: true as const, data: { id: crypto.randomUUID(), articleId: 'article', fileName: 'evidence.pdf', sha256: 'b'.repeat(64), byteSize: 1, mimeType: null, note: '', createdAt: Date.now() } })),
    listArticleEvidence: vi.fn(async () => ({ success: true as const, data: [] })),
    readArticleEvidence: vi.fn(async () => ({ success: true as const, data: { evidence: { id: crypto.randomUUID(), articleId: 'article', fileName: 'evidence.pdf', sha256: 'b'.repeat(64), byteSize: 1, mimeType: null, note: '', createdAt: Date.now() }, bytes: new Uint8Array([1]) } })),
    deleteArticleEvidence: vi.fn(async () => ({ success: true as const, data: undefined })),
    getRegulationFiles: vi.fn(async () => ({ success: true as const, data: [committedFile('imported')]})),
    getArticles: vi.fn(async () => ({ success: true as const, data: [] })),
  };
  window.electronAPI = handlers as unknown as ElectronAPI;
  return { handlers, jobs };
}

function committedFile(id: string) {
  return {
    id, fileName: 'safety.pdf', fileType: 'pdf' as const, uploadTime: Date.now(), vaultFilePath: 'regulations/safety.md',
    regulationName: '测试法规', publishOrg: '', publishDate: '', effectiveDate: '', articleCount: 1,
    categoryId: null, categoryName: null, categoryConfidence: null, categoryManuallySet: false,
    complianceRate: 0, compliantCount: 0, nonCompliantCount: 0, notApplicableCount: 0,
    unjudgedCount: 1, autoJudgedCount: 0, manualJudgedCount: 0,
  };
}

let revision = 100;

beforeEach(async () => {
  await applyCompanySession({ companyId: 'company-a', revision: ++revision });
  installAPI();
  vi.spyOn(documentParser, 'parseDocumentImportFile').mockResolvedValue(parsedBundle());
});

afterEach(async () => {
  cleanup();
  vi.restoreAllMocks();
  await applyCompanySession({ companyId: 'company-cleanup', revision: ++revision });
});

describe('persistent document import staging', () => {
  it('routes EmptyState and FileUpload through the same begin/parse/review pipeline without committing', async () => {
    const { handlers } = installAPI();
    const emptyState = render(<EmptyState />);
    const emptyInput = emptyState.container.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(emptyInput, { target: { files: [file('first.PDF')] } });
    await waitFor(() => expect(handlers.saveDocumentDraft).toHaveBeenCalledTimes(1));

    emptyState.unmount();
    const upload = render(<FileUpload />);
    const uploadInput = upload.container.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(uploadInput, { target: { files: [file('second.docx')] } });
    await waitFor(() => expect(handlers.saveDocumentDraft).toHaveBeenCalledTimes(2));

    expect(handlers.beginDocumentImport).toHaveBeenCalledTimes(2);
    expect(handlers.saveDocumentCheckpoint).toHaveBeenCalledTimes(2);
    expect(handlers.commitDocumentImport).not.toHaveBeenCalled();
    expect(useDocumentImportStore.getState().jobs.filter(item => item.status === 'needs_review')).toHaveLength(2);
  });

  it('reuses a completed parser checkpoint on retry and sends the incremented attempt', async () => {
    const existing = job({ status: 'failed', attempt: 1 });
    const checkpoint = parsedBundle().checkpoint;
    existing.checkpoints = [{ stage: PARSED_DOCUMENT_CHECKPOINT_STAGE, value: checkpoint, completed: true, attempt: 1, updatedAt: Date.now() }];
    const { handlers, jobs } = installAPI([existing]);
    const saved = new Promise<void>(resolve => handlers.saveDocumentDraft.mockImplementationOnce(async input => {
      const current = jobs.get(input.id)!;
      const next = { ...current, status: 'needs_review' as const, draft: input.draft };
      jobs.set(input.id, next);
      resolve();
      return { success: true as const, data: next };
    }));

    await useDocumentImportStore.getState().retryJob(existing.id);
    await saved;

    expect(handlers.getDocumentOriginal).not.toHaveBeenCalled();
    expect(documentParser.parseDocumentImportFile).not.toHaveBeenCalled();
    expect(handlers.saveDocumentDraft).toHaveBeenCalledWith(expect.objectContaining({ id: existing.id, attempt: 2 }));
  });

  it('ignores a late A parser completion after the active company changes to B', async () => {
    let resolveParse!: (result: DocumentImportParseResult) => void;
    let oldProgress: NonNullable<Parameters<typeof documentParser.parseDocumentImportFile>[1]>['onProgress'];
    vi.mocked(documentParser.parseDocumentImportFile).mockImplementationOnce((_file, options) => {
      oldProgress = options?.onProgress;
      return new Promise(resolve => { resolveParse = resolve; });
    });
    const { handlers } = installAPI();
    await useDocumentImportStore.getState().submitFiles([file()]);
    await waitFor(() => expect(documentParser.parseDocumentImportFile).toHaveBeenCalledOnce());

    await applyCompanySession({ companyId: 'company-b', revision: ++revision });
    const bJob = job({ companyId: 'company-b', attempt: 2, status: 'needs_review', draft: parsedBundle().draft });
    useDocumentImportStore.setState({ jobs: [bJob], selectedJob: bJob });
    oldProgress!({ progress: 0.8, stage: '旧企业进度' });
    resolveParse(parsedBundle());
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(handlers.saveDocumentCheckpoint).not.toHaveBeenCalled();
    expect(handlers.saveDocumentDraft).not.toHaveBeenCalled();
    expect(useDocumentImportStore.getState().jobs).toEqual([bJob]);
    expect(useDocumentImportStore.getState().selectedJob).toEqual(bJob);
  });

  it('ignores a retained parser progress callback after retry advances a completed run to a new review', async () => {
    let oldProgress: NonNullable<Parameters<typeof documentParser.parseDocumentImportFile>[1]>['onProgress'];
    vi.mocked(documentParser.parseDocumentImportFile).mockImplementationOnce(async (_file, options) => {
      oldProgress = options?.onProgress;
      return parsedBundle();
    });
    const { handlers, jobs } = installAPI();
    await useDocumentImportStore.getState().submitFiles([file()]);
    await waitFor(() => expect(useDocumentImportStore.getState().activeJobId).toBeNull());
    await waitFor(() => expect(useDocumentImportStore.getState().selectedJob?.status).toBe('needs_review'));
    const id = useDocumentImportStore.getState().selectedJob!.id;
    await useDocumentImportStore.getState().cancelJob(id);
    const newDraft = parsedBundle().draft;
    newDraft.metadata.regulationName = '新版人工草稿';
    handlers.retryDocumentImport.mockImplementationOnce(async () => {
      const next = { ...jobs.get(id)!, attempt: 2, status: 'needs_review' as const, draft: newDraft };
      jobs.set(id, next);
      return { success: true, data: next };
    });
    await useDocumentImportStore.getState().retryJob(id);
    const before = useDocumentImportStore.getState();
    const writes = handlers.updateDocumentImportProgress.mock.calls.length;
    oldProgress!({ progress: 0.5, stage: '旧解析进度' });
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(useDocumentImportStore.getState().jobs).toEqual(before.jobs);
    expect(useDocumentImportStore.getState().selectedJob).toEqual(before.selectedJob);
    expect(useDocumentImportStore.getState().selectedJob?.draft).toEqual(newDraft);
    expect(useDocumentImportStore.getState().selectedJob?.attempt).toBe(2);
    expect(handlers.updateDocumentImportProgress).toHaveBeenCalledTimes(writes);
    expect(documentParser.parseDocumentImportFile).toHaveBeenCalledOnce();
    expect(handlers.saveDocumentDraft).toHaveBeenCalledOnce();
  });

  it('aborts the active parser and persists cancellation without marking a failure', async () => {
    vi.mocked(documentParser.parseDocumentImportFile).mockImplementation((_selectedFile, { signal } = {}) => new Promise((_resolve, reject) => {
      signal?.addEventListener('abort', () => reject(new DOMException('解析已取消', 'AbortError')), { once: true });
    }));
    const { handlers } = installAPI();
    await useDocumentImportStore.getState().submitFiles([file()]);
    await waitFor(() => expect(documentParser.parseDocumentImportFile).toHaveBeenCalledOnce());
    const importId = useDocumentImportStore.getState().jobs[0].id;

    await useDocumentImportStore.getState().cancelJob(importId);
    await waitFor(() => expect(useDocumentImportStore.getState().activeJobId).toBeNull());

    expect(handlers.cancelDocumentImport).toHaveBeenCalledWith(importId);
    expect(handlers.failDocumentImport).not.toHaveBeenCalled();
    expect(handlers.saveDocumentDraft).not.toHaveBeenCalled();
    expect(useDocumentImportStore.getState().jobs[0].status).toBe('cancelled');
  });

  it('blocks an older review after a list refresh without treating the new summary as a draft', async () => {
    const first = job({ status: 'needs_review', draft: parsedBundle().draft });
    const { handlers, jobs } = installAPI([first]);
    const store = useDocumentImportStore.getState();
    await store.openJob(first.id);

    const latest = { ...first, attempt: 2, draft: parsedBundle().draft };
    jobs.set(first.id, latest);
    handlers.getDocumentImports.mockResolvedValueOnce({
      success: true, data: [{ ...latest, draft: undefined }],
    });
    await store.loadJobs();

    expect(useDocumentImportStore.getState().jobs[0].attempt).toBe(2);
    expect(useDocumentImportStore.getState().selectedJob).toEqual(first);
    await expect(store.saveDraft(first.id, first.draft!, first.attempt)).rejects.toThrow(/已忽略旧请求/);
    await store.commitJob(first.id, first.draft);
    expect(handlers.saveDocumentDraft).not.toHaveBeenCalled();
    expect(handlers.commitDocumentImport).not.toHaveBeenCalled();
    await store.openJob(first.id);
    expect(useDocumentImportStore.getState().selectedJob).toEqual(latest);
  });

  it('retains the review draft when commit fails and prevents duplicate commits', async () => {
    const reviewJob = job({ status: 'needs_review', draft: parsedBundle().draft });
    const { handlers } = installAPI([reviewJob]);
    handlers.commitDocumentImport.mockImplementation(async () => ({ success: false as const, error: '数据库忙', code: 'DATABASE_ERROR' }));
    await useDocumentImportStore.getState().openJob(reviewJob.id);
    await useDocumentImportStore.getState().commitJob(reviewJob.id, reviewJob.draft);

    expect(useDocumentImportStore.getState().selectedJob?.status).toBe('needs_review');
    expect(useDocumentImportStore.getState().selectedJob?.draft).toEqual(reviewJob.draft);
    expect(handlers.commitDocumentImport).toHaveBeenCalledOnce();
    expect(useRegulationStore.getState().regulationFiles).toEqual([]);
  });

  it('serializes duplicate commit clicks while one commit is still pending', async () => {
    const reviewJob = job({ status: 'needs_review', draft: parsedBundle().draft });
    const { handlers } = installAPI([reviewJob]);
    let resolveCommit!: (value: Awaited<ReturnType<typeof handlers.commitDocumentImport>>) => void;
    handlers.commitDocumentImport.mockReturnValue(new Promise(resolve => { resolveCommit = resolve; }));
    await useDocumentImportStore.getState().openJob(reviewJob.id);

    const first = useDocumentImportStore.getState().commitJob(reviewJob.id, reviewJob.draft);
    const second = useDocumentImportStore.getState().commitJob(reviewJob.id, reviewJob.draft);
    await waitFor(() => expect(handlers.commitDocumentImport).toHaveBeenCalledOnce());
    resolveCommit({ success: true, data: { job: { ...reviewJob, status: 'completed' }, file: committedFile('imported') } });
    await Promise.all([first, second]);

    expect(handlers.commitDocumentImport).toHaveBeenCalledOnce();
    expect(useDocumentImportStore.getState().selectedJob?.status).toBe('completed');
  });

  it('paginates full-database search and opens the matching cross-file article', async () => {
    const { handlers } = installAPI();
    const firstPage: DocumentArticleSearchPage = { items: [], total: 21, page: 1, limit: 20, offset: 0, hasMore: true };
    const targetArticle = {
      id: 'article-b-9', regulationFileId: 'file-b', articleNumber: '第九条', title: '消防通道',
      content: '保持消防通道畅通。', contentHash: 'c'.repeat(64), isCompliant: null as boolean | null,
      judgmentMethod: 'pending_review' as const, judgmentTime: null, judgmentConfidence: null,
    };
    const secondPage: DocumentArticleSearchPage = {
      items: [{ article: targetArticle, regulationName: '乙企业法规', regulationFileId: 'file-b', articleNumber: '第九条', title: '消防通道', content: targetArticle.content }],
      total: 21, page: 2, limit: 20, offset: 20, hasMore: false,
    };
    handlers.searchArticles
      .mockResolvedValueOnce({ success: true, data: firstPage })
      .mockResolvedValueOnce({ success: true, data: secondPage });
    handlers.getRegulationFiles.mockResolvedValue({ success: true, data: [committedFile('file-a'), committedFile('file-b')] });

    const view = render(<DocumentSearchPanel />);
    fireEvent.change(view.getByPlaceholderText('搜索条款编号或正文'), { target: { value: '消防通道' } });
    fireEvent.submit(view.container.querySelector('form')!);
    await waitFor(() => expect(handlers.searchArticles).toHaveBeenCalledWith('消防通道', { limit: 20, offset: 0 }));
    fireEvent.click(view.getByRole('button', { name: '下一页' }));
    await waitFor(() => expect(handlers.searchArticles).toHaveBeenLastCalledWith('消防通道', { limit: 20, offset: 20 }));

    fireEvent.click(await view.findByRole('button', { name: '打开并定位' }));
    await waitFor(() => expect(useGraphStore.getState().scrollToArticleId).toBe('article-b-9'));
    expect(useRegulationStore.getState().currentFile?.id).toBe('file-b');
    expect(useUIStore.getState().openTabs.some(tab => tab.type === 'regulation' && tab.regulationFileId === 'file-b')).toBe(true);
  });

  it('does not retain evidence or report success when evidence storage fails', async () => {
    const { handlers } = installAPI();
    const existingEvidence = {
      id: crypto.randomUUID(), articleId: 'article-a', fileName: 'existing.pdf', sha256: 'd'.repeat(64),
      byteSize: 12, mimeType: 'application/pdf', note: 'existing', createdAt: Date.now(),
    };
    useDocumentImportStore.setState({ evidenceArticleId: 'article-a', evidence: [existingEvidence] });
    handlers.addArticleEvidence.mockResolvedValue({ success: false, error: '证据存储失败', code: 'DATABASE_ERROR' });

    await expect(useDocumentImportStore.getState().addEvidence({
      articleId: 'article-a', fileName: 'new.pdf', bytes: new Uint8Array([1]),
    })).rejects.toThrow('证据存储失败');

    expect(useDocumentImportStore.getState().evidence).toEqual([existingEvidence]);
  });

  it('keeps manually added clauses unanchored and clears anchors after content edits', async () => {
    const draft = parsedBundle().draft;
    const reviewJob = job({ status: 'needs_review', draft, checkpoints: [{
      stage: PARSED_DOCUMENT_CHECKPOINT_STAGE, value: parsedBundle().checkpoint, completed: true, attempt: 1, updatedAt: Date.now(),
    }] });
    const { handlers } = installAPI([reviewJob]);
    useDocumentImportStore.setState({ selectedJob: reviewJob });
    const view = render(<DocumentReview job={reviewJob} onBack={() => undefined} />);

    expect(await view.findByRole('button', { name: /#1 · 有来源定位/ })).toBeTruthy();
    fireEvent.click(view.getByRole('button', { name: '+ 人工新增' }));
    expect(view.getByRole('button', { name: /#2 · 未定位/ })).toBeTruthy();
    expect(handlers.commitDocumentImport).not.toHaveBeenCalled();

    fireEvent.click(view.getByRole('button', { name: /#1 · 有来源定位/ }));
    fireEvent.change(view.container.querySelector('textarea')!, { target: { value: '经过人工更改的条款内容。' } });
    expect(view.getByRole('button', { name: /#1 · 未定位/ })).toBeTruthy();
  });
});
