import { create } from 'zustand';
import { RegulationFile, RegulationArticle, ReasoningLog } from '../types';

declare global {
  interface Window {
    electronAPI: {
      getRegulationFiles: () => Promise<any>;
      getArticles: (regulationFileId: string) => Promise<any>;
      addRegulationFile: (file: RegulationFile, articles: RegulationArticle[]) => Promise<any>;
      deleteRegulationFile: (id: string) => Promise<any>;
      updateArticleStatus: (articleId: string, isCompliant: boolean | null, method: 'manual' | 'auto', confidence?: number) => Promise<any>;
      updateArticleNote: (articleId: string, notes: string) => Promise<any>;
      updateArticleNonCompliance: (articleId: string, detail: any) => Promise<any>;
      saveReasoningLog: (log: ReasoningLog) => Promise<any>;
      getReasoningLogs: (articleId?: string) => Promise<any>;
      updateReasoningLogAction: (logId: string, action: string, overrideValue?: boolean, overrideReason?: string) => Promise<any>;
      computeSimilarity: (text1: string, text2: string) => Promise<any>;
      computeBatchSimilarity: (target: string, candidates: string[]) => Promise<any>;
      getModelStatus: () => Promise<any>;
      generateReport: (type: string, regulationFileId?: string) => Promise<any>;
      getReports: (type?: string) => Promise<any>;
      deleteReport: (id: string) => Promise<any>;
      exportReport: (reportId: string, filePath: string) => Promise<any>;
      getSettings: () => Promise<any>;
      saveSettings: (settings: any) => Promise<any>;
      showOpenDialog: (options: any) => Promise<any>;
      showSaveDialog: (options: any) => Promise<any>;
      exportData: () => Promise<any>;
      importData: (filePath: string) => Promise<any>;
      syncToVault: (regulationFileId: string) => Promise<any>;
      setVaultPath: (path: string) => Promise<any>;
      getVaultPath: () => Promise<any>;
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

  loadRegulationFiles: () => Promise<void>;
  loadArticles: (regulationFileId: string) => Promise<void>;
  addRegulationFile: (file: RegulationFile, articles: RegulationArticle[]) => Promise<void>;
  deleteRegulationFile: (id: string) => Promise<void>;
  setCurrentFile: (file: RegulationFile | null) => void;
  updateArticleStatus: (articleId: string, isCompliant: boolean | null | 'not_applicable') => Promise<void>;
  updateArticleNote: (articleId: string, notes: string) => Promise<void>;
  updateArticleNonCompliance: (articleId: string, detail: { description: string; remediationPlan: string; responsiblePerson: string; deadline: string }) => Promise<void>;
  refreshModelStatus: () => Promise<void>;
  refreshCurrentFile: () => Promise<void>;
}

export const useRegulationStore = create<RegulationState>((set, get) => ({
  regulationFiles: [],
  currentFile: null,
  articles: [],
  articlesMap: {},
  isLoading: false,
  modelStatus: { ready: false, error: null, path: '' },

  loadRegulationFiles: async () => {
    try {
      const result = await window.electronAPI.getRegulationFiles();
      if (result.success) {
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
      const result = await window.electronAPI.getArticles(regulationFileId);
      if (result.success) {
        const articles = result.data as RegulationArticle[];
        set(s => ({
          articles,
          articlesMap: { ...s.articlesMap, [regulationFileId]: articles },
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
      await window.electronAPI.addRegulationFile(file, articles);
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
      await window.electronAPI.deleteRegulationFile(id);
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
      await window.electronAPI.updateArticleStatus(articleId, isCompliant === 'not_applicable' ? null : isCompliant as boolean | null, method);

      set(s => {
        const updatedArticles = s.articles.map(a => {
          if (a.id !== articleId) return a;
          return {
            ...a,
            isCompliant: isCompliant === 'not_applicable' ? 'not_applicable' as const : isCompliant,
            judgmentMethod: isCompliant === 'not_applicable' ? 'pending_review' as const : 'manual' as const,
            judgmentTime: Date.now(),
          };
        });

        const applicable = updatedArticles.filter(a => a.isCompliant !== 'not_applicable');
        const compliantCount = applicable.filter(a => a.isCompliant === true).length;
        const nonCompliantCount = applicable.filter(a => a.isCompliant === false).length;
        const notApplicableCount = updatedArticles.filter(a => a.isCompliant === 'not_applicable').length;
        const unjudgedCount = applicable.filter(a => a.isCompliant === null).length;
        const complianceRate = applicable.length > 0 ? (compliantCount / applicable.length) * 100 : 0;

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
      await window.electronAPI.updateArticleNote(articleId, notes);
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
      await window.electronAPI.updateArticleNonCompliance(articleId, detail);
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

  refreshModelStatus: async () => {
    try {
      const result = await window.electronAPI.getModelStatus();
      if (result.success) {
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
}));
