import React from 'react';
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ElectronAPI } from '../../contracts/electronApi';
import type { ArticleEvidence } from '../../contracts/documents';
import { applyCompanySession } from '../../renderer/api/companySession';
import { useDocumentImportStore } from '../../store/documentImportStore';
import ArticleEvidencePanel from './ArticleEvidencePanel';

const entryX: ArticleEvidence = {
  id: 'evidence-x', articleId: 'article-x', fileName: 'x-only.pdf', sha256: 'a'.repeat(64),
  byteSize: 10, mimeType: 'application/pdf', note: '', createdAt: Date.now(),
};
const entryY: ArticleEvidence = {
  id: 'evidence-y', articleId: 'article-y', fileName: 'y-only.pdf', sha256: 'b'.repeat(64),
  byteSize: 12, mimeType: 'application/pdf', note: '', createdAt: Date.now(),
};

const handlers = {
  listArticleEvidence: vi.fn(() => new Promise(() => undefined)),
  deleteArticleEvidence: vi.fn(async () => ({ success: true as const, data: undefined })),
};

let revision = 900;

beforeEach(async () => {
  await applyCompanySession({ companyId: 'evidence-company', revision: ++revision });
  window.electronAPI = handlers as unknown as ElectronAPI;
  vi.clearAllMocks();
});

afterEach(async () => {
  cleanup();
  await applyCompanySession({ companyId: 'evidence-cleanup', revision: ++revision });
});

describe('ArticleEvidencePanel article isolation', () => {
  it('hides evidence from another article and only deletes the visible article attachment', async () => {
    const view = render(<ArticleEvidencePanel articleId="article-y" />);
    await waitFor(() => expect(handlers.listArticleEvidence).toHaveBeenCalledWith('article-y'));

    act(() => useDocumentImportStore.setState({ evidenceArticleId: 'article-y', evidence: [entryX, entryY] }));
    expect(view.getByText('y-only.pdf')).toBeTruthy();
    expect(view.queryByText('x-only.pdf')).toBeNull();

    fireEvent.click(view.getByRole('button', { name: '删除' }));
    await waitFor(() => expect(handlers.deleteArticleEvidence).toHaveBeenCalledWith('evidence-y'));
    expect(useDocumentImportStore.getState().evidence).toEqual([]);
  });
});
