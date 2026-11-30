import { captureCompanySession, createCompanySessionSetter, getCompanyScopedAPI, isCompanySessionCurrent } from '../renderer/api/companySession';
import { create } from 'zustand';
import { RegulationFile, RegulationFileMetadataUpdate, RegulationArticle, Category } from '../types';
import { calculateComplianceStats } from '../domain/compliance';
import type { AssessmentStatus } from '../domain/compliance';

// 安全获取 electronAPI，如果 preload 未加载则返回 null
function getAPI() {
  return typeof window !== 'undefined' && window.electronAPI ? window.electronAPI : null;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : '未知错误';
}

// articlesMap LRU 缓存（最多保留 3 个文件的条款数据）
const ARTICLES_CACHE_MAX = 3;
const articleLoadTokens = new Map<string, symbol>();
function evictArticlesMap(map: Record<string, RegulationArticle[]>): Record<string, RegulationArticle[]> {
  const keys = Object.keys(map);
  if (keys.length <= ARTICLES_CACHE_MAX) return map;
  const toRemove = keys.slice(0, keys.length - ARTICLES_CACHE_MAX);
  const next = { ...map };
  toRemove.forEach(k => delete next[k]);
  return next;
}

// 条款合规统计计算（统一逻辑，消除重复和不一致）
function calculateArticleStats(articles: RegulationArticle[]) {
  const stats = calculateComplianceStats(articles);

  return {
    articleCount: stats.total,
    compliantCount: stats.compliant,
    nonCompliantCount: stats.nonCompliant,
    unjudgedCount: stats.unjudged,
    notApplicableCount: stats.notApplicable,
    autoJudgedCount: stats.autoJudged,
    manualJudgedCount: stats.manualJudged,
    complianceRate: stats.complianceRate,
  };
}

function getAssessmentStatusForValue(value: boolean | null | 'not_applicable'): AssessmentStatus {
  if (value === true) return 'compliant';
  if (value === false) return 'non_compliant';
  return value === 'not_applicable' ? 'not_applicable' : 'unassessed';
}

function createManualAssessmentPatch(
  value: boolean | null | 'not_applicable',
  judgmentTime: number,
) {
  return {
    isCompliant: value,
    assessmentStatus: getAssessmentStatusForValue(value),
    judgmentMethod: value === null ? 'pending_review' as const : 'manual' as const,
    judgmentTime,
    judgmentConfidence: null,
  };
}



interface RegulationState {
  regulationFiles: RegulationFile[];
  currentFile: RegulationFile | null;
  articles: RegulationArticle[];
  articlesMap: Record<string, RegulationArticle[]>;
  isLoading: boolean;
  error: string | null;
  modelStatus: { ready: boolean; error: string | null; path: string };
  categories: Category[];
  selectedCategoryId: string | null;

  loadRegulationFiles: () => Promise<void>;
  loadArticles: (regulationFileId: string) => Promise<void>;
  addRegulationFile: (file: RegulationFile, articles: RegulationArticle[]) => Promise<void>;
  deleteRegulationFile: (id: string) => Promise<void>;
  batchDeleteFiles: (ids: string[]) => Promise<void>;
  updateRegulationFile: (update: RegulationFileMetadataUpdate) => Promise<void>;
  setCurrentFile: (file: RegulationFile | null) => void;
  updateArticleStatus: (articleId: string, isCompliant: boolean | null | 'not_applicable') => Promise<void>;
  updateArticleNote: (articleId: string, notes: string) => Promise<void>;
  updateArticleNonCompliance: (articleId: string, detail: { description: string; remediationPlan: string; responsiblePerson: string; deadline: string }) => Promise<void>;
  updateArticleContent: (articleId: string, content: string) => Promise<void>;
  deleteArticle: (articleId: string) => Promise<void>;
  addArticle: (regulationFileId: string, articleNumber: string, content: string) => Promise<void>;
  batchUpdateStatus: (articleIds: string[], isCompliant: boolean | null | 'not_applicable') => Promise<void>;
  updateArticleReasoning: (articleId: string, reasoning: any) => Promise<void>;
  refreshModelStatus: () => Promise<void>;
  refreshCurrentFile: () => Promise<void>;
  loadCategories: () => Promise<void>;
  updateFileCategory: (fileId: string, categoryId: string) => Promise<void>;
  setSelectedCategory: (categoryId: string | null) => void;
}

export const useRegulationStore = create<RegulationState>((set, get) => ({
  regulationFiles: [],
  currentFile: null,
  articles: [],
  articlesMap: {},
  isLoading: false,
  error: null,
  modelStatus: { ready: false, error: null, path: '' },
  categories: [],
  selectedCategoryId: null,

  loadRegulationFiles: async () => {
    const __companySessionToken = captureCompanySession();
    const __setForCompanySession = createCompanySessionSetter(set, __companySessionToken);
    try {
      const result = await getCompanyScopedAPI(getAPI(), __companySessionToken)?.getRegulationFiles();
      if (result?.success) {
        __setForCompanySession({ regulationFiles: result.data });
      }
    } catch (error) {
      if (!isCompanySessionCurrent(__companySessionToken)) return undefined as never;
      console.error('加载法规文件失败:', error);
      __setForCompanySession({ error: errorMessage(error) });
    }
  },

  loadArticles: async (regulationFileId: string) => {
    const __companySessionToken = captureCompanySession();
    const __setForCompanySession = createCompanySessionSetter(set, __companySessionToken);
    const state = get();
    const isVisibleFile = (currentFile: RegulationFile | null) =>
      !currentFile || currentFile.id === regulationFileId;
    const cached = state.articlesMap[regulationFileId];
    if (cached) {
      articleLoadTokens.delete(regulationFileId);
      if (isVisibleFile(state.currentFile)) {
        __setForCompanySession({ articles: cached, isLoading: false });
      }
      return;
    }

    const requestToken = Symbol(regulationFileId);
    articleLoadTokens.set(regulationFileId, requestToken);
    if (isVisibleFile(state.currentFile)) __setForCompanySession({ isLoading: true });
    try {
      const result = await getCompanyScopedAPI(getAPI(), __companySessionToken)?.getArticles(regulationFileId);
      if (result?.success) {
        const articles = result.data as RegulationArticle[];
        if (articleLoadTokens.get(regulationFileId) !== requestToken) return;
        articleLoadTokens.delete(regulationFileId);
        __setForCompanySession(s => {
          const articlesMap = evictArticlesMap({ ...s.articlesMap, [regulationFileId]: articles });
          return isVisibleFile(s.currentFile)
            ? { articles, articlesMap, isLoading: false }
            : { articlesMap };
        });
      }
    } catch (error) {
      if (articleLoadTokens.get(regulationFileId) === requestToken) {
        articleLoadTokens.delete(regulationFileId);
      } else {
        return;
      }
      if (!isCompanySessionCurrent(__companySessionToken)) return undefined as never;
      if (!isVisibleFile(get().currentFile)) return;
      console.error('加载条款失败:', error);
      __setForCompanySession({ isLoading: false, error: errorMessage(error) });
    }
  },

  addRegulationFile: async (file, articles) => {
    const __companySessionToken = captureCompanySession();
    const __setForCompanySession = createCompanySessionSetter(set, __companySessionToken);
    try {
      await getCompanyScopedAPI(getAPI(), __companySessionToken)?.addRegulationFile(file, articles);
      __setForCompanySession(s => ({
        regulationFiles: [file, ...s.regulationFiles],
        currentFile: file,
        articles,
        articlesMap: { ...s.articlesMap, [file.id]: articles },
      }));
    } catch (error) {
      if (!isCompanySessionCurrent(__companySessionToken)) return undefined as never;
      console.error('添加法规文件失败:', error);
      __setForCompanySession({ error: errorMessage(error) });
      throw error;
    }
  },

  deleteRegulationFile: async (id) => {
    const __companySessionToken = captureCompanySession();
    const __setForCompanySession = createCompanySessionSetter(set, __companySessionToken);
    try {
      await getCompanyScopedAPI(getAPI(), __companySessionToken)?.deleteRegulationFile(id);
      const { useUIStore } = await import('./uiStore');
      useUIStore.getState().closeTabsByRegulationFileId(id);
      __setForCompanySession(s => {
        const newMap = { ...s.articlesMap };
        delete newMap[id];
        return {
          regulationFiles: s.regulationFiles.filter(f => f.id !== id),
          currentFile: s.currentFile?.id === id ? null : s.currentFile,
          articles: s.currentFile?.id === id ? [] : s.articles,
          articlesMap: newMap,
        };
      });
    } catch (error) {
      if (!isCompanySessionCurrent(__companySessionToken)) return undefined as never;
      console.error('删除法规文件失败:', error);
      __setForCompanySession({ error: errorMessage(error) });
      throw error;
    }
  },

  batchDeleteFiles: async (ids) => {
    const __companySessionToken = captureCompanySession();
    const __setForCompanySession = createCompanySessionSetter(set, __companySessionToken);
    try {
      const api = getCompanyScopedAPI(getAPI(), __companySessionToken);
      if (api?.batchDeleteFiles) {
        await api.batchDeleteFiles(ids);
      } else {
        for (const id of ids) {
          await api?.deleteRegulationFile(id);
        }
      }
      const { useUIStore } = await import('./uiStore');
      const uiStore = useUIStore.getState();
      for (const id of ids) {
        uiStore.closeTabsByRegulationFileId(id);
      }
      __setForCompanySession(s => {
        const idSet = new Set(ids);
        const newMap = { ...s.articlesMap };
        for (const id of ids) delete newMap[id];
        const newFiles = s.regulationFiles.filter(f => !idSet.has(f.id));
        const currentFileDeleted = s.currentFile && idSet.has(s.currentFile.id);
        return {
          regulationFiles: newFiles,
          currentFile: currentFileDeleted ? null : s.currentFile,
          articles: currentFileDeleted ? [] : s.articles,
          articlesMap: newMap,
        };
      });
    } catch (error) {
      if (!isCompanySessionCurrent(__companySessionToken)) return undefined as never;
      console.error('批量删除法规文件失败:', error);
      __setForCompanySession({ error: errorMessage(error) });
      throw error;
    }
  },

  updateRegulationFile: async ({ id, regulationName, publishOrg, publishDate, effectiveDate }) => {
    const __companySessionToken = captureCompanySession();
    const __setForCompanySession = createCompanySessionSetter(set, __companySessionToken);
    const fields = {
      ...(regulationName !== undefined ? { regulationName } : {}),
      ...(publishOrg !== undefined ? { publishOrg } : {}),
      ...(publishDate !== undefined ? { publishDate } : {}),
      ...(effectiveDate !== undefined ? { effectiveDate } : {}),
    };
    try {
      await getCompanyScopedAPI(getAPI(), __companySessionToken).updateRegulationFile({ id, ...fields });
      __setForCompanySession(s => ({
        regulationFiles: s.regulationFiles.map(file => file.id === id ? { ...file, ...fields } : file),
        currentFile: s.currentFile?.id === id ? { ...s.currentFile, ...fields } : s.currentFile,
      }));
    } catch (error) {
      if (!isCompanySessionCurrent(__companySessionToken)) return undefined as never;
      console.error('更新法规文件失败:', error);
      __setForCompanySession({ error: errorMessage(error) });
      throw error;
    }
  },

  setCurrentFile: (file) => {
    if (!file) {
      set({ currentFile: null, articles: [], isLoading: false });
      return;
    }
    const state = get();
    const cached = state.articlesMap[file.id];
    if (cached) articleLoadTokens.delete(file.id);
    set({ currentFile: file, articles: cached || [], isLoading: cached ? false : state.isLoading });
    if (!cached) {
      get().loadArticles(file.id);
    }
  },

  updateArticleStatus: async (articleId, isCompliant) => {
    const __companySessionToken = captureCompanySession();
    const __setForCompanySession = createCompanySessionSetter(set, __companySessionToken);
    const initialState = get();
    const articleAtStart = initialState.articles.find(article => article.id === articleId)
      ?? Object.values(initialState.articlesMap).flat().find(article => article.id === articleId);
    const targetFileId = articleAtStart?.regulationFileId ?? initialState.currentFile?.id;
    const targetArticlesAtStart = targetFileId
      ? (initialState.currentFile?.id === targetFileId && initialState.articles.some(article => article.id === articleId)
        ? initialState.articles
        : initialState.articlesMap[targetFileId]
          ?? Object.values(initialState.articlesMap).find(articles => articles.some(article => article.id === articleId))
          ?? initialState.articles)
      : initialState.articles;
    const method: 'manual' | 'auto' = 'manual';
    try {
      await getCompanyScopedAPI(getAPI(), __companySessionToken)?.updateArticleStatus(articleId, isCompliant, method);
      const judgmentTime = Date.now();

      __setForCompanySession(s => {
        const isDisplayedFile = targetFileId
          ? s.currentFile?.id === targetFileId
          : !s.currentFile;
        const baseArticles = targetFileId
          ? (isDisplayedFile && s.articles.some(article => article.id === articleId)
            ? s.articles
            : s.articlesMap[targetFileId] ?? targetArticlesAtStart)
          : s.articles;
        const updatedArticles = baseArticles.map(a =>
          a.id === articleId ? { ...a, ...createManualAssessmentPatch(isCompliant, judgmentTime) } : a
        );

        const articlesMap = targetFileId
          ? { ...s.articlesMap, [targetFileId]: updatedArticles }
          : s.articlesMap;
        const file = targetFileId
          ? s.regulationFiles.find(item => item.id === targetFileId)
            ?? (initialState.currentFile?.id === targetFileId ? initialState.currentFile : null)
          : isDisplayedFile ? s.currentFile : null;
        if (!file) return { articles: isDisplayedFile ? updatedArticles : s.articles, articlesMap };

        const stats = calculateArticleStats(updatedArticles);
        const updatedFile = { ...file, ...stats };

        return {
          articles: isDisplayedFile ? updatedArticles : s.articles,
          currentFile: isDisplayedFile ? updatedFile : s.currentFile,
          regulationFiles: s.regulationFiles.map(f => f.id === updatedFile.id ? updatedFile : f),
          articlesMap,
        };
      });
    } catch (error) {
      if (!isCompanySessionCurrent(__companySessionToken)) return undefined as never;
      console.error('更新条款状态失败:', error);
      __setForCompanySession({ error: errorMessage(error) });
      throw error;
    }
  },

  updateArticleNote: async (articleId, notes) => {
    const __companySessionToken = captureCompanySession();
    const __setForCompanySession = createCompanySessionSetter(set, __companySessionToken);
    try {
      await getCompanyScopedAPI(getAPI(), __companySessionToken)?.updateArticleNote(articleId, notes);
      __setForCompanySession(s => {
        const updated = s.articles.map(a => a.id === articleId ? { ...a, notes } : a);
        const articlesMap = { ...s.articlesMap };
        if (s.currentFile) articlesMap[s.currentFile.id] = updated;
        return { articles: updated, articlesMap };
      });
    } catch (error) {
      if (!isCompanySessionCurrent(__companySessionToken)) return undefined as never;
      console.error('更新备注失败:', error);
      __setForCompanySession({ error: errorMessage(error) });
      throw error;
    }
  },

  updateArticleNonCompliance: async (articleId, detail) => {
    const __companySessionToken = captureCompanySession();
    const __setForCompanySession = createCompanySessionSetter(set, __companySessionToken);
    try {
      await getCompanyScopedAPI(getAPI(), __companySessionToken)?.updateArticleNonCompliance(articleId, detail);
      __setForCompanySession(s => {
        const updated = s.articles.map(a =>
          a.id === articleId ? { ...a, nonComplianceDetail: detail } : a
        );
        const articlesMap = { ...s.articlesMap };
        if (s.currentFile) articlesMap[s.currentFile.id] = updated;
        return { articles: updated, articlesMap };
      });
    } catch (error) {
      if (!isCompanySessionCurrent(__companySessionToken)) return undefined as never;
      console.error('更新不合规详情失败:', error);
      __setForCompanySession({ error: errorMessage(error) });
      throw error;
    }
  },

  updateArticleContent: async (articleId, content) => {
    const __companySessionToken = captureCompanySession();
    const __setForCompanySession = createCompanySessionSetter(set, __companySessionToken);
    try {
      await getCompanyScopedAPI(getAPI(), __companySessionToken)?.updateArticleContent(articleId, content);
      __setForCompanySession(s => {
        const updated = s.articles.map(a => a.id === articleId ? { ...a, content } : a);
        const articlesMap = { ...s.articlesMap };
        if (s.currentFile) articlesMap[s.currentFile.id] = updated;
        return { articles: updated, articlesMap };
      });
    } catch (error) {
      if (!isCompanySessionCurrent(__companySessionToken)) return undefined as never;
      console.error('更新条款内容失败:', error);
      __setForCompanySession({ error: errorMessage(error) });
      throw error;
    }
  },

  updateArticleReasoning: async (articleId, reasoning) => {
    const __companySessionToken = captureCompanySession();
    const __setForCompanySession = createCompanySessionSetter(set, __companySessionToken);
    try {
      await getCompanyScopedAPI(getAPI(), __companySessionToken)?.updateArticleReasoning(articleId, reasoning);
      __setForCompanySession(s => {
        const updated = s.articles.map(a => a.id === articleId ? { ...a, reasoningResult: reasoning } : a);
        const articlesMap = { ...s.articlesMap };
        if (s.currentFile) articlesMap[s.currentFile.id] = updated;
        return { articles: updated, articlesMap };
      });
    } catch (error) {
      if (!isCompanySessionCurrent(__companySessionToken)) return undefined as never;
      console.error('更新推理结果失败:', error);
      __setForCompanySession({ error: errorMessage(error) });
      throw error;
    }
  },

  deleteArticle: async (articleId) => {
    const __companySessionToken = captureCompanySession();
    const __setForCompanySession = createCompanySessionSetter(set, __companySessionToken);
    try {
      await getCompanyScopedAPI(getAPI(), __companySessionToken)?.deleteArticle(articleId);
      __setForCompanySession(s => {
        const updated = s.articles.filter(a => a.id !== articleId);
        const articlesMap = { ...s.articlesMap };
        if (s.currentFile) {
          articlesMap[s.currentFile.id] = updated;
          const stats = calculateArticleStats(updated);
          const updatedFile = { ...s.currentFile, ...stats };
          return { articles: updated, articlesMap, currentFile: updatedFile, regulationFiles: s.regulationFiles.map(f => f.id === updatedFile.id ? updatedFile : f) };
        }
        return { articles: updated, articlesMap };
      });
    } catch (error) {
      if (!isCompanySessionCurrent(__companySessionToken)) return undefined as never;
      console.error('删除条款失败:', error);
      __setForCompanySession({ error: errorMessage(error) });
      throw error;
    }
  },

  addArticle: async (regulationFileId, articleNumber, content) => {
    const __companySessionToken = captureCompanySession();
    const __setForCompanySession = createCompanySessionSetter(set, __companySessionToken);
    try {
      const id = `${regulationFileId}-art-${Date.now()}-${Math.random().toString(36).substr(2, 6)}`;
      const article: RegulationArticle = {
        id,
        regulationFileId,
        articleNumber,
        title: articleNumber,
        content,
        contentHash: '',
        isCompliant: null,
        judgmentMethod: 'pending_review',
        judgmentTime: null,
        judgmentConfidence: null,
      };
      await getCompanyScopedAPI(getAPI(), __companySessionToken)?.addArticle(article);
      __setForCompanySession(s => {
        const updated = [...s.articles, article];
        const articlesMap = { ...s.articlesMap };
        if (s.currentFile) {
          articlesMap[s.currentFile.id] = updated;
          const stats = calculateArticleStats(updated);
          const updatedFile = { ...s.currentFile, ...stats };
          return { articles: updated, articlesMap, currentFile: updatedFile, regulationFiles: s.regulationFiles.map(f => f.id === updatedFile.id ? updatedFile : f) };
        }
        return { articles: updated, articlesMap };
      });
    } catch (error) {
      if (!isCompanySessionCurrent(__companySessionToken)) return undefined as never;
      console.error('添加条款失败:', error);
      __setForCompanySession({ error: errorMessage(error) });
      throw error;
    }
  },

  batchUpdateStatus: async (articleIds, isCompliant) => {
    const __companySessionToken = captureCompanySession();
    const __setForCompanySession = createCompanySessionSetter(set, __companySessionToken);
    const initialState = get();
    const articleAtStart = initialState.articles.find(article => articleIds.includes(article.id))
      ?? Object.values(initialState.articlesMap).flat().find(article => articleIds.includes(article.id));
    const targetFileId = articleAtStart?.regulationFileId ?? initialState.currentFile?.id;
    const targetArticlesAtStart = targetFileId
      ? (initialState.currentFile?.id === targetFileId && initialState.articles.some(article => articleIds.includes(article.id))
        ? initialState.articles
        : initialState.articlesMap[targetFileId]
          ?? Object.values(initialState.articlesMap).find(articles => articles.some(article => articleIds.includes(article.id)))
          ?? initialState.articles)
      : initialState.articles;
    try {
      const method = 'manual';
      await getCompanyScopedAPI(getAPI(), __companySessionToken)?.batchUpdateArticleStatus(articleIds, isCompliant, method);
      const judgmentTime = Date.now();
      __setForCompanySession(s => {
        const isDisplayedFile = targetFileId
          ? s.currentFile?.id === targetFileId
          : !s.currentFile;
        const baseArticles = targetFileId
          ? (isDisplayedFile && s.articles.some(article => articleIds.includes(article.id))
            ? s.articles
            : s.articlesMap[targetFileId] ?? targetArticlesAtStart)
          : s.articles;
        const updated = baseArticles.map(a => {
          if (!articleIds.includes(a.id)) return a;
          return { ...a, ...createManualAssessmentPatch(isCompliant, judgmentTime) };
        });
        const articlesMap = targetFileId
          ? { ...s.articlesMap, [targetFileId]: updated }
          : s.articlesMap;
        const file = targetFileId
          ? s.regulationFiles.find(item => item.id === targetFileId)
            ?? (initialState.currentFile?.id === targetFileId ? initialState.currentFile : null)
          : isDisplayedFile ? s.currentFile : null;
        if (!file) return { articles: isDisplayedFile ? updated : s.articles, articlesMap };

        const stats = calculateArticleStats(updated);
        const updatedFile = { ...file, ...stats };
        return {
          articles: isDisplayedFile ? updated : s.articles,
          articlesMap,
          currentFile: isDisplayedFile ? updatedFile : s.currentFile,
          regulationFiles: s.regulationFiles.map(item => item.id === updatedFile.id ? updatedFile : item),
        };
      });
    } catch (error) {
      if (!isCompanySessionCurrent(__companySessionToken)) return undefined as never;
      console.error('批量更新状态失败:', error);
      __setForCompanySession({ error: errorMessage(error) });
      throw error;
    }
  },

  refreshModelStatus: async () => {
    const __companySessionToken = captureCompanySession();
    const __setForCompanySession = createCompanySessionSetter(set, __companySessionToken);
    try {
      const result = await getCompanyScopedAPI(getAPI(), __companySessionToken)?.getModelStatus();
      if (result?.success) {
        __setForCompanySession({ modelStatus: result.data });
      }
    } catch (error) {
      if (!isCompanySessionCurrent(__companySessionToken)) return undefined as never;
      console.error('获取模型状态失败:', error);
      __setForCompanySession({ error: errorMessage(error) });
    }
  },

  refreshCurrentFile: async () => {
    const __companySessionToken = captureCompanySession();
    const __setForCompanySession = createCompanySessionSetter(set, __companySessionToken);
    const state = get();
    if (!state.currentFile) return;
    const files = state.regulationFiles;
    const freshFile = files.find(f => f.id === state.currentFile!.id);
    if (freshFile) {
      __setForCompanySession({ currentFile: freshFile });
    }
  },

  loadCategories: async () => {
    const __companySessionToken = captureCompanySession();
    const __setForCompanySession = createCompanySessionSetter(set, __companySessionToken);
    try {
      const result = await getCompanyScopedAPI(getAPI(), __companySessionToken)?.getCategories();
      if (result?.success) {
        __setForCompanySession({ categories: result.data });
      }
    } catch (error) {
      if (!isCompanySessionCurrent(__companySessionToken)) return undefined as never;
      console.error('加载分类列表失败:', error);
      __setForCompanySession({ error: errorMessage(error) });
    }
  },

  updateFileCategory: async (fileId, categoryId) => {
    const __companySessionToken = captureCompanySession();
    const __setForCompanySession = createCompanySessionSetter(set, __companySessionToken);
    try {
      await getCompanyScopedAPI(getAPI(), __companySessionToken)?.updateFileCategory(fileId, categoryId);
      const state = get();
      const category = state.categories.find(c => c.id === categoryId);
      const categoryName = category?.name || null;

      __setForCompanySession(s => ({
        regulationFiles: s.regulationFiles.map(f =>
          f.id === fileId
            ? { ...f, categoryId, categoryName, categoryManuallySet: true }
            : f
        ),
        currentFile: s.currentFile?.id === fileId
          ? { ...s.currentFile, categoryId, categoryName, categoryManuallySet: true }
          : s.currentFile,
      }));
    } catch (error) {
      if (!isCompanySessionCurrent(__companySessionToken)) return undefined as never;
      console.error('更新文件分类失败:', error);
      __setForCompanySession({ error: errorMessage(error) });
      throw error;
    }
  },

  setSelectedCategory: (categoryId) => {
    set({ selectedCategoryId: categoryId });
  },

  importExcel: async (filePaths: string[]) => {
    const __companySessionToken = captureCompanySession();
    const __setForCompanySession = createCompanySessionSetter(set, __companySessionToken);
    try {
      const result = await getCompanyScopedAPI(getAPI(), __companySessionToken)?.importExcelTemplate(filePaths);
      if (result?.success) {
        await get().loadRegulationFiles();
        return result.data;
      }
      return result;
    } catch (error) {
      if (!isCompanySessionCurrent(__companySessionToken)) return undefined as never;
      console.error('导入 Excel 失败:', error);
      __setForCompanySession({ error: errorMessage(error) });
      throw error;
    }
  },
}));

export const resetRegulationStore = () => {
  articleLoadTokens.clear();
  useRegulationStore.setState({
    regulationFiles: [],
    currentFile: null,
    articles: [],
    articlesMap: {},
    isLoading: false,
    error: null,
    modelStatus: { ready: false, error: null, path: '' },
    categories: [],
    selectedCategoryId: null,
  });
};
