import React from 'react';
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ElectronAPI } from '../../contracts/electronApi';
import type { DocumentDraft, ImportJob, ParsedDocumentCheckpoint } from '../../contracts/documents';
import { PARSED_DOCUMENT_CHECKPOINT_STAGE } from '../../contracts/documents';
import DocumentWorkspace from './DocumentWorkspace';
import DocumentSearchPanel from './DocumentSearchPanel';
import ArticleSourcePanel from './ArticleSourcePanel';
import { applyCompanySession } from '../../renderer/api/companySession';
import { useCompanyStore } from '../../store/companyStore';
import { useDocumentImportStore } from '../../store/documentImportStore';
import { useGraphStore } from '../../store/graphStore';
import { useRegulationStore } from '../../store/regulationStore';
import type { DocumentArticleSearchPage } from '../../contracts/documents';
import type { RegulationArticle } from '../../types';

const normalizedText = '前言\n\n第一条 示例来源文本。';
const now = Date.now();
const importId = crypto.randomUUID();
const clauseId = crypto.randomUUID();

const draft: DocumentDraft = {
  metadata: { regulationName: '示例法规', publishOrg: '示例机构', publishDate: null, effectiveDate: null },
  clauses: [{
    id: clauseId,
    articleNumber: '第一条',
    title: '来源示例',
    content: '已持久化的核对草稿条款。',
    sourceAnchor: { kind: 'docx', paragraphStart: 2, paragraphEnd: 2, textStart: 4, textEnd: normalizedText.length },
  }],
  parserVersion: 'renderer-import-v1',
};

const checkpoint: ParsedDocumentCheckpoint = {
  version: 1,
  parserVersion: 'renderer-import-v1',
  normalizedText,
  blocks: [
    { kind: 'docx', paragraph: 1, textStart: 0, textEnd: 2 },
    { kind: 'docx', paragraph: 2, textStart: 4, textEnd: normalizedText.length },
  ],
};

const detail: ImportJob = {
  id: importId,
  companyId: 'workspace-company',
  fileName: '示例法规.docx',
  fileType: 'docx',
  sourceHash: 'a'.repeat(64),
  status: 'needs_review',
  progress: 1,
  stage: 'needs_review',
  attempt: 1,
  checkpoints: [{ stage: PARSED_DOCUMENT_CHECKPOINT_STAGE, value: checkpoint, completed: true, attempt: 1, updatedAt: now }],
  draft,
  createdAt: now,
  updatedAt: now,
};

const summary: ImportJob = {
  id: detail.id,
  companyId: detail.companyId,
  fileName: detail.fileName,
  fileType: detail.fileType,
  sourceHash: detail.sourceHash,
  status: 'needs_review',
  progress: 1,
  stage: '等待人工核对',
  attempt: detail.attempt,
  createdAt: detail.createdAt,
  updatedAt: now + 10,
};

const regulationFile = {
  id: 'committed-regulation',
  fileName: detail.fileName,
  fileType: 'docx' as const,
  uploadTime: now,
  vaultFilePath: 'regulations/example.md',
  regulationName: draft.metadata.regulationName,
  publishOrg: '示例机构',
  publishDate: '',
  effectiveDate: '',
  articleCount: 1,
  categoryId: null,
  categoryName: null,
  categoryConfidence: null,
  categoryManuallySet: false,
  complianceRate: 0,
  compliantCount: 0,
  nonCompliantCount: 0,
  notApplicableCount: 0,
  unjudgedCount: 1,
  autoJudgedCount: 0,
  manualJudgedCount: 0,
};

const handlers = {
  getDocumentImports: vi.fn(async () => ({ success: true as const, data: [summary] })),
  getDocumentImport: vi.fn(async () => ({ success: true as const, data: detail })),
  getDocumentOriginal: vi.fn(async () => ({ success: true as const, data: {
    jobId: importId,
    fileName: detail.fileName,
    fileType: 'docx' as const,
    sourceHash: detail.sourceHash,
    bytes: new Uint8Array([0x50, 0x4b]),
  } })),
  saveDocumentDraft: vi.fn(async (input: { draft: DocumentDraft }) => ({
    success: true as const,
    data: { ...detail, draft: input.draft, updatedAt: Date.now() },
  })),
  commitDocumentImport: vi.fn(async () => ({
    success: true as const,
    data: { job: { ...detail, status: 'completed' as const, updatedAt: Date.now() }, file: regulationFile },
  })),
  getRegulationFiles: vi.fn(async () => ({ success: true as const, data: [regulationFile] })),
  getArticles: vi.fn(async () => ({ success: true as const, data: [] })),
};

let revision = 500;

beforeEach(async () => {
  await applyCompanySession({ companyId: 'workspace-company', revision: ++revision });
  window.electronAPI = handlers as unknown as ElectronAPI;
  useCompanyStore.setState({
    activeCompany: {
      id: 'workspace-company', name: '核对企业', industry: '', contactPerson: '', contactEmail: '', dataPath: '', createdAt: now,
    },
  });
  useDocumentImportStore.setState({ workspaceOpen: true });
  vi.clearAllMocks();
});

afterEach(async () => {
  cleanup();
  await applyCompanySession({ companyId: 'workspace-cleanup', revision: ++revision });
  useCompanyStore.setState({ activeCompany: null });
});

describe('DocumentWorkspace task detail selection', () => {
  it('uses the full detail behind a summary row to show source-backed clauses, save, and explicitly commit', async () => {
    const view = render(<DocumentWorkspace />);
    await waitFor(() => expect(handlers.getDocumentImports).toHaveBeenCalledOnce());

    // Summaries intentionally contain neither draft nor checkpoints; the detail is fetched on continue.
    expect(view.queryByText('已持久化的核对草稿条款。')).toBeNull();
    fireEvent.click(view.getByRole('button', { name: '继续核对' }));

    expect(await view.findByText('已持久化的核对草稿条款。')).toBeTruthy();
    expect((await view.findAllByText('第一条 示例来源文本。')).length).toBeGreaterThanOrEqual(1);
    expect(view.getByText('提取段 2')).toBeTruthy();

    fireEvent.click(view.getByRole('button', { name: '保存核对稿' }));
    await waitFor(() => expect(handlers.saveDocumentDraft).toHaveBeenCalledWith(expect.objectContaining({ id: importId, attempt: 1, draft })));

    fireEvent.click(view.getByRole('button', { name: '确认入库' }));
    const confirmButtons = await view.findAllByRole('button', { name: '确认入库' });
    fireEvent.click(confirmButtons[confirmButtons.length - 1]);
    await waitFor(() => expect(handlers.commitDocumentImport).toHaveBeenCalledWith(expect.objectContaining({ id: importId, attempt: 1, draft })));
    await waitFor(() => expect(useDocumentImportStore.getState().workspaceOpen).toBe(false));
  });

  it('keeps an edited draft when the selected task is temporarily hidden', async () => {
    const view = render(<DocumentWorkspace />);
    fireEvent.click(await view.findByRole('button', { name: '继续核对' }));
    const field = await view.findByPlaceholderText('法规名称 *');
    fireEvent.change(field, { target: { value: '本地草稿编辑' } });

    fireEvent.click(view.getByRole('button', { name: '返回任务' }));
    fireEvent.click(view.getByRole('button', { name: '全库搜索' }));
    fireEvent.click(view.getByRole('button', { name: '导入任务' }));
    fireEvent.click(view.getByRole('button', { name: '继续核对' }));

    expect((view.getByPlaceholderText('法规名称 *') as HTMLInputElement).value).toBe('本地草稿编辑');
    expect(handlers.getDocumentImport).toHaveBeenCalledOnce();
  });

  it('shows the original and its location after the checkpoint request completes', async () => {
    const article = {
      id: clauseId, regulationFileId: regulationFile.id, articleNumber: '第一条',
      content: draft.clauses[0].content, sourceAnchor: draft.clauses[0].sourceAnchor,
    } as RegulationArticle;
    let resolveCheckpoint!: (value: { success: true; data: ImportJob }) => void;
    handlers.getDocumentImport.mockReturnValueOnce(new Promise(resolve => { resolveCheckpoint = resolve; }));
    const view = render(<ArticleSourcePanel article={article} />);

    fireEvent.click(view.getByRole('button', { name: '查看原文来源' }));
    await waitFor(() => expect(handlers.getDocumentImport).toHaveBeenCalledWith(importId));
    expect(view.getByRole('status').textContent).toMatch(/正在读取/);
    await act(async () => resolveCheckpoint({ success: true, data: detail }));

    expect(await view.findByText('提取段 2')).toBeTruthy();
    expect(view.queryByRole('status')).toBeNull();
  });
});

describe('DocumentSearchPanel request identity', () => {
  function showSearchResults() {
    const files = [
      { ...regulationFile, id: 'first-regulation', regulationName: '法规甲' },
      { ...regulationFile, id: 'second-regulation', regulationName: '法规乙' },
    ];
    const articles = files.map((file, index) => ({
      id: `article-${index}`, regulationFileId: file.id, articleNumber: '第一条', content: file.regulationName,
    } as RegulationArticle));
    const result: DocumentArticleSearchPage = {
      items: articles.map((article, index) => ({
        article, regulationFileId: files[index].id, regulationName: files[index].regulationName,
        articleNumber: article.articleNumber, title: '', content: article.content,
      })),
      offset: 0, limit: 20, page: 1, total: 2, hasMore: false,
    };
    window.electronAPI = {
      ...handlers,
      getRegulationFiles: async () => ({ success: true, data: files }),
      getArticles: async fileId => ({
        success: true, data: articles.filter(article => article.regulationFileId === fileId),
      }),
    } as unknown as ElectronAPI;
    useDocumentImportStore.setState({ searchPage: result });
    const view = render(<DocumentSearchPanel />);
    return { articles, openButtons: view.getAllByRole('button', { name: '打开并定位' }) };
  }

  it('navigates only to the latest search result requested', async () => {
    const { articles, openButtons } = showSearchResults();
    fireEvent.click(openButtons[0]);
    fireEvent.click(openButtons[1]);
    await waitFor(() => expect(useGraphStore.getState().scrollToArticleId).toBe(articles[1].id));
    expect(useRegulationStore.getState().currentFile?.id).toBe(articles[1].regulationFileId);
  });

  it('does not navigate when manually closed during a request', async () => {
    const { openButtons } = showSearchResults();
    fireEvent.click(openButtons[0]);
    await act(async () => useDocumentImportStore.getState().setWorkspaceOpen(false));
    expect(useGraphStore.getState().scrollToArticleId).toBeNull();
    expect(useRegulationStore.getState().currentFile).toBeNull();
  });
});
