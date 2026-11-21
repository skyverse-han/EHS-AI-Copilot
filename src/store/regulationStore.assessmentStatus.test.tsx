import { beforeEach, describe, expect, it, vi } from 'vitest';
import { waitFor } from '@testing-library/react';
import type { AssessmentStatus } from '../domain/compliance';
import { applyCompanySession, getCurrentCompanySession } from '../renderer/api/companySession';
import { useRegulationStore } from './regulationStore';
import type { RegulationArticle, RegulationFile } from '../types';

type StoredArticle = RegulationArticle & { assessmentStatus: AssessmentStatus };

function regulationFile(id = 'file-a'): RegulationFile {
  return {
    id,
    fileName: 'regulation.pdf',
    fileType: 'pdf',
    uploadTime: 1,
    vaultFilePath: 'regulation.md',
    regulationName: '测试法规',
    publishOrg: '',
    publishDate: '',
    effectiveDate: '',
    articleCount: 5,
    categoryId: null,
    categoryName: null,
    categoryConfidence: null,
    categoryManuallySet: false,
    complianceRate: 60,
    compliantCount: 2,
    nonCompliantCount: 1,
    notApplicableCount: 0,
    unjudgedCount: 2,
    autoJudgedCount: 0,
    manualJudgedCount: 0,
  };
}

function article(
  id: string,
  status: AssessmentStatus,
  method: RegulationArticle['judgmentMethod'],
  regulationFileId = 'file-a',
): StoredArticle {
  const isCompliant = status === 'compliant'
    ? true
    : status === 'non_compliant'
      ? false
      : status === 'not_applicable'
        ? 'not_applicable'
        : null;
  return {
    id,
    regulationFileId,
    articleNumber: id,
    title: id,
    content: `${id} content`,
    contentHash: `${id}-hash`,
    isCompliant,
    assessmentStatus: status,
    judgmentMethod: method,
    judgmentTime: status === 'unassessed' ? null : 1,
    judgmentConfidence: null,
  };
}

function testArticles(): StoredArticle[] {
  const batchNull = article('batch-null', 'compliant', 'auto');
  batchNull.judgmentConfidence = 84;
  return [
    article('compliant', 'compliant', 'manual'),
    article('non-compliant', 'non_compliant', 'auto'),
    article('single-na', 'unassessed', 'pending_review'),
    article('batch-na', 'unassessed', 'pending_review'),
    batchNull,
  ];
}

function setArticles(articles: StoredArticle[]) {
  const file = regulationFile();
  useRegulationStore.setState({
    regulationFiles: [file],
    currentFile: file,
    articles,
    articlesMap: { [file.id]: articles },
    error: null,
  });
}

function electronApi(): Record<string, any> {
  return window.electronAPI as unknown as Record<string, any>;
}

function assess(status: boolean | null | 'not_applicable'): AssessmentStatus {
  if (status === true) return 'compliant';
  if (status === false) return 'non_compliant';
  return status === 'not_applicable' ? 'not_applicable' : 'unassessed';
}

function currentArticles(): StoredArticle[] {
  return useRegulationStore.getState().articles as StoredArticle[];
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(resolvePromise => { resolve = resolvePromise; });
  return { promise, resolve };
}

describe('regulationStore 手工评价四态持久化', () => {
  beforeEach(async () => {
    const current = getCurrentCompanySession();
    await applyCompanySession({ companyId: 'company-a', revision: current.revision + 1 });
  });

  it('单条与批量评价传递原状态和 manual，更新缓存统计并可从持久层重载', async () => {
    const initial = testArticles();
    let persisted = initial.map(item => ({ ...item }));
    const persist = (articleIds: string[], status: boolean | null | 'not_applicable', method: string) => {
      persisted = persisted.map(item => articleIds.includes(item.id)
        ? {
          ...item,
          isCompliant: status,
          assessmentStatus: assess(status),
          judgmentMethod: status === null
            ? 'pending_review'
            : method as RegulationArticle['judgmentMethod'],
          judgmentTime: Date.now(),
          judgmentConfidence: null,
        }
        : item);
    };
    const api = electronApi();
    api.updateArticleStatus = vi.fn(async (id: string, status: boolean | null | 'not_applicable', method: string) => {
      persist([id], status, method);
      return { success: true };
    });
    api.batchUpdateArticleStatus = vi.fn(async (ids: string[], status: boolean | null | 'not_applicable', method: string) => {
      persist(ids, status, method);
      return { success: true };
    });
    api.getArticles = vi.fn(async () => ({ success: true, data: persisted.map(item => ({ ...item })) }));
    setArticles(initial);

    const store = useRegulationStore.getState();
    await store.updateArticleStatus('single-na', 'not_applicable');
    await store.batchUpdateStatus(['batch-na'], 'not_applicable');
    await store.batchUpdateStatus(['batch-null'], null);

    expect(api.updateArticleStatus).toHaveBeenCalledWith('single-na', 'not_applicable', 'manual');
    expect(api.batchUpdateArticleStatus).toHaveBeenNthCalledWith(1, ['batch-na'], 'not_applicable', 'manual');
    expect(api.batchUpdateArticleStatus).toHaveBeenNthCalledWith(2, ['batch-null'], null, 'manual');

    const byId = Object.fromEntries(currentArticles().map(item => [item.id, item]));
    expect(byId['single-na']).toMatchObject({
      isCompliant: 'not_applicable', assessmentStatus: 'not_applicable', judgmentMethod: 'manual',
    });
    expect(byId['batch-na']).toMatchObject({
      isCompliant: 'not_applicable', assessmentStatus: 'not_applicable', judgmentMethod: 'manual',
    });
    expect(byId['batch-null']).toMatchObject({
      isCompliant: null,
      assessmentStatus: 'unassessed',
      judgmentMethod: 'pending_review',
      judgmentConfidence: null,
    });
    for (const id of ['single-na', 'batch-na', 'batch-null']) {
      expect(byId[id].judgmentTime).toEqual(expect.any(Number));
      expect(byId[id].judgmentTime).toBeGreaterThan(0);
    }
    expect(useRegulationStore.getState().articlesMap['file-a']).toEqual(currentArticles());

    const updatedFile = useRegulationStore.getState().currentFile!;
    expect(updatedFile).toMatchObject({
      articleCount: 5,
      compliantCount: 1,
      nonCompliantCount: 1,
      notApplicableCount: 2,
      unjudgedCount: 1,
      autoJudgedCount: 1,
      manualJudgedCount: 3,
    });
    expect(updatedFile.complianceRate).toBeCloseTo(100 / 3);
    expect(useRegulationStore.getState().regulationFiles[0]).toEqual(updatedFile);

    useRegulationStore.setState({ articles: [], articlesMap: {} });
    await useRegulationStore.getState().loadArticles('file-a');
    const reloaded = Object.fromEntries(currentArticles().map(item => [item.id, item]));
    expect(api.getArticles).toHaveBeenCalledWith('file-a');
    expect(reloaded['single-na']).toMatchObject({
      assessmentStatus: 'not_applicable', isCompliant: 'not_applicable', judgmentMethod: 'manual',
    });
    expect(reloaded['batch-na']).toMatchObject({
      assessmentStatus: 'not_applicable', isCompliant: 'not_applicable', judgmentMethod: 'manual',
    });
    expect(reloaded['batch-null']).toMatchObject({
      assessmentStatus: 'unassessed',
      isCompliant: null,
      judgmentMethod: 'pending_review',
      judgmentConfidence: null,
    });
    for (const id of ['single-na', 'batch-na', 'batch-null']) {
      expect(reloaded[id].judgmentTime).toEqual(expect.any(Number));
      expect(reloaded[id].judgmentTime).toBeGreaterThan(0);
    }
  });

  it('单条和批量 IPC 失败时不写入假评价状态', async () => {
    const initial = testArticles();
    const api = electronApi();
    api.updateArticleStatus = vi.fn(async () => ({ success: false, error: '单条保存失败', code: 'DB_WRITE_FAILED' }));
    api.batchUpdateArticleStatus = vi.fn(async () => ({ success: false, error: '批量保存失败', code: 'DB_WRITE_FAILED' }));
    setArticles(initial);

    const store = useRegulationStore.getState();
    await expect(store.updateArticleStatus('single-na', 'not_applicable')).rejects.toThrow('单条保存失败');
    expect(currentArticles()).toEqual(initial);
    expect(useRegulationStore.getState().articlesMap['file-a']).toEqual(initial);
    expect(useRegulationStore.getState().currentFile).toEqual(regulationFile());

    await expect(store.batchUpdateStatus(['batch-na'], 'not_applicable')).rejects.toThrow('批量保存失败');
    expect(currentArticles()).toEqual(initial);
    expect(useRegulationStore.getState().articlesMap['file-a']).toEqual(initial);
    expect(useRegulationStore.getState().currentFile).toEqual(regulationFile());
    expect(api.updateArticleStatus).toHaveBeenCalledWith('single-na', 'not_applicable', 'manual');
    expect(api.batchUpdateArticleStatus).toHaveBeenCalledWith(['batch-na'], 'not_applicable', 'manual');
  });

  it('A 的延迟条款读取只填充 A 缓存，不覆盖当前 B 条款或加载状态', async () => {
    const fileA = regulationFile('file-a');
    const fileB = regulationFile('file-b');
    const delayedA = deferred<{ success: true; data: StoredArticle[] }>();
    const delayedB = deferred<{ success: true; data: StoredArticle[] }>();
    const api = electronApi();
    api.getArticles = vi.fn((id: string) => id === fileA.id ? delayedA.promise : delayedB.promise);
    useRegulationStore.setState({
      regulationFiles: [fileA, fileB],
      currentFile: fileA,
      articles: [],
      articlesMap: {},
      isLoading: false,
      error: null,
    });

    const loadA = useRegulationStore.getState().loadArticles(fileA.id);
    expect(useRegulationStore.getState().isLoading).toBe(true);
    useRegulationStore.getState().setCurrentFile(fileB);
    expect(api.getArticles).toHaveBeenCalledWith(fileB.id);
    expect(useRegulationStore.getState()).toMatchObject({ currentFile: fileB, articles: [], isLoading: true });

    const articleA = article('article-a', 'compliant', 'manual', fileA.id);
    delayedA.resolve({ success: true, data: [articleA] });
    await loadA;

    expect(useRegulationStore.getState().articlesMap[fileA.id]).toEqual([articleA]);
    expect(useRegulationStore.getState()).toMatchObject({ currentFile: fileB, articles: [], isLoading: true });

    const articleB = article('article-b', 'non_compliant', 'auto', fileB.id);
    delayedB.resolve({ success: true, data: [articleB] });
    await waitFor(() => {
      expect(useRegulationStore.getState()).toMatchObject({ currentFile: fileB, articles: [articleB], isLoading: false });
    });
  });

  it('A 的延迟手工评价更新 A 文件缓存，且 B 当前视图和统计不变', async () => {
    const fileA = regulationFile('file-a');
    const fileB = regulationFile('file-b');
    const articleA = article('article-a', 'unassessed', 'pending_review', fileA.id);
    const articleB = article('article-b', 'compliant', 'manual', fileB.id);
    const delayed = deferred<{ success: true }>();
    const api = electronApi();
    api.updateArticleStatus = vi.fn(() => delayed.promise);
    setArticles([articleA]);
    useRegulationStore.setState({
      regulationFiles: [fileA, fileB],
      currentFile: fileA,
      articles: [articleA],
      articlesMap: { [fileA.id]: [articleA], [fileB.id]: [articleB] },
    });
    const updateA = useRegulationStore.getState().updateArticleStatus('article-a', 'not_applicable');

    useRegulationStore.getState().setCurrentFile(fileB);
    expect(useRegulationStore.getState()).toMatchObject({ currentFile: fileB, articles: [articleB] });
    delayed.resolve({ success: true });
    await updateA;

    expect(useRegulationStore.getState().articles).toEqual([articleB]);
    expect(useRegulationStore.getState().currentFile).toEqual(fileB);
    expect(useRegulationStore.getState().articlesMap[fileA.id]?.[0]).toMatchObject({
      isCompliant: 'not_applicable', assessmentStatus: 'not_applicable', judgmentMethod: 'manual',
    });
    expect(useRegulationStore.getState().regulationFiles.find(file => file.id === fileA.id)).toMatchObject({
      notApplicableCount: 1, unjudgedCount: 0, manualJudgedCount: 1,
    });
    expect(useRegulationStore.getState().regulationFiles.find(file => file.id === fileB.id)).toEqual(fileB);

    useRegulationStore.getState().setCurrentFile(fileA);
    expect(useRegulationStore.getState().currentFile?.id).toBe(fileA.id);
    expect(currentArticles()[0]).toMatchObject({
      isCompliant: 'not_applicable', assessmentStatus: 'not_applicable', judgmentMethod: 'manual',
    });
    expect(api.updateArticleStatus).toHaveBeenCalledWith('article-a', 'not_applicable', 'manual');
  });

  it('A 的延迟批量评价更新 A 文件缓存，且 B 当前视图和统计不变', async () => {
    const fileA = regulationFile('file-a');
    const fileB = regulationFile('file-b');
    const articleA = article('article-a', 'unassessed', 'pending_review', fileA.id);
    const articleANull = article('article-a-null', 'unassessed', 'pending_review', fileA.id);
    const articleB = article('article-b', 'compliant', 'manual', fileB.id);
    const delayed = deferred<{ success: true }>();
    const api = electronApi();
    api.batchUpdateArticleStatus = vi.fn(() => delayed.promise);
    useRegulationStore.setState({
      regulationFiles: [fileA, fileB],
      currentFile: fileA,
      articles: [articleA, articleANull],
      articlesMap: { [fileA.id]: [articleA, articleANull], [fileB.id]: [articleB] },
      error: null,
    });

    const updateA = useRegulationStore.getState().batchUpdateStatus(['article-a'], 'not_applicable');
    useRegulationStore.getState().setCurrentFile(fileB);
    expect(useRegulationStore.getState()).toMatchObject({ currentFile: fileB, articles: [articleB] });
    delayed.resolve({ success: true });
    await updateA;

    expect(api.batchUpdateArticleStatus).toHaveBeenCalledWith(['article-a'], 'not_applicable', 'manual');
    expect(useRegulationStore.getState().articles).toEqual([articleB]);
    expect(useRegulationStore.getState().currentFile).toEqual(fileB);
    expect(useRegulationStore.getState().articlesMap[fileA.id]?.[0]).toMatchObject({
      isCompliant: 'not_applicable', assessmentStatus: 'not_applicable', judgmentMethod: 'manual',
    });
    expect(useRegulationStore.getState().articlesMap[fileA.id]?.[1]).toMatchObject({
      isCompliant: null, assessmentStatus: 'unassessed', judgmentMethod: 'pending_review',
    });
    expect(useRegulationStore.getState().regulationFiles.find(file => file.id === fileA.id)).toMatchObject({
      articleCount: 2,
      notApplicableCount: 1,
      unjudgedCount: 1,
      manualJudgedCount: 1,
    });
    expect(useRegulationStore.getState().regulationFiles.find(file => file.id === fileB.id)).toEqual(fileB);

    useRegulationStore.getState().setCurrentFile(fileA);
    expect(currentArticles()[0]).toMatchObject({
      isCompliant: 'not_applicable', assessmentStatus: 'not_applicable', judgmentMethod: 'manual',
    });
    expect(currentArticles()[1]).toMatchObject({
      isCompliant: null, assessmentStatus: 'unassessed', judgmentMethod: 'pending_review',
    });
  });
});
