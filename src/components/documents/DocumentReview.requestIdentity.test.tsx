import React from 'react';
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ElectronAPI } from '../../contracts/electronApi';
import type { DocumentDraft, ImportJob } from '../../contracts/documents';
import { applyCompanySession } from '../../renderer/api/companySession';
import { useDocumentImportStore } from '../../store/documentImportStore';
import * as ui from '../ui';
import DocumentReview from './DocumentReview';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(resolvePromise => { resolve = resolvePromise; });
  return { promise, resolve };
}

const now = Date.now();
const jobId = crypto.randomUUID();
const draft: DocumentDraft = {
  metadata: { regulationName: '保存隔离测试', publishOrg: null, publishDate: null, effectiveDate: null },
  clauses: [{ id: crypto.randomUUID(), articleNumber: '第一条', content: '当前草稿条款。' }],
  parserVersion: 'test-v1',
};
const reviewJob: ImportJob = {
  id: jobId, companyId: 'review-company', fileName: 'review.docx', fileType: 'docx', sourceHash: 'a'.repeat(64),
  status: 'needs_review', progress: 1, attempt: 2, draft, createdAt: now, updatedAt: now,
};

const handlers = {
  getDocumentOriginal: vi.fn(async () => ({ success: true as const, data: {
    jobId, fileName: reviewJob.fileName, fileType: 'docx' as const, sourceHash: reviewJob.sourceHash, bytes: new Uint8Array([0x50, 0x4b]),
  } })),
  saveDocumentDraft: vi.fn<ElectronAPI['saveDocumentDraft']>(),
};

let revision = 1000;

beforeEach(async () => {
  await applyCompanySession({ companyId: 'review-company', revision: ++revision });
  window.electronAPI = handlers as unknown as ElectronAPI;
  useDocumentImportStore.setState({ selectedJob: reviewJob, workspaceOpen: true });
  handlers.saveDocumentDraft.mockReset();
});

afterEach(async () => {
  cleanup();
  vi.restoreAllMocks();
  await applyCompanySession({ companyId: 'review-cleanup', revision: ++revision });
});

describe('DocumentReview request identity', () => {
  it('does not show save success when the company changes before IPC resolves', async () => {
    const pendingSave = deferred<Awaited<ReturnType<ElectronAPI['saveDocumentDraft']>>>();
    handlers.saveDocumentDraft.mockReturnValue(pendingSave.promise);
    const toast = vi.spyOn(ui, 'toast');
    const view = render(<DocumentReview job={reviewJob} onBack={() => undefined} />);
    fireEvent.click(view.getByRole('button', { name: '保存核对稿' }));
    await waitFor(() => expect(handlers.saveDocumentDraft).toHaveBeenCalledWith(expect.objectContaining({ id: jobId, attempt: 2 })));

    await act(async () => {
      await applyCompanySession({ companyId: 'review-company-b', revision: ++revision });
      pendingSave.resolve({ success: true, data: { ...reviewJob, draft, updatedAt: Date.now() } });
      await Promise.resolve();
    });

    expect(toast).not.toHaveBeenCalledWith('核对稿已保存，可稍后继续。', 'success');
    expect(useDocumentImportStore.getState().selectedJob).toBeNull();
    expect(useDocumentImportStore.getState().error).toBeNull();
  });

  it('keeps a failed save visible as an error without reporting success', async () => {
    handlers.saveDocumentDraft.mockResolvedValue({ success: false, error: '保存失败', code: 'DATABASE_ERROR' });
    const toast = vi.spyOn(ui, 'toast');
    const view = render(<DocumentReview job={reviewJob} onBack={() => undefined} />);
    fireEvent.click(view.getByRole('button', { name: '保存核对稿' }));

    await waitFor(() => expect(useDocumentImportStore.getState().error).toBe('保存失败'));
    expect(toast).not.toHaveBeenCalledWith('核对稿已保存，可稍后继续。', 'success');
  });
});
