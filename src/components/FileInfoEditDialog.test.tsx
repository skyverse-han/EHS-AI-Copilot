import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ElectronAPI, IPCResult } from '../contracts/electronApi';
import { applyCompanySession, getCurrentCompanySession } from '../renderer/api/companySession';
import { useRegulationStore } from '../store/regulationStore';
import type { RegulationArticle, RegulationFile } from '../types';
import FileInfoEditDialog from './FileInfoEditDialog';

const file: RegulationFile = {
  id: 'file-a', fileName: 'sample.pdf', fileType: 'pdf', uploadTime: 1, vaultFilePath: 'sample.md',
  regulationName: '旧法规名称', publishOrg: '发布单位', publishDate: '2026年1月2日', effectiveDate: '',
  articleCount: 1, categoryId: null, categoryName: null, categoryConfidence: null,
  categoryManuallySet: false, complianceRate: 0, compliantCount: 0, nonCompliantCount: 0,
  notApplicableCount: 0, unjudgedCount: 1, autoJudgedCount: 0, manualJudgedCount: 0,
};

const article: RegulationArticle = {
  id: 'article-a', regulationFileId: file.id, articleNumber: '第一条', title: '',
  content: '用于核对统计的条款', contentHash: 'synthetic', isCompliant: null,
  judgmentMethod: 'pending_review', judgmentTime: null, judgmentConfidence: null,
};

function deferredResult() {
  let resolve!: (result: IPCResult<void>) => void;
  const promise = new Promise<IPCResult<void>>(settle => { resolve = settle; });
  return { promise, resolve };
}

function editFile(onSave = vi.fn()) {
  function OpenDialog() {
    const activeFile = useRegulationStore(state => state.currentFile);
    return <FileInfoEditDialog file={activeFile} isOpen onClose={() => {}} onSave={onSave} />;
  }
  render(<OpenDialog />);
  const input = screen.getByLabelText('法规名称') as HTMLInputElement;
  fireEvent.change(input, { target: { value: '编辑后的法规名称' } });
  return { input, onSave };
}

function selectFile(activeFile = file) {
  useRegulationStore.setState({
    currentFile: activeFile, regulationFiles: [activeFile], articles: [article],
    articlesMap: { [file.id]: [article] },
  });
}

beforeEach(async () => {
  await applyCompanySession({ companyId: 'metadata-company-a', revision: getCurrentCompanySession().revision + 1 });
  selectFile();
});
afterEach(cleanup);

it('中文发布日期显示为日期框能接受的年月日', () => {
  render(<FileInfoEditDialog file={file} isOpen onClose={() => {}} onSave={() => {}} />);
  expect(screen.getByLabelText('发布日期')).toHaveValue('2026-01-02');
});

it('保留编辑输入及改名保存期间刚返回的评价统计', async () => {
  const assessment = deferredResult();
  const metadata = deferredResult();
  const updateRegulationFile = vi.fn(() => metadata.promise);
  window.electronAPI = {
    updateArticleStatus: () => assessment.promise,
    updateRegulationFile,
  } as unknown as ElectronAPI;
  const { input, onSave } = editFile();
  const assessing = useRegulationStore.getState().updateArticleStatus(article.id, true);
  fireEvent.click(screen.getByRole('button', { name: '保存' }));
  expect(updateRegulationFile).toHaveBeenCalledWith({ id: file.id, regulationName: '编辑后的法规名称' });

  await act(async () => {
    assessment.resolve({ success: true, data: undefined });
    await assessing;
  });
  expect(input.value).toBe('编辑后的法规名称');
  expect(useRegulationStore.getState().currentFile?.complianceRate).toBe(100);

  await act(async () => metadata.resolve({ success: true, data: undefined }));
  await waitFor(() => expect(onSave).toHaveBeenCalledOnce());
  const { currentFile, regulationFiles } = useRegulationStore.getState();
  const expected = {
    regulationName: '编辑后的法规名称', publishDate: file.publishDate, complianceRate: 100,
    articleCount: 1, compliantCount: 1, nonCompliantCount: 0, notApplicableCount: 0,
    unjudgedCount: 0, manualJudgedCount: 1, autoJudgedCount: 0,
  };
  expect(currentFile).toMatchObject(expected);
  expect(regulationFiles[0]).toMatchObject(expected);
});

it('切换企业后忽略旧保存的回复，即使新企业同 ID 文件仍在显示', async () => {
  const metadata = deferredResult();
  window.electronAPI = { updateRegulationFile: () => metadata.promise } as unknown as ElectronAPI;
  const { onSave } = editFile();
  fireEvent.click(screen.getByRole('button', { name: '保存' }));

  await act(async () => {
    await applyCompanySession({ companyId: 'metadata-company-b', revision: getCurrentCompanySession().revision + 1 });
    selectFile({ ...file, regulationName: '乙企业法规', complianceRate: 38 });
    metadata.resolve({ success: true, data: undefined });
  });

  expect(onSave).not.toHaveBeenCalled();
  expect(useRegulationStore.getState().currentFile).toMatchObject({ regulationName: '乙企业法规', complianceRate: 38 });
  expect(useRegulationStore.getState().regulationFiles[0]).toMatchObject({ regulationName: '乙企业法规' });
});
