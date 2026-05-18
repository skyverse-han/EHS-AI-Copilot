import { create } from 'zustand';
import { GraphNode, GraphEdge, RegulationFile, RegulationArticle } from '../types';

interface GraphSettings {
  showArrows: boolean;
  textOpacity: number;
  nodeSizeMultiplier: number;
  lineWidthMultiplier: number;
  centerGravity: number;
  repulsion: number;
  attraction: number;
  linkLength: number;
}

const DEFAULT_SETTINGS: GraphSettings = {
  showArrows: false,
  textOpacity: 85,
  nodeSizeMultiplier: 1.0,
  lineWidthMultiplier: 1.0,
  centerGravity: 0.01,
  repulsion: 80,
  attraction: 0.015,
  linkLength: 100,
};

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

const STORAGE_KEY = 'compliance-vault-graph-keywords';

function loadKeywords(): string[] {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved) {
      const parsed = JSON.parse(saved);
      if (Array.isArray(parsed) && parsed.length > 0) return parsed;
    }
  } catch {}
  return [...BUILT_IN_KEYWORDS];
}

function saveKeywords(keywords: string[]) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(keywords));
  } catch {}
}

interface GraphState {
  nodes: GraphNode[];
  edges: GraphEdge[];
  isLoading: boolean;
  settings: GraphSettings;
  animationPlaying: boolean;
  keywords: string[];

  buildGraphFromData: (regulations: RegulationFile[], articlesMap: Record<string, RegulationArticle[]>) => void;
  updateNodeStatus: (articleId: string, status: 'compliant' | 'non_compliant' | 'pending') => void;
  getNodeById: (id: string) => GraphNode | undefined;
  getRelatedNodes: (nodeId: string) => GraphNode[];
  getRelatedEdges: (nodeId: string) => GraphEdge[];
  updateGraphSettings: (partial: Partial<GraphSettings>) => void;
  setAnimationPlaying: (playing: boolean) => void;
  addKeyword: (keyword: string) => void;
  removeKeyword: (keyword: string) => void;
  editKeyword: (oldKeyword: string, newKeyword: string) => void;
  resetKeywords: () => void;
  rebuildGraph: () => void;
}

let lastRegulations: RegulationFile[] = [];
let lastArticlesMap: Record<string, RegulationArticle[]> = {};

function buildNodesAndEdges(
  regulations: RegulationFile[],
  articlesMap: Record<string, RegulationArticle[]>,
  activeKeywords: string[],
) {
  const nodes: GraphNode[] = [];
  const edges: GraphEdge[] = [];
  const keywordMap = new Map<string, number>();
  const nodeIdSet = new Set<string>();
  const activeKeywordSet = new Set(activeKeywords);

  for (const reg of regulations) {
    const regNodeId = `reg-${reg.id}`;
    nodeIdSet.add(regNodeId);
    nodes.push({
      id: regNodeId,
      label: reg.regulationName.length > 12 ? reg.regulationName.substring(0, 12) + '...' : reg.regulationName,
      type: 'regulation',
      regulationId: reg.id,
      articleCount: reg.articleCount,
      complianceRate: reg.complianceRate,
      size: 16 + Math.min(reg.articleCount, 50) * 0.2,
      color: '#a78bfa',
      val: reg.articleCount,
      createdAt: reg.uploadTime,
    });

    const articles = articlesMap[reg.id] || [];
    for (let idx = 0; idx < articles.length; idx++) {
      const article = articles[idx];
      const status = article.isCompliant === true ? 'compliant'
        : article.isCompliant === false ? 'non_compliant' : 'pending';
      const artNodeId = `art-${article.id}`;
      nodeIdSet.add(artNodeId);

      nodes.push({
        id: artNodeId,
        label: article.articleNumber,
        type: 'article',
        articleId: article.id,
        articleNumber: article.articleNumber,
        status,
        size: 5,
        color: status === 'compliant' ? '#34d399' : status === 'non_compliant' ? '#f87171' : '#fbbf24',
        val: 1,
        createdAt: reg.uploadTime + (idx + 1) * 100,
      });

      edges.push({
        source: `reg-${reg.id}`,
        target: `art-${article.id}`,
        type: 'hierarchy',
        weight: 0.8,
        label: '包含',
      });

      let kwIdx = 0;
      for (const keyword of activeKeywordSet) {
        if (article.content.includes(keyword)) {
          keywordMap.set(keyword, (keywordMap.get(keyword) || 0) + 1);

          const keywordNodeId = `kw-${keyword}`;
          if (!nodeIdSet.has(keywordNodeId)) {
            nodeIdSet.add(keywordNodeId);
            nodes.push({
              id: keywordNodeId,
              label: keyword,
              type: 'keyword',
              keyword,
              frequency: keywordMap.get(keyword)!,
              size: 6,
              color: '#fbbf24',
              val: 2,
              createdAt: reg.uploadTime + (articles.length + 1) * 100 + kwIdx * 50,
            });
            kwIdx++;
          }

          edges.push({
            source: `art-${article.id}`,
            target: keywordNodeId,
            type: 'keyword',
            weight: 0.3,
          });
        }
      }
    }
  }

  const nodesById = new Map(nodes.map(n => [n.id, n]));
  for (const [keyword, count] of keywordMap) {
    const node = nodesById.get(`kw-${keyword}`);
    if (node) {
      node.frequency = count;
      node.size = 6 + Math.min(count, 20) * 0.3;
      node.val = count;
    }
  }

  return { nodes, edges };
}

export const useGraphStore = create<GraphState>((set, get) => ({
  nodes: [],
  edges: [],
  isLoading: false,
  settings: { ...DEFAULT_SETTINGS },
  animationPlaying: false,
  keywords: loadKeywords(),

  buildGraphFromData: (regulations, articlesMap) => {
    lastRegulations = regulations;
    lastArticlesMap = articlesMap;

    const activeKeywords = get().keywords;
    const { nodes, edges } = buildNodesAndEdges(regulations, articlesMap, activeKeywords);

    set({
      nodes,
      edges,
      isLoading: false,
      animationPlaying: true,
    });
  },

  updateNodeStatus: (articleId, status) => {
    set(s => ({
      nodes: s.nodes.map(n =>
        n.articleId === articleId
          ? {
              ...n,
              status,
              color: status === 'compliant' ? '#34d399' : status === 'non_compliant' ? '#f87171' : '#fbbf24',
            }
          : n
      ),
    }));
  },

  getNodeById: (id) => get().nodes.find(n => n.id === id),

  getRelatedNodes: (nodeId) => {
    const { nodes, edges } = get();
    const relatedIds = new Set<string>();
    for (const edge of edges) {
      if (edge.source === nodeId) relatedIds.add(edge.target);
      if (edge.target === nodeId) relatedIds.add(edge.source);
    }
    return nodes.filter(n => relatedIds.has(n.id));
  },

  getRelatedEdges: (nodeId) => {
    return get().edges.filter(e => e.source === nodeId || e.target === nodeId);
  },

  updateGraphSettings: (partial) => {
    set(s => ({ settings: { ...s.settings, ...partial } }));
  },

  setAnimationPlaying: (playing) => set({ animationPlaying: playing }),

  addKeyword: (keyword) => {
    const trimmed = keyword.trim();
    if (!trimmed) return;
    set(s => {
      if (s.keywords.includes(trimmed)) return s;
      const updated = [...s.keywords, trimmed];
      saveKeywords(updated);
      return { keywords: updated };
    });
    get().rebuildGraph();
  },

  removeKeyword: (keyword) => {
    set(s => {
      const updated = s.keywords.filter(k => k !== keyword);
      saveKeywords(updated);
      return { keywords: updated };
    });
    get().rebuildGraph();
  },

  editKeyword: (oldKeyword, newKeyword) => {
    const trimmed = newKeyword.trim();
    if (!trimmed) return;
    set(s => {
      if (!s.keywords.includes(oldKeyword)) return s;
      if (s.keywords.includes(trimmed) && trimmed !== oldKeyword) return s;
      const updated = s.keywords.map(k => k === oldKeyword ? trimmed : k);
      saveKeywords(updated);
      return { keywords: updated };
    });
    get().rebuildGraph();
  },

  resetKeywords: () => {
    const defaults = [...BUILT_IN_KEYWORDS];
    saveKeywords(defaults);
    set({ keywords: defaults });
    get().rebuildGraph();
  },

  rebuildGraph: () => {
    if (lastRegulations.length === 0) return;
    const activeKeywords = get().keywords;
    const { nodes, edges } = buildNodesAndEdges(lastRegulations, lastArticlesMap, activeKeywords);
    set({ nodes, edges, animationPlaying: true });
  },
}));
