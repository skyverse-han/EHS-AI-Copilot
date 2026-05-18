import { create } from 'zustand';
import { RegulationFile, RegulationArticle, ReasoningLog, Category } from '../types';

// 安全获取 electronAPI，如果 preload 未加载则返回 null
function getAPI() {
  return typeof window !== 'undefined' && window.electronAPI ? window.electronAPI : null;
}

// articlesMap LRU 缓存（最多保留 3 个文件的条款数据）
const ARTICLES_CACHE_MAX = 3;
function evictArticlesMap(map: Record<string, RegulationArticle[]>): Record<string, RegulationArticle[]> {
  const keys = Object.keys(map);
  if (keys.length <= ARTICLES_CACHE_MAX) return map;
  const toRemove = keys.slice(0, keys.length - ARTICLES_CACHE_MAX);
  const next = { ...map };
  toRemove.forEach(k => delete next[k]);
  return next;
}

declare global {
  interface Window {
    electronAPI: {
      getRegulationFiles: () => Promise<any>;
      getArticles: (regulationFileId: string) => Promise<any>;
      addRegulationFile: (file: RegulationFile, articles: RegulationArticle[]) => Promise<any>;
      deleteRegulationFile: (id: string) => Promise<any>;
      batchDeleteFiles: (ids: string[]) => Promise<any>;
      updateRegulationFile: (file: RegulationFile) => Promise<any>;
      updateArticleStatus: (articleId: string, isCompliant: boolean | null, method: 'manual' | 'auto', confidence?: number) => Promise<any>;
      updateArticleNote: (articleId: string, notes: string) => Promise<any>;
      updateArticleNonCompliance: (articleId: string, detail: any) => Promise<any>;
      updateArticleContent: (articleId: string, content: string) => Promise<any>;
      deleteArticle: (articleId: string) => Promise<any>;
      addArticle: (article: any) => Promise<any>;
      batchUpdateArticleStatus: (articleIds: string[], isCompliant: boolean | null, method: string) => Promise<any>;
      saveReasoningLog: (log: ReasoningLog) => Promise<any>;
      getReasoningLogs: (articleId?: string) => Promise<any>;
      updateReasoningLogAction: (logId: string, action: string, overrideValue?: boolean, overrideReason?: string) => Promise<any>;
      computeSimilarity: (text1: string, text2: string) => Promise<any>;
      computeBatchSimilarity: (target: string, candidates: string[]) => Promise<any>;
      getModelStatus: () => Promise<any>;
      generateReport: (type: string, regulationFileId?: string, fileIds?: string[]) => Promise<any>;
      getReports: (type?: string) => Promise<any>;
      deleteReport: (id: string) => Promise<any>;
      exportReport: (reportId: string, filePath: string) => Promise<any>;
      getSettings: () => Promise<any>;
      showMessageBox: (options: any) => Promise<any>;
      saveSettings: (settings: any) => Promise<any>;
      showOpenDialog: (options: any) => Promise<any>;
      showSaveDialog: (options: any) => Promise<any>;
      exportData: () => Promise<any>;
      importData: (filePath: string) => Promise<any>;
      exportArticlesExcel: (regulationFileId: string) => Promise<any>;
      exportInventoryExcel: () => Promise<any>;
      exportFileClausesExcel: (regulationFileId: string) => Promise<any>;
      syncToVault: (regulationFileId: string) => Promise<any>;
      setVaultPath: (path: string) => Promise<any>;
      getVaultPath: () => Promise<any>;
      updateArticleReasoning: (articleId: string, reasoning: any) => Promise<any>;
      needsSetup: () => Promise<any>;
      getCompanyConfig: () => Promise<any>;
      getActiveCompany: () => Promise<any>;
      createCompany: (info: any) => Promise<any>;
      switchCompany: (id: string) => Promise<any>;
      deleteCompany: (id: string) => Promise<any>;
      updateCompanyDataPath: (id: string, newBasePath: string) => Promise<any>;
      getStartupState: () => Promise<any>;
      scanCompanyData: (scanPath?: string) => Promise<any>;
      recoverCompany: (dataPath: string) => Promise<any>;
      validateCompanyData: (dirPath: string) => Promise<any>;
      getCategories: () => Promise<any>;
      updateFileCategory: (fileId: string, categoryId: string) => Promise<any>;
    };
  }
}

interface RegulationState {
  regulationFiles: RegulationFile[];
  currentFile: RegulationFile | null;
  articles: RegulationArticle[];
  articlesMap: Record<string, RegulationArticle[]>;
  isLoading: boolean;
  modelStatus: { ready: boolean; error: string | null; path: string };
  categories: Category[];
  selectedCategoryId: string | null;

  loadRegulationFiles: () => Promise<void>;
  loadArticles: (regulationFileId: string) => Promise<void>;
  addRegulationFile: (file: RegulationFile, articles: RegulationArticle[]) => Promise<void>;
  deleteRegulationFile: (id: string) => Promise<void>;
  batchDeleteFiles: (ids: string[]) => Promise<void>;
  updateRegulationFile: (file: RegulationFile) => Promise<void>;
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
  modelStatus: { ready: false, error: null, path: '' },
  categories: [],
  selectedCategoryId: null,

  loadRegulationFiles: async () => {
    try {
      const result = await getAPI()?.getRegulationFiles();
      if (result?.success) {
        set({ regulationFiles: result.data });
      }
    } catch (error) {
      console.error('加载法规文件失败:', error);
    }
  },

  loadArticles: async (regulationFileId: string) => {
    const state = get();
    if (state.articlesMap[regulationFileId]) {
      set({ articles: state.articlesMap[regulationFileId] });
      return;
    }

    set({ isLoading: true });
    try {
      const result = await getAPI()?.getArticles(regulationFileId);
      if (result?.success) {
        const articles = result.data as RegulationArticle[];
        set(s => ({
          articles,
          articlesMap: evictArticlesMap({ ...s.articlesMap, [regulationFileId]: articles }),
          isLoading: false,
        }));
      }
    } catch (error) {
      console.error('加载条款失败:', error);
      set({ isLoading: false });
    }
  },

  addRegulationFile: async (file, articles) => {
    try {
      await getAPI()?.addRegulationFile(file, articles);
      set(s => ({
        regulationFiles: [file, ...s.regulationFiles],
        currentFile: file,
        articles,
        articlesMap: { ...s.articlesMap, [file.id]: articles },
      }));
    } catch (error) {
      console.error('添加法规文件失败:', error);
    }
  },

  deleteRegulationFile: async (id) => {
    try {
      await getAPI()?.deleteRegulationFile(id);
      const { useUIStore } = await import('./uiStore');
      useUIStore.getState().closeTabsByRegulationFileId(id);
      set(s => {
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
      console.error('删除法规文件失败:', error);
    }
  },

  batchDeleteFiles: async (ids) => {
    try {
      const api = getAPI();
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
      set(s => {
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
      console.error('批量删除法规文件失败:', error);
      throw error;
    }
  },

  updateRegulationFile: async (file) => {
    try {
      await getAPI()?.updateRegulationFile(file);
      set(s => ({
        regulationFiles: s.regulationFiles.map(f => f.id === file.id ? file : f),
        currentFile: s.currentFile?.id === file.id ? file : s.currentFile,
      }));
    } catch (error) {
      console.error('更新法规文件失败:', error);
      throw error;
    }
  },

  setCurrentFile: (file) => {
    if (!file) {
      set({ currentFile: null, articles: [] });
      return;
    }
    const state = get();
    const cached = state.articlesMap[file.id];
    set({ currentFile: file, articles: cached || [] });
    if (!cached) {
      get().loadArticles(file.id);
    }
  },

  updateArticleStatus: async (articleId, isCompliant) => {
    const method: 'manual' | 'auto' = 'manual';
    try {
      await getAPI()?.updateArticleStatus(articleId, isCompliant === 'not_applicable' ? null : isCompliant as boolean | null, method);

      set(s => {
        // 增量统计：找到旧值，对比新值，+1/-1
        const oldArticle = s.articles.find(a => a.id === articleId);
        const oldStatus = oldArticle?.isCompliant;
        const newStatus = isCompliant === 'not_applicable' ? 'not_applicable' as const : isCompliant;

        const updatedArticles = s.articles.map(a =>
          a.id === articleId ? { ...a, isCompliant: newStatus, judgmentMethod: (isCompliant === 'not_applicable' ? 'pending_review' : 'manual') as any, judgmentTime: Date.now() } : a
        );

        // 增量计算统计
        const file = s.currentFile;
        if (!file) return { articles: updatedArticles };
        let { compliantCount, nonCompliantCount, notApplicableCount, unjudgedCount } = file;

        // 减少旧状态计数
        if (oldStatus === true) compliantCount--;
        else if (oldStatus === false) nonCompliantCount--;
        else if (oldStatus === 'not_applicable') notApplicableCount--;
        else unjudgedCount--;

        // 增加新状态计数
        if (newStatus === true) compliantCount++;
        else if (newStatus === false) nonCompliantCount++;
        else if (newStatus === 'not_applicable') notApplicableCount++;
        else unjudgedCount++;

        const applicableCount = updatedArticles.length - notApplicableCount;
        const complianceRate = applicableCount > 0 ? (compliantCount / applicableCount) * 100 : 0;

        const updatedFile = s.currentFile ? {
          ...s.currentFile,
          compliantCount,
          nonCompliantCount,
          notApplicableCount,
          unjudgedCount,
          complianceRate,
          articleCount: updatedArticles.length,
        } : null;

        const articlesMap = { ...s.articlesMap };
        if (updatedFile) articlesMap[updatedFile.id] = updatedArticles;

        return {
          articles: updatedArticles,
          currentFile: updatedFile,
          regulationFiles: s.regulationFiles.map(f => f.id === updatedFile?.id ? updatedFile : f),
          articlesMap,
        };
      });
    } catch (error) {
      console.error('更新条款状态失败:', error);
    }
  },

  updateArticleNote: async (articleId, notes) => {
    try {
      await getAPI()?.updateArticleNote(articleId, notes);
      set(s => {
        const updated = s.articles.map(a => a.id === articleId ? { ...a, notes } : a);
        const articlesMap = { ...s.articlesMap };
        if (s.currentFile) articlesMap[s.currentFile.id] = updated;
        return { articles: updated, articlesMap };
      });
    } catch (error) {
      console.error('更新备注失败:', error);
    }
  },

  updateArticleNonCompliance: async (articleId, detail) => {
    try {
      await getAPI()?.updateArticleNonCompliance(articleId, detail);
      set(s => {
        const updated = s.articles.map(a =>
          a.id === articleId ? { ...a, nonComplianceDetail: detail } : a
        );
        const articlesMap = { ...s.articlesMap };
        if (s.currentFile) articlesMap[s.currentFile.id] = updated;
        return { articles: updated, articlesMap };
      });
    } catch (error) {
      console.error('更新不合规详情失败:', error);
    }
  },

  updateArticleContent: async (articleId, content) => {
    try {
      await getAPI()?.updateArticleContent(articleId, content);
      set(s => {
        const updated = s.articles.map(a => a.id === articleId ? { ...a, content } : a);
        const articlesMap = { ...s.articlesMap };
        if (s.currentFile) articlesMap[s.currentFile.id] = updated;
        return { articles: updated, articlesMap };
      });
    } catch (error) {
      console.error('更新条款内容失败:', error);
    }
  },

  updateArticleReasoning: async (articleId, reasoning) => {
    try {
      await getAPI()?.updateArticleReasoning(articleId, reasoning);
      set(s => {
        const updated = s.articles.map(a => a.id === articleId ? { ...a, reasoningResult: reasoning } : a);
        const articlesMap = { ...s.articlesMap };
        if (s.currentFile) articlesMap[s.currentFile.id] = updated;
        return { articles: updated, articlesMap };
      });
    } catch (error) {
      console.error('更新推理结果失败:', error);
    }
  },

  deleteArticle: async (articleId) => {
    try {
      await getAPI()?.deleteArticle(articleId);
      set(s => {
        const updated = s.articles.filter(a => a.id !== articleId);
        const articlesMap = { ...s.articlesMap };
        if (s.currentFile) {
          articlesMap[s.currentFile.id] = updated;
          // 更新统计
          const file = s.currentFile;
          const applicable = updated.filter(a => a.isCompliant !== 'not_applicable');
          const compliantCount = applicable.filter(a => a.isCompliant === true).length;
          const nonCompliantCount = applicable.filter(a => a.isCompliant === false).length;
          const unjudgedCount = applicable.filter(a => a.isCompliant === null).length;
          const notApplicableCount = updated.filter(a => a.isCompliant === 'not_applicable').length;
          const complianceRate = applicable.length > 0 ? (compliantCount / applicable.length) * 100 : 0;
          const updatedFile = { ...file, articleCount: updated.length, compliantCount, nonCompliantCount, unjudgedCount, notApplicableCount, complianceRate };
          return { articles: updated, articlesMap, currentFile: updatedFile, regulationFiles: s.regulationFiles.map(f => f.id === file.id ? updatedFile : f) };
        }
        return { articles: updated, articlesMap };
      });
    } catch (error) {
      console.error('删除条款失败:', error);
    }
  },

  addArticle: async (regulationFileId, articleNumber, content) => {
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
      await getAPI()?.addArticle(article);
      set(s => {
        const updated = [...s.articles, article];
        const articlesMap = { ...s.articlesMap };
        if (s.currentFile) {
          articlesMap[s.currentFile.id] = updated;
          const file = s.currentFile;
          const updatedFile = { ...file, articleCount: updated.length, unjudgedCount: updated.filter(a => a.isCompliant === null).length };
          return { articles: updated, articlesMap, currentFile: updatedFile, regulationFiles: s.regulationFiles.map(f => f.id === file.id ? updatedFile : f) };
        }
        return { articles: updated, articlesMap };
      });
    } catch (error) {
      console.error('添加条款失败:', error);
    }
  },

  batchUpdateStatus: async (articleIds, isCompliant) => {
    try {
      const method = 'manual';
      await getAPI()?.batchUpdateArticleStatus(articleIds, isCompliant === 'not_applicable' ? null : isCompliant as boolean | null, method);
      set(s => {
        const updated = s.articles.map(a => {
          if (!articleIds.includes(a.id)) return a;
          return {
            ...a,
            isCompliant: isCompliant === 'not_applicable' ? 'not_applicable' as const : isCompliant,
            judgmentMethod: isCompliant === 'not_applicable' ? 'pending_review' as const : 'manual' as const,
            judgmentTime: Date.now(),
          };
        });
        const articlesMap = { ...s.articlesMap };
        if (s.currentFile) {
          articlesMap[s.currentFile.id] = updated;
          const applicable = updated.filter(a => a.isCompliant !== 'not_applicable');
          const compliantCount = applicable.filter(a => a.isCompliant === true).length;
          const nonCompliantCount = applicable.filter(a => a.isCompliant === false).length;
          const unjudgedCount = applicable.filter(a => a.isCompliant === null).length;
          const notApplicableCount = updated.filter(a => a.isCompliant === 'not_applicable').length;
          const complianceRate = applicable.length > 0 ? (compliantCount / applicable.length) * 100 : 0;
          const file = s.currentFile;
          const updatedFile = { ...file, compliantCount, nonCompliantCount, unjudgedCount, notApplicableCount, complianceRate };
          return { articles: updated, articlesMap, currentFile: updatedFile, regulationFiles: s.regulationFiles.map(f => f.id === file.id ? updatedFile : f) };
        }
        return { articles: updated, articlesMap };
      });
    } catch (error) {
      console.error('批量更新状态失败:', error);
    }
  },

  refreshModelStatus: async () => {
    try {
      const result = await getAPI()?.getModelStatus();
      if (result?.success) {
        set({ modelStatus: result.data });
      }
    } catch (error) {
      console.error('获取模型状态失败:', error);
    }
  },

  refreshCurrentFile: async () => {
    const state = get();
    if (!state.currentFile) return;
    const files = state.regulationFiles;
    const freshFile = files.find(f => f.id === state.currentFile!.id);
    if (freshFile) {
      set({ currentFile: freshFile });
    }
  },

  loadCategories: async () => {
    if (get().categories.length > 0) return;
    try {
      const result = await getAPI()?.getCategories();
      if (result?.success) {
        set({ categories: result.data });
      }
    } catch (error) {
      console.error('加载分类列表失败:', error);
    }
  },

  updateFileCategory: async (fileId, categoryId) => {
    try {
      await getAPI()?.updateFileCategory(fileId, categoryId);
      const state = get();
      const category = state.categories.find(c => c.id === categoryId);
      const categoryName = category?.name || null;

      set(s => ({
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
      console.error('更新文件分类失败:', error);
      throw error;
    }
  },

  setSelectedCategory: (categoryId) => {
    set({ selectedCategoryId: categoryId });
  },
}));
