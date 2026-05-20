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
  keywords: string[];

  setActiveArticle: (articleId: string | null) => Promise<void>;
  addKeyword: (keyword: string) => void;
  removeKeyword: (keyword: string) => void;
  editKeyword: (oldKeyword: string, newKeyword: string) => void;
  resetKeywords: () => void;
}

function findMatches(
  article: RegulationArticle,
  activeKeywords: string[],
  allArticles: RegulationArticle[],
  regulationMap: Map<string, string>,
) {
  const content = article.content;
  const detected: string[] = [];
  for (const kw of activeKeywords) {
    if (content.includes(kw)) detected.push(kw);
  }
  if (detected.length === 0) return { detected, matched: [] as MatchedArticle[] };

  const matched: MatchedArticle[] = [];
  for (const other of allArticles) {
    if (other.id === article.id) continue;
    const otherContent = other.content;
    const matchedKws: string[] = [];
    for (const kw of detected) {
      if (otherContent.includes(kw)) matchedKws.push(kw);
    }
    if (matchedKws.length > 0) {
      matched.push({
        article: other,
        regulationName: regulationMap.get(other.regulationFileId) || '未知法规',
        matchedKeywords: matchedKws,
      });
    }
  }

  const sorted = matched.toSorted((a, b) => b.matchedKeywords.length - a.matchedKeywords.length);
  return { detected, matched: sorted };
}

export const useGraphStore = create<GravityState>()(
  persist(
    (set, get) => ({
      currentArticleId: null,
      detectedKeywords: [],
      matchedArticles: [],
      keywords: [...BUILT_IN_KEYWORDS],

      setActiveArticle: async (articleId) => {
        if (!articleId) {
          set(EMPTY_RESULT);
          return;
        }
        if (articleId === get().currentArticleId) return;

        try {
          const { useRegulationStore } = await import('./regulationStore');
          const { articles, regulationFiles } = useRegulationStore.getState();
          const article = articles.find(a => a.id === articleId);
          if (!article) {
            set(EMPTY_RESULT);
            return;
          }
          const regulationMap = new Map(regulationFiles.map(f => [f.id, f.regulationName]));
          const activeKeywords = get().keywords;
          const { detected, matched } = findMatches(article, activeKeywords, articles, regulationMap);
          set({ currentArticleId: articleId, detectedKeywords: detected, matchedArticles: matched });
        } catch (err) {
          console.error('法条引力检索失败:', err);
          set({ currentArticleId: articleId, detectedKeywords: [], matchedArticles: [] });
        }
      },

      addKeyword: (keyword) => {
        const trimmed = keyword.trim();
        if (!trimmed) return;
        set(s => {
          if (s.keywords.includes(trimmed)) return s;
          return { keywords: [...s.keywords, trimmed] };
        });
      },

      removeKeyword: (keyword) => {
        set(s => ({ keywords: s.keywords.filter(k => k !== keyword) }));
      },

      editKeyword: (oldKeyword, newKeyword) => {
        const trimmed = newKeyword.trim();
        if (!trimmed) return;
        set(s => {
          if (!s.keywords.includes(oldKeyword)) return s;
          if (s.keywords.includes(trimmed) && trimmed !== oldKeyword) return s;
          return { keywords: s.keywords.map(k => k === oldKeyword ? trimmed : k) };
        });
      },

      resetKeywords: () => {
        set({ keywords: [...BUILT_IN_KEYWORDS] });
      },
    }),
    {
      name: 'compliance-vault-gravity-keywords',
      partialize: (state) => ({ keywords: state.keywords }),
    }
  )
);
