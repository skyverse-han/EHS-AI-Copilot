import { create } from 'zustand';
import { RegulationFile, RegulationArticle } from '../types';

interface UploadState {
  uploadedFiles: RegulationFile[];
  currentFile: RegulationFile | null;
  articles: RegulationArticle[];
  fileArticlesMap: Record<string, RegulationArticle[]>; // 存储每个文件的articles
  setUploadedFiles: (files: RegulationFile[]) => void;
  addUploadedFile: (file: RegulationFile) => void;
  setCurrentFile: (file: RegulationFile, articles?: RegulationArticle[]) => void;
  setArticles: (articles: RegulationArticle[]) => void;
  updateArticleStatus: (articleId: string, isCompliant: boolean | null | 'not_applicable') => void;
  updateArticleNotes: (articleId: string, notes: string) => void;
  getFileArticles: (fileId: string) => RegulationArticle[];
}

export const useUploadStore = create<UploadState>((set, get) => ({
  uploadedFiles: [],
  currentFile: null,
  articles: [],
  fileArticlesMap: {},
  setUploadedFiles: (files) => set({ uploadedFiles: files }),
  addUploadedFile: (file) => set((state) => ({ 
    uploadedFiles: [file, ...state.uploadedFiles],
    currentFile: file 
  })),
  setCurrentFile: (file, articles) => set((state) => {
    // 如果提供了articles，保存到fileArticlesMap
    let updatedFileArticlesMap = { ...state.fileArticlesMap };
    let currentArticles = state.articles;
    
    if (articles) {
      updatedFileArticlesMap[file.id] = articles;
      currentArticles = articles;
    } else {
      // 如果没有提供articles，从fileArticlesMap中获取
      currentArticles = updatedFileArticlesMap[file.id] || [];
    }
    
    return {
      currentFile: file,
      articles: currentArticles,
      fileArticlesMap: updatedFileArticlesMap
    };
  }),
  setArticles: (articles) => set((state) => {
    // 保存articles到当前文件
    const updatedFileArticlesMap = { ...state.fileArticlesMap };
    if (state.currentFile) {
      updatedFileArticlesMap[state.currentFile.id] = articles;
    }
    return {
      articles,
      fileArticlesMap: updatedFileArticlesMap
    };
  }),
  updateArticleStatus: (articleId, isCompliant) => set((state) => {
    // 将 'not_applicable' 转换为实际存储值
    const actualValue = isCompliant === 'not_applicable' ? 'not_applicable' as const : isCompliant;
    const method = isCompliant === 'not_applicable' ? 'pending_review' as const : 'manual' as const;

    const updatedArticles = state.articles.map(article =>
      article.id === articleId
        ? { ...article, isCompliant: actualValue, judgmentMethod: method, judgmentTime: Date.now() }
        : article
    );

    // 计算新的统计数字
    const compliantCount = updatedArticles.filter(article => article.isCompliant === true).length;
    const nonCompliantCount = updatedArticles.filter(article => article.isCompliant === false).length;
    const notApplicableCount = updatedArticles.filter(article => article.isCompliant === 'not_applicable').length;
    const unjudgedCount = updatedArticles.filter(article => article.isCompliant === null).length;
    const totalCount = updatedArticles.length;

    // 合规率计算：(合规条款数量 ÷ (总条款数量 - 不涉及条款数量)) × 100%
    const applicableCount = totalCount - notApplicableCount;
    const complianceRate = applicableCount > 0 ? (compliantCount / applicableCount) * 100 : 0;

    // 更新currentFile的统计数字
    const updatedCurrentFile = state.currentFile ? {
      ...state.currentFile,
      compliantCount,
      nonCompliantCount,
      unjudgedCount,
      notApplicableCount,
      complianceRate
    } : null;

    // 更新uploadedFiles中对应的文件
    const updatedUploadedFiles = state.uploadedFiles.map(file =>
      file.id === updatedCurrentFile?.id ? updatedCurrentFile : file
    );

    // 更新fileArticlesMap中的articles
    const updatedFileArticlesMap = { ...state.fileArticlesMap };
    if (state.currentFile) {
      updatedFileArticlesMap[state.currentFile.id] = updatedArticles;
    }

    return {
      articles: updatedArticles,
      currentFile: updatedCurrentFile,
      uploadedFiles: updatedUploadedFiles,
      fileArticlesMap: updatedFileArticlesMap
    };
  }),
  updateArticleNotes: (articleId, notes) => set((state) => {
    // 更新articles数组
    const updatedArticles = state.articles.map(article =>
      article.id === articleId
        ? { ...article, notes }
        : article
    );

    // 更新fileArticlesMap中的articles
    const updatedFileArticlesMap = { ...state.fileArticlesMap };
    if (state.currentFile) {
      updatedFileArticlesMap[state.currentFile.id] = updatedArticles;
    }

    return {
      articles: updatedArticles,
      fileArticlesMap: updatedFileArticlesMap
    };
  }),
  getFileArticles: (fileId) => {
    const state = get();
    return state.fileArticlesMap[fileId] || [];
  }
}));

export const resetUploadStore = () => useUploadStore.setState({
  uploadedFiles: [],
  currentFile: null,
  articles: [],
  fileArticlesMap: {},
});
