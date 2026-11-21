import { captureCompanySession, createCompanySessionSetter, getCompanyScopedAPI, isCompanySessionCurrent } from '../renderer/api/companySession';
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { RegulationArticle } from '../types';

const BUILT_IN_KEYWORDS = [
  '重大危险源', '风险分级管控', '隐患排查治理', '双重预防机制', '安全距离',
  '动火作业', '高处作业', '临时用电', '吊装作业', '检维修作业',
  '安全评价', '环境影响评价', '职业病危害评价', '三同时', '排污许可',
  '职业病危害因素', '职业健康监护', '职业禁忌证', '个人防护用品', '职业卫生档案',
  '危险化学品', '危险废物', '突发环境事件', '应急预案', '应急演练',
  '安全生产责任制', '安全投入', '变更管理', '承包商管理', '特种作业人员',
  '安全设施', '安全生产标准化', '安全生产许可证', '职业病危害申报', '清洁生产',
  '消防验收', '压力容器', '压力管道', '起重机械', '机动车辆',
];

const EMPTY_RESULT = { currentArticleId: null as string | null, detectedKeywords: [] as string[], matchedArticles: [] as MatchedArticle[] };

export interface MatchedArticle {
  article: RegulationArticle;
  regulationName: string;
  matchedKeywords: string[];
}

interface GravityState {
  currentArticleId: string | null;
  detectedKeywords: string[];
  matchedArticles: MatchedArticle[];
  isSearching: boolean;
  searchError: string | null;
  keywords: string[];
  scrollToArticleId: string | null;

  setActiveArticle: (articleId: string | null) => Promise<void>;
  setScrollToArticleId: (id: string | null) => void;
  addKeyword: (keyword: string) => void;
  removeKeyword: (keyword: string) => void;
  editKeyword: (oldKeyword: string, newKeyword: string) => void;
  resetKeywords: () => void;
}

let requestIdentity = 0;

export const useGraphStore = create<GravityState>()(
  persist(
    (set, get) => ({
      isSearching: false,
      searchError: null,
      currentArticleId: null,
      detectedKeywords: [],
      matchedArticles: [],
      keywords: [...BUILT_IN_KEYWORDS],
      scrollToArticleId: null,

      setScrollToArticleId: (id) => set({ scrollToArticleId: id }),

      setActiveArticle: async (articleId) => {
        const identity = ++requestIdentity;
        const session = captureCompanySession();
        const current = () => identity === requestIdentity && isCompanySessionCurrent(session);
        set({ ...EMPTY_RESULT, currentArticleId: articleId, isSearching: !!articleId, searchError: null });
        if (!articleId) return;
        try {
          const { useRegulationStore } = await import('./regulationStore');
          if (!current()) return;
          const article = useRegulationStore.getState().articles.find(a => a.id === articleId);
          if (!article) { set({ isSearching: false }); return; }
          const detected = get().keywords.filter(kw => article.content.includes(kw)).slice(0, 8);
          set({ detectedKeywords: detected });
          const api = getCompanyScopedAPI(typeof window !== 'undefined' ? window.electronAPI : null, session);
          if (!api) throw new Error('检索服务不可用');
          const pages = await Promise.all(detected.map(kw => api.searchArticles(kw, { limit: 200 })));
          if (!current()) return;
          const merged = new Map<string, MatchedArticle>();
          pages.forEach((page, index) => {
            if (!page?.success) throw new Error(page?.error || '关联检索失败');
            for (const item of page.data.items) {
              if (item.article.id === articleId || !item.article.content.includes(detected[index])) continue;
              const entry = merged.get(item.article.id) || { article: item.article, regulationName: item.regulationName, matchedKeywords: [] };
              if (!entry.matchedKeywords.includes(detected[index])) entry.matchedKeywords.push(detected[index]);
              merged.set(item.article.id, entry);
            }
          });
          const matched = [...merged.values()].sort((a, b) => b.matchedKeywords.length - a.matchedKeywords.length || a.article.regulationFileId.localeCompare(b.article.regulationFileId) || a.article.id.localeCompare(b.article.id)).slice(0, 100);
          set({ matchedArticles: matched, isSearching: false });
        } catch (error: any) {
          if (current()) set({ matchedArticles: [], isSearching: false, searchError: error.message || '关联检索失败' });
        }
      },

      addKeyword: (keyword) => {
        const trimmed = keyword.trim();
        if (!trimmed) return;
        set(s => {
          if (s.keywords.includes(trimmed)) return s;
          return { keywords: [...s.keywords, trimmed] };
        });
        void get().setActiveArticle(get().currentArticleId);
      },

      removeKeyword: (keyword) => {
        set(s => ({ keywords: s.keywords.filter(k => k !== keyword) }));
        void get().setActiveArticle(get().currentArticleId);
      },

      editKeyword: (oldKeyword, newKeyword) => {
        const trimmed = newKeyword.trim();
        if (!trimmed) return;
        set(s => {
          if (!s.keywords.includes(oldKeyword)) return s;
          if (s.keywords.includes(trimmed) && trimmed !== oldKeyword) return s;
          return { keywords: s.keywords.map(k => k === oldKeyword ? trimmed : k) };
        });
        void get().setActiveArticle(get().currentArticleId);
      },

      resetKeywords: () => {
        set({ keywords: [...BUILT_IN_KEYWORDS] });
        void get().setActiveArticle(get().currentArticleId);
      },
    }),
    {
      name: 'compliance-vault-gravity-keywords',
      partialize: (state) => ({ keywords: state.keywords }),
    }
  )
);

export const resetGraphStore = () => {
  ++requestIdentity;
  useGraphStore.setState({
  isSearching: false,
  searchError: null,
  currentArticleId: null,
  detectedKeywords: [],
  matchedArticles: [],
  scrollToArticleId: null,
});
};
