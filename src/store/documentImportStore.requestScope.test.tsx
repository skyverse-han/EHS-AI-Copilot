import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ElectronAPI, IPCResult } from '../contracts/electronApi';
import type { ArticleEvidence, DocumentArticleSearchPage, DocumentCommitResult, DocumentOriginal, ImportJob } from '../contracts/documents';
import { applyCompanySession } from '../renderer/api/companySession';
import { useDocumentImportStore } from './documentImportStore';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

const timestamp = Date.now();
const jobX: ImportJob = {
  id: crypto.randomUUID(), companyId: 'request-company', fileName: 'x.pdf', fileType: 'pdf', sourceHash: 'a'.repeat(64),
  status: 'needs_review', progress: 1, attempt: 1, createdAt: timestamp, updatedAt: timestamp,
};
const jobY: ImportJob = { ...jobX, id: crypto.randomUUID(), fileName: 'y.pdf', updatedAt: timestamp + 1 };

function evidence(id: string, articleId: string): ArticleEvidence {
  return { id, articleId, fileName: `${articleId}.pdf`, sha256: 'b'.repeat(64), byteSize: 1, mimeType: 'application/pdf', note: '', createdAt: timestamp };
}

function original(id: string): DocumentOriginal {
  return { jobId: id, fileName: `${id}.pdf`, fileType: 'pdf', sourceHash: 'c'.repeat(64), bytes: new Uint8Array([1]) };
}

const handlers = {
  getDocumentImport: vi.fn<ElectronAPI['getDocumentImport']>(),
  getDocumentOriginal: vi.fn<ElectronAPI['getDocumentOriginal']>(),
  listArticleEvidence: vi.fn<ElectronAPI['listArticleEvidence']>(),
  addArticleEvidence: vi.fn<ElectronAPI['addArticleEvidence']>(),
  searchArticles: vi.fn<ElectronAPI['searchArticles']>(),
  commitDocumentImport: vi.fn<ElectronAPI['commitDocumentImport']>(),
};

let revision = 800;

beforeEach(async () => {
  await applyCompanySession({ companyId: 'request-company', revision: ++revision });
  window.electronAPI = handlers as unknown as ElectronAPI;
  vi.clearAllMocks();
  handlers.getDocumentImport.mockImplementation(async id => ({ success: true, data: id === jobX.id ? jobX : jobY }));
  handlers.getDocumentOriginal.mockImplementation(async reference => ({ success: true, data: original(reference.id) }));
  handlers.listArticleEvidence.mockResolvedValue({ success: true, data: [] });
  handlers.addArticleEvidence.mockImplementation(async input => ({ success: true, data: evidence(crypto.randomUUID(), input.articleId) }));
  handlers.searchArticles.mockResolvedValue({ success: true, data: { items: [], total: 0, page: 1, limit: 20, offset: 0, hasMore: false } });
});

afterEach(async () => {
  await applyCompanySession({ companyId: 'request-cleanup', revision: ++revision });
});

describe('document store same-company request fencing', () => {
  it('keeps the latest task when an older detail succeeds or fails later', async () => {
    const lateSuccess = deferred<IPCResult<ImportJob>>();
    const lateFailure = deferred<IPCResult<ImportJob>>();
    handlers.getDocumentImport.mockImplementation(async id => {
      if (id === jobX.id) return lateSuccess.promise;
      if (id === 'failed-x') return lateFailure.promise as Promise<IPCResult<ImportJob>>;
      return { success: true, data: jobY };
    });

    const first = useDocumentImportStore.getState().openJob(jobX.id);
    const second = useDocumentImportStore.getState().openJob(jobY.id);
    await second;
    lateSuccess.resolve({ success: true, data: jobX });
    await first;
    expect(useDocumentImportStore.getState().selectedJob?.id).toBe(jobY.id);

    const oldFailure = useDocumentImportStore.getState().openJob('failed-x');
    const newest = useDocumentImportStore.getState().openJob(jobY.id);
    await newest;
    lateFailure.resolve({ success: false, error: '旧任务读取失败', code: 'DATABASE_ERROR' });
    await oldFailure;
    expect(useDocumentImportStore.getState().selectedJob?.id).toBe(jobY.id);
    expect(useDocumentImportStore.getState().error).toBeNull();
  });

  it('keeps the latest original when an older read succeeds or fails later', async () => {
    const oldSuccess = deferred<IPCResult<DocumentOriginal>>();
    const oldFailure = deferred<IPCResult<DocumentOriginal>>();
    handlers.getDocumentOriginal.mockImplementation(async reference => {
      if (reference.id === jobX.id) return oldSuccess.promise;
      if (reference.id === 'old-failure') return oldFailure.promise as Promise<IPCResult<DocumentOriginal>>;
      return { success: true, data: original(jobY.id) };
    });

    const first = useDocumentImportStore.getState().loadOriginal({ kind: 'job', id: jobX.id });
    const second = useDocumentImportStore.getState().loadOriginal({ kind: 'job', id: jobY.id });
    await second;
    oldSuccess.resolve({ success: true, data: original(jobX.id) });
    await first;
    expect(useDocumentImportStore.getState().original?.jobId).toBe(jobY.id);

    const lateFail = useDocumentImportStore.getState().loadOriginal({ kind: 'job', id: 'old-failure' });
    await useDocumentImportStore.getState().loadOriginal({ kind: 'job', id: jobY.id });
    oldFailure.resolve({ success: false, error: '旧原文读取失败', code: 'FILE_NOT_FOUND' });
    await lateFail;
    expect(useDocumentImportStore.getState().original?.jobId).toBe(jobY.id);
    expect(useDocumentImportStore.getState().error).toBeNull();
  });

  it('does not let an older evidence success or failure replace the selected article list', async () => {
    const lateSuccess = deferred<IPCResult<ArticleEvidence[]>>();
    const lateFailure = deferred<IPCResult<ArticleEvidence[]>>();
    handlers.listArticleEvidence.mockImplementation(async articleId => {
      if (articleId === 'article-x') return lateSuccess.promise;
      if (articleId === 'failed-x') return lateFailure.promise;
      return { success: true, data: [evidence('evidence-y', 'article-y')] };
    });

    const first = useDocumentImportStore.getState().loadEvidence('article-x');
    await useDocumentImportStore.getState().loadEvidence('article-y');
    lateSuccess.resolve({ success: true, data: [evidence('evidence-x', 'article-x')] });
    await first;
    expect(useDocumentImportStore.getState().evidenceArticleId).toBe('article-y');
    expect(useDocumentImportStore.getState().evidence.map(item => item.id)).toEqual(['evidence-y']);

    const oldFailure = useDocumentImportStore.getState().loadEvidence('failed-x');
    await useDocumentImportStore.getState().loadEvidence('article-y');
    lateFailure.resolve({ success: false, error: '旧条款证据读取失败', code: 'DATABASE_ERROR' });
    await oldFailure;
    expect(useDocumentImportStore.getState().evidenceArticleId).toBe('article-y');
    expect(useDocumentImportStore.getState().evidence.map(item => item.id)).toEqual(['evidence-y']);
    expect(useDocumentImportStore.getState().error).toBeNull();
  });

  it('ignores old search results and errors after a newer query has completed', async () => {
    const oldSuccess = deferred<IPCResult<DocumentArticleSearchPage>>();
    const oldFailure = deferred<IPCResult<DocumentArticleSearchPage>>();
    handlers.searchArticles.mockImplementation((query) => {
      if (query === 'old success') return oldSuccess.promise;
      if (query === 'old failure') return oldFailure.promise;
      return Promise.resolve({ success: true, data: { items: [], total: 1, page: 1, limit: 20, offset: 0, hasMore: false } });
    });

    const lateSuccess = useDocumentImportStore.getState().search('old success');
    await useDocumentImportStore.getState().search('current query');
    oldSuccess.resolve({ success: true, data: { items: [], total: 99, page: 1, limit: 20, offset: 0, hasMore: false } });
    await lateSuccess;
    expect(useDocumentImportStore.getState().searchPage?.total).toBe(1);

    const lateFailure = useDocumentImportStore.getState().search('old failure');
    await useDocumentImportStore.getState().search('current query');
    oldFailure.resolve({ success: false, error: '旧搜索失败', code: 'DATABASE_ERROR' });
    await lateFailure;
    expect(useDocumentImportStore.getState().searchPage?.total).toBe(1);
    expect(useDocumentImportStore.getState().error).toBeNull();
  });

  it('does not prepend an A evidence result after the panel has moved to article B', async () => {
    const lateAdd = deferred<IPCResult<ArticleEvidence>>();
    handlers.addArticleEvidence.mockReturnValue(lateAdd.promise);
    await useDocumentImportStore.getState().loadEvidence('article-a');
    const add = useDocumentImportStore.getState().addEvidence({ articleId: 'article-a', fileName: 'a.pdf', bytes: new Uint8Array([1]) });
    await useDocumentImportStore.getState().loadEvidence('article-b');
    lateAdd.resolve({ success: true, data: evidence('late-a', 'article-a') });
    await add;
    expect(useDocumentImportStore.getState().evidenceArticleId).toBe('article-b');
    expect(useDocumentImportStore.getState().evidence).toEqual([]);
  });

  it('does not let a completed old-task commit replace the newly selected task', async () => {
    const pendingCommit = deferred<IPCResult<DocumentCommitResult>>();
    handlers.commitDocumentImport.mockReturnValue(pendingCommit.promise);
    useDocumentImportStore.setState({ selectedJob: jobX, workspaceOpen: true });

    const commit = useDocumentImportStore.getState().commitJob(jobX.id);
    useDocumentImportStore.setState({ selectedJob: jobY });
    pendingCommit.resolve({
      success: true,
      data: { job: { ...jobX, status: 'completed', updatedAt: timestamp + 10 }, file: {} as DocumentCommitResult['file'] },
    });
    await commit;

    expect(useDocumentImportStore.getState().selectedJob?.id).toBe(jobY.id);
    expect(useDocumentImportStore.getState().workspaceOpen).toBe(true);
  });
});
