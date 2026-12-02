import React from 'react';
import { act, render, renderHook, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RegulationArticle, RegulationFile, TrainingJob } from '@/types';
import {
  applyCompanySession,
  captureCompanySession,
  getCompanyScopedAPI,
  getCurrentCompanySession,
  isCompanySessionCurrent,
  IpcRequestError,
  StaleCompanySessionError,
  subscribeCompanySession,
} from './companySession';
import { registerCompanyStoreResets } from './registerCompanyStoreResets';
import { useCompanyStore } from '@/store/companyStore';
import { useDocumentImportStore } from '@/store/documentImportStore';
import { useDualPreventionStore } from '@/store/dualPreventionStore';
import { useGraphStore } from '@/store/graphStore';
import { useRegulationStore } from '@/store/regulationStore';
import { useRemediationStore } from '@/store/remediationStore';
import { useSafetyTrainingStore } from '@/store/safetyTrainingStore';
import { useSettingsStore } from '@/store/settingsStore';
import { useUIStore } from '@/store/uiStore';
import { useUploadStore } from '@/store/uploadStore';
import { useWorkPermitStore } from '@/store/workPermitStore';
import { useRegulationFileOperations } from '@/hooks/useRegulationFileOperations';
import { useReportOperations } from '@/hooks/useReportOperations';

vi.mock('@/components/MainLayout', () => ({
  default: () => React.createElement('div', { 'data-testid': 'main-layout' }),
}));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function mockedApi() {
  return window.electronAPI as unknown as Record<string, (...args: unknown[]) => unknown>;
}

function article(id: string, compliant: boolean | null): RegulationArticle {
  return {
    id,
    regulationFileId: 'file-a',
    articleNumber: '第一条',
    title: '第一条',
    content: '条款内容',
    contentHash: 'hash',
    isCompliant: compliant,
    judgmentMethod: 'manual',
    judgmentTime: null,
    judgmentConfidence: null,
  };
}

function regulationFile(id: string): RegulationFile {
  return {
    id,
    fileName: `${id}.pdf`,
    fileType: 'pdf',
    uploadTime: 1,
    vaultFilePath: `${id}.md`,
    regulationName: id,
    publishOrg: '',
    publishDate: '',
    effectiveDate: '',
    articleCount: 0,
    categoryId: null,
    categoryName: null,
    categoryConfidence: null,
    categoryManuallySet: false,
    complianceRate: 0,
    compliantCount: 0,
    nonCompliantCount: 0,
    notApplicableCount: 0,
    unjudgedCount: 0,
    autoJudgedCount: 0,
    manualJudgedCount: 0,
  };
}

function trainingJob(id: string): TrainingJob {
  return {
    id,
    createdAt: 1,
    updatedAt: 1,
    input: { topic: '现场安全', audience: 'operator', duration: 30 },
    stage: 1,
    status: 'paused',
  };
}

async function moveToCompany(companyId: string) {
  const current = getCurrentCompanySession();
  return applyCompanySession({ companyId, revision: current.revision + 1 });
}

describe('企业会话隔离', () => {
  beforeEach(async () => {
    await moveToCompany('company-a');
  });

  it('显式注册可重复调用，每次会话变化按固定顺序重置，并先隔离旧请求再通知监听者', async () => {
    const stores = [
      ['regulation', useRegulationStore],
      ['ui', useUIStore],
      ['settings', useSettingsStore],
      ['documentImport', useDocumentImportStore],
      ['graph', useGraphStore],
      ['remediation', useRemediationStore],
      ['safetyTraining', useSafetyTrainingStore],
      ['dualPrevention', useDualPreventionStore],
      ['workPermit', useWorkPermitStore],
      ['upload', useUploadStore],
    ] as const;
    const expectedOrder = stores.map(([name]) => name);
    const events: string[] = [];
    const oldSessionValidity: boolean[] = [];
    let previousToken = captureCompanySession();
    const unsubscribers = stores.map(([name, store]) => store.subscribe(() => {
      events.push(name);
      oldSessionValidity.push(isCompanySessionCurrent(previousToken));
    }));
    unsubscribers.push(subscribeCompanySession(() => events.push('listener')));

    try {
      registerCompanyStoreResets();
      registerCompanyStoreResets();
      expect(events).toEqual([]);

      for (const companyId of ['company-b', 'company-c']) {
        events.length = 0;
        oldSessionValidity.length = 0;
        previousToken = captureCompanySession();
        await moveToCompany(companyId);
        expect(events).toEqual([...expectedOrder, 'listener']);
        expect(oldSessionValidity).toEqual(expectedOrder.map(() => false));

        events.length = 0;
        await applyCompanySession(getCurrentCompanySession());
        expect(events).toEqual([]);
      }
    } finally {
      unsubscribers.forEach(unsubscribe => unsubscribe());
    }
  });

  it('冻结的 contextBridge facade 可读取启动状态并调用业务 IPC', async () => {
    const startup = { success: true, data: { type: 'ready' } };
    const files = { success: true, data: [{ id: 'file-a' }] };
    const receivers: unknown[] = [];
    const calls: unknown[][] = [];
    const bridge = Object.freeze({
      getStartupState: function (this: unknown) {
        receivers.push(this);
        calls.push([]);
        return Promise.resolve(startup);
      },
      getRegulationFiles: function (this: unknown, companyId: string, page: number) {
        receivers.push(this);
        calls.push([companyId, page]);
        return Promise.resolve(files);
      },
      bridgeVersion: 'frozen-v1',
    });
    const scoped = getCompanyScopedAPI(bridge, captureCompanySession());

    expect(Object.getOwnPropertyDescriptor(bridge, 'getStartupState')).toMatchObject({
      configurable: false,
      writable: false,
      enumerable: true,
    });
    expect(Reflect.ownKeys(scoped)).toEqual(Reflect.ownKeys(bridge));
    expect(Object.keys(scoped)).toEqual(Object.keys(bridge));
    await expect(scoped.getStartupState()).resolves.toBe(startup);
    await expect(scoped.getRegulationFiles('company-a', 4)).resolves.toBe(files);
    expect(receivers).toEqual([bridge, bridge]);
    expect(calls).toEqual([[], ['company-a', 4]]);
    expect(scoped.bridgeVersion).toBe('frozen-v1');
  });

  it('保留 IPC 业务错误和显式允许的 USER_CANCELED 结果', async () => {
    const canceled = { success: false, error: '用户取消', code: 'USER_CANCELED' };
    const bridge = Object.freeze({
      saveSettings: async (_settings: unknown) => ({
        success: false,
        error: '设置写入失败',
        code: 'DB_WRITE_FAILED',
      }),
      showSaveDialog: async () => canceled,
    });
    const scoped = getCompanyScopedAPI(bridge, captureCompanySession());
    const cancellable = getCompanyScopedAPI(bridge, captureCompanySession(), { allowUserCanceled: true });

    await expect(scoped.saveSettings({ theme: 'dark' })).rejects.toMatchObject({
      name: 'IpcRequestError',
      message: '设置写入失败',
      code: 'DB_WRITE_FAILED',
    });
    await expect(scoped.showSaveDialog()).rejects.toBeInstanceOf(IpcRequestError);
    await expect(cancellable.showSaveDialog()).resolves.toBe(canceled);
  });

  it.each([
    ['成功', { success: true, data: ['late A'] }],
    ['失败', { success: false, error: 'late A failed', code: 'DB_ERROR' }],
  ])('冻结 bridge 上 A 企业的晚到%s结果仍被拒绝，且会话变化后不再发起旧请求', async (_label, result) => {
    const pending = deferred<unknown>();
    const read = vi.fn(() => pending.promise);
    const bridge = Object.freeze({ read });
    const scoped = getCompanyScopedAPI(bridge, captureCompanySession());
    const oldRequest = scoped.read();

    await moveToCompany('company-b');
    await expect(scoped.read()).rejects.toBeInstanceOf(StaleCompanySessionError);
    expect(read).toHaveBeenCalledTimes(1);
    pending.resolve(result);
    await expect(oldRequest).rejects.toBeInstanceOf(StaleCompanySessionError);
  });

  it('切换企业时清空所有业务缓存、loading、选择和任务状态，保留本机面板偏好与图谱关键词', async () => {
    const customKeywords = ['公司 A 私有关键词'];
    useRegulationStore.setState({
      regulationFiles: [regulationFile('file-a')],
      currentFile: regulationFile('file-a'),
      articles: [article('article-a', false)],
      articlesMap: { 'file-a': [article('article-a', false)] },
      isLoading: true,
      categories: [{ id: 'category-a', name: 'A', parentId: null, level: 1, keywords: [], description: '', sortOrder: 0 }],
      selectedCategoryId: 'category-a',
    });
    useGraphStore.setState({
      currentArticleId: 'article-a',
      detectedKeywords: ['A'],
      matchedArticles: [],
      scrollToArticleId: 'article-a',
      keywords: customKeywords,
    });
    useUploadStore.setState({
      uploadedFiles: [regulationFile('upload-a')],
      currentFile: regulationFile('upload-a'),
      articles: [article('upload-article-a', false)],
      fileArticlesMap: { 'upload-a': [article('upload-article-a', false)] },
    });
    useUIStore.setState({
      activeModule: 'safety_training',
      leftPanelCollapsed: true,
      rightPanelCollapsed: true,
      openTabs: [{ id: 'tab-a', regulationFileId: 'file-a', title: 'A', type: 'regulation' }],
      activeTabId: 'tab-a',
      showSettings: true,
    });
    useSettingsStore.setState({ isLoading: true, settings: { ...useSettingsStore.getState().settings, apiKey: 'A-secret' } });
    useDualPreventionStore.setState({
      companyProfile: { id: 'company-a', name: 'A', industry: '', scale: '', processDesc: '', specialEquipment: [], chemicals: [], riskTags: [] },
      activities: [{ id: 1, companyId: 'company-a', name: 'A activity', activityType: 'regular', sortOrder: 0, status: 'draft', source: 'manual' }],
      riskItems: [{ id: 1, activityId: 1, companyId: 'company-a', hazardSource: 'A', hazardCategory: 'energy', accidentType: '', evalMethod: 'lec', riskLevel: 'red', aiAdjusted: false }],
      isLoading: true,
      error: 'A error',
    });
    useWorkPermitStore.setState({
      permits: [{ id: 'permit-a' } as never],
      currentPermit: { id: 'permit-a' } as never,
      isLoading: true,
      isAnalyzing: true,
      error: 'A error',
      filters: { status: 'draft' },
    });
    useSafetyTrainingStore.setState({
      jobs: [trainingJob('job-a')],
      currentJob: trainingJob('job-a'),
      isLoading: true,
      error: 'A error',
      prefill: { topic: 'A training', source: { kind: 'risk', id: 1 } },
      activeChapter: { index: 0, status: 'generating' },
    });

    await moveToCompany('company-b');

    const regulation = useRegulationStore.getState();
    expect(regulation.regulationFiles).toEqual([]);
    expect(regulation.currentFile).toBeNull();
    expect(regulation.articles).toEqual([]);
    expect(regulation.articlesMap).toEqual({});
    expect(regulation.isLoading).toBe(false);
    expect(regulation.selectedCategoryId).toBeNull();
    expect(regulation.categories).toEqual([]);

    const graph = useGraphStore.getState();
    expect(graph.currentArticleId).toBeNull();
    expect(graph.detectedKeywords).toEqual([]);
    expect(graph.matchedArticles).toEqual([]);
    expect(graph.scrollToArticleId).toBeNull();
    expect(graph.keywords).toEqual(customKeywords);

    expect(useUploadStore.getState()).toMatchObject({ uploadedFiles: [], currentFile: null, articles: [], fileArticlesMap: {} });
    expect(useUIStore.getState()).toMatchObject({
      activeModule: 'compliance', openTabs: [], activeTabId: null, showSettings: false,
      leftPanelCollapsed: true, rightPanelCollapsed: true,
    });
    expect(useSettingsStore.getState()).toMatchObject({ isLoading: false, settings: { apiKey: '', vaultPath: '' } });
    expect(useDualPreventionStore.getState()).toMatchObject({ companyProfile: null, activities: [], riskItems: [], isLoading: false, error: null });
    expect(useWorkPermitStore.getState()).toMatchObject({ permits: [], currentPermit: null, isLoading: false, isAnalyzing: false, error: null, filters: {} });
    expect(useSafetyTrainingStore.getState()).toMatchObject({ jobs: [], currentJob: null, isLoading: false, error: undefined, prefill: undefined, activeChapter: undefined });
  });

  it('A 企业延迟读取和失败写入在切换到 B 后都不能覆盖 B 状态', async () => {
    const api = mockedApi();
    const delayedRead = deferred<{ success: true; data: RegulationFile[] }>();
    api.getRegulationFiles = vi.fn(() => delayedRead.promise);
    const loadA = useRegulationStore.getState().loadRegulationFiles();

    const delayedMutation = deferred<{ success: false; error: string }>();
    api.updateArticleStatus = vi.fn(() => delayedMutation.promise);
    useRegulationStore.setState({ articles: [article('shared-id', false)], currentFile: regulationFile('file-a') });
    const mutateA = useRegulationStore.getState().updateArticleStatus('shared-id', false);

    await moveToCompany('company-b');
    useRegulationStore.setState({
      regulationFiles: [regulationFile('file-b')],
      articles: [article('shared-id', true)],
      currentFile: regulationFile('file-b'),
    });
    delayedRead.resolve({ success: true, data: [regulationFile('late-a')] });
    delayedMutation.resolve({ success: false, error: 'A 写入失败' });
    await Promise.all([loadA, mutateA]);

    expect(useRegulationStore.getState().regulationFiles.map(file => file.id)).toEqual(['file-b']);
    expect(useRegulationStore.getState().currentFile?.id).toBe('file-b');
    expect(useRegulationStore.getState().articles[0]?.isCompliant).toBe(true);
  });

  it('切换公司 IPC 失败时保留原活动公司和会话', async () => {
    const active = {
      id: 'company-a', name: 'A', industry: '', contactPerson: '', contactEmail: '', dataPath: 'A', createdAt: 1,
    };
    useCompanyStore.setState({ activeCompany: active, companies: [active], startupState: { type: 'ready' }, needsSetup: false });
    mockedApi().switchCompany = vi.fn(async () => ({ success: false, error: '切换失败' }));

    await expect(useCompanyStore.getState().switchCompany('company-b')).rejects.toThrow('切换失败');

    expect(useCompanyStore.getState().activeCompany?.id).toBe('company-a');
    expect(getCurrentCompanySession().companyId).toBe('company-a');
  });

  it('删除非活动企业无需递增会话版本，旧删除回包不能改写再次进入同一企业后的状态', async () => {
    const active = {
      id: 'company-a', name: 'A', industry: '', contactPerson: '', contactEmail: '', dataPath: 'A', createdAt: 1,
    };
    const other = { ...active, id: 'company-b', name: 'B', dataPath: 'B' };
    const session = getCurrentCompanySession();
    const api = mockedApi();
    api.deleteCompany = vi.fn(async () => ({ success: true, data: active }));
    api.getCompanySession = vi.fn(async () => ({ success: true, data: session }));
    useCompanyStore.setState({ activeCompany: active, companies: [active, other] });
    await useCompanyStore.getState().deleteCompany(other.id);
    expect(useCompanyStore.getState().companies).toEqual([active]);
    expect(getCurrentCompanySession()).toEqual(session);

    const deletion = deferred<{ success: true; data: typeof active }>();
    api.deleteCompany = vi.fn(() => deletion.promise);
    const result = useCompanyStore.getState().deleteCompany(other.id);
    await moveToCompany('company-c');
    await moveToCompany(active.id);
    const refreshed = { ...active, dataPath: 'new-A' };
    useCompanyStore.setState({ activeCompany: refreshed, companies: [refreshed, other] });
    deletion.resolve({ success: true, data: active });
    await expect(result).rejects.toBeInstanceOf(StaleCompanySessionError);
    expect(useCompanyStore.getState().activeCompany).toEqual(refreshed);
    expect(useCompanyStore.getState().companies).toEqual([refreshed, other]);
  });

  it('迁移活动企业接受本次递增，忽略同企业后续版本之前的旧迁移回包', async () => {
    const active = {
      id: 'company-a', name: 'A', industry: '', contactPerson: '', contactEmail: '', dataPath: 'A', createdAt: 1,
    };
    const moved = { ...active, dataPath: 'next/A' };
    const api = mockedApi();
    api.updateCompanyDataPath = vi.fn(async () => ({ success: true, data: moved }));
    const next = { ...getCurrentCompanySession(), revision: getCurrentCompanySession().revision + 1 };
    api.getCompanySession = vi.fn(async () => ({ success: true, data: next }));
    useCompanyStore.setState({ activeCompany: active, companies: [active] });
    await expect(useCompanyStore.getState().updateCompanyDataPath(active.id, 'next')).resolves.toEqual(moved);
    expect(useCompanyStore.getState().activeCompany).toEqual(moved);
    expect(getCurrentCompanySession()).toEqual(next);

    const migration = deferred<{ success: true; data: typeof active }>();
    api.updateCompanyDataPath = vi.fn(() => migration.promise);
    const result = useCompanyStore.getState().updateCompanyDataPath(active.id, 'again');
    await moveToCompany(active.id);
    await moveToCompany(active.id);
    const refreshed = { ...active, dataPath: 'fresh/A' };
    useCompanyStore.setState({ activeCompany: refreshed, companies: [refreshed] });
    migration.resolve({ success: true, data: { ...active, dataPath: 'again/A' } });
    await expect(result).rejects.toBeInstanceOf(StaleCompanySessionError);
    expect(useCompanyStore.getState().activeCompany).toEqual(refreshed);
  });

  it('报告 hook 的旧企业延迟回调不会启动新企业报告读取', async () => {
    const generate = deferred<{ success: true; data: unknown }>();
    const api = mockedApi();
    api.generateReport = vi.fn(() => generate.promise);
    api.getReports = vi.fn(async () => ({ success: true, data: [] }));
    const { result } = renderHook(() => useReportOperations({ requestConfirm: vi.fn() }));

    let operation!: Promise<void>;
    act(() => { operation = result.current.handleGenerateSingleReport('report-a'); });
    await moveToCompany('company-b');
    generate.resolve({ success: true, data: {} });
    await act(async () => { await operation; });

    expect(api.getReports).not.toHaveBeenCalled();
  });

  it('旧确认弹窗在切换企业后不会用 A 的 ID 删除 B 数据', async () => {
    let confirmation: (() => void) | undefined;
    const requestConfirm = vi.fn((request: { onConfirm: () => void }) => { confirmation = request.onConfirm; });
    const api = mockedApi();
    api.deleteRegulationFile = vi.fn(async () => ({ success: true }));
    const { result } = renderHook(() => useRegulationFileOperations({
      filteredFiles: [],
      requestConfirm,
      onGenerateSingleReport: async () => {},
      onBatchReport: async () => {},
    }));

    act(() => result.current.handleDeleteFile('file-a'));
    await moveToCompany('company-b');
    confirmation?.();
    await waitFor(() => expect(api.deleteRegulationFile).not.toHaveBeenCalled());
  });

  it('培训阶段读取 IPC 包装后的 data，并把真实取消保留为暂停', async () => {
    const api = mockedApi();
    const stageOutput = {
      objectives: ['能够识别风险'],
      knowledgePoints: ['风险识别'],
      searchKeywords: ['风险'],
    };
    api.updateTrainingJob = vi.fn(async (_id, updates) => ({
      success: true, data: { ...useSafetyTrainingStore.getState().currentJob, ...(updates as object) },
    }));
    api.callAiTraining = vi.fn(async () => ({ success: true, data: JSON.stringify(stageOutput) }));
    useSafetyTrainingStore.setState({ currentJob: trainingJob('job-a') });

    await useSafetyTrainingStore.getState().runStage('job-a', 1);
    expect(useSafetyTrainingStore.getState().currentJob?.stage1Output).toEqual(stageOutput);

    const outputJob = {
      ...trainingJob('job-a'),
      stage: 4,
      stage1Output: stageOutput,
      stage2Output: { regulations: [], accidentCases: [], standards: [], structureNotes: [] },
      stage3Output: { outline: { chapters: [{ title: '导入', duration: 30, objectives: [], keyPoints: [], interaction: '讨论' }] } },
      stage4Output: { chapters: [{ slides: [], interaction: [], keyMessage: '安全第一' }] },
    } as TrainingJob;
    useSafetyTrainingStore.setState({ currentJob: outputJob });
    api.callAiTraining = vi.fn(async () => ({ success: true, data: '{"questions":[]}' }));
    api.exportTrainingPackage = vi.fn(async () => ({ success: false, code: 'USER_CANCELED', error: '已取消' }));

    await useSafetyTrainingStore.getState().runStage('job-a', 5);
    expect(useSafetyTrainingStore.getState().currentJob?.status).toBe('paused');
    expect(useSafetyTrainingStore.getState().currentJob?.status).not.toBe('completed');
  });

  it('旧企业 AI 阶段结果晚到时不写入新企业任务或数据库', async () => {
    const api = mockedApi();
    const delayedAi = deferred<{ success: true; data: string }>();
    const updateJob = vi.fn(async (_id, updates) => ({ success: true, data: { ...trainingJob('job-a'), ...(updates as object) } }));
    api.updateTrainingJob = updateJob;
    api.callAiTraining = vi.fn(() => delayedAi.promise);
    useSafetyTrainingStore.setState({ currentJob: trainingJob('job-a') });

    const runA = useSafetyTrainingStore.getState().runStage('job-a', 1);
    await waitFor(() => expect(api.callAiTraining).toHaveBeenCalled());
    await moveToCompany('company-b');
    useSafetyTrainingStore.setState({ currentJob: trainingJob('job-b'), jobs: [trainingJob('job-b')] });
    delayedAi.resolve({ success: true, data: JSON.stringify({ objectives: [], knowledgePoints: [], searchKeywords: [] }) });
    await runA;

    expect(updateJob).toHaveBeenCalledTimes(1);
    expect(useSafetyTrainingStore.getState().currentJob?.id).toBe('job-b');
    expect(useSafetyTrainingStore.getState().currentJob?.stage1Output).toBeUndefined();
  });

  it('App 收到 B 会话事件后重置 stores 并加载 B 的法规数据', async () => {
    let activeCompanyId = 'company-a';
    const regulationReads: string[] = [];
    let sessionListener: ((session: { companyId: string | null; revision: number }) => void) | undefined;
    const api = mockedApi();
    api.getStartupState = vi.fn(async () => ({ success: true, data: { type: 'ready' } }));
    api.getCompanyConfig = vi.fn(async () => ({
      success: true,
      data: {
        activeCompanyId,
        companies: [
          { id: 'company-a', name: 'A', industry: '', contactPerson: '', contactEmail: '', dataPath: 'A', createdAt: 1 },
          { id: 'company-b', name: 'B', industry: '', contactPerson: '', contactEmail: '', dataPath: 'B', createdAt: 2 },
        ],
      },
    }));
    api.getRegulationFiles = vi.fn(async () => {
      regulationReads.push(activeCompanyId);
      return { success: true, data: [regulationFile(activeCompanyId === 'company-a' ? 'file-a' : 'file-b')] };
    });
    api.getSettings = vi.fn(async () => ({ success: true, data: { vaultPath: 'vault' } }));
    api.getModelStatus = vi.fn(async () => ({ success: true, data: { ready: false, error: null, path: '' } }));
    api.onCompanySessionChanged = vi.fn((listener: unknown) => {
      sessionListener = listener as (session: { companyId: string | null; revision: number }) => void;
      return vi.fn();
    });

    const { default: App } = await import('../App');
    const { unmount } = render(React.createElement(App));
    await screen.findByTestId('main-layout');
    await waitFor(() => expect(useRegulationStore.getState().regulationFiles[0]?.id).toBe('file-a'));
    expect(useRegulationStore.getState().regulationFiles[0]?.id).toBe('file-a');
    useUIStore.setState({ openTabs: [{ id: 'tab-a', regulationFileId: 'file-a', title: 'A', type: 'regulation' }], activeTabId: 'tab-a' });

    activeCompanyId = 'company-b';
    const nextRevision = getCurrentCompanySession().revision + 1;
    act(() => sessionListener?.({ companyId: 'company-b', revision: nextRevision }));

    await waitFor(() => expect(useRegulationStore.getState().regulationFiles[0]?.id).toBe('file-b'));
    expect(useUIStore.getState().openTabs).toEqual([]);
    expect(useCompanyStore.getState().activeCompany?.id).toBe('company-b');
    expect(regulationReads).toEqual(['company-a', 'company-b']);
    unmount();
  });
});
