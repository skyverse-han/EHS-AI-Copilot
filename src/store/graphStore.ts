import { create } from 'zustand';
import { GraphNode, GraphEdge, RegulationFile, RegulationArticle } from '../types';

// 图谱设置（Obsidian 风格）
interface GraphSettings {
  // 外观
  showArrows: boolean;
  textOpacity: number;        // 0-100
  nodeSizeMultiplier: number; // 0.5-2.0
  lineWidthMultiplier: number; // 0.5-3.0
  // 力学
  centerGravity: number;      // 0.005-0.1
  repulsion: number;          // 50-500
  attraction: number;         // 0.01-0.1
  linkLength: number;         // 30-200
}

const DEFAULT_SETTINGS: GraphSettings = {
  showArrows: false,
  textOpacity: 85,
  nodeSizeMultiplier: 1.0,
  lineWidthMultiplier: 1.0,
  centerGravity: 0.02,
  repulsion: 120,
  attraction: 0.03,
  linkLength: 80,
};

interface GraphState {
  nodes: GraphNode[];
  edges: GraphEdge[];
  isLoading: boolean;
  settings: GraphSettings;
  animationPlaying: boolean;

  buildGraphFromData: (regulations: RegulationFile[], articlesMap: Record<string, RegulationArticle[]>) => void;
  updateNodeStatus: (articleId: string, status: 'compliant' | 'non_compliant' | 'pending') => void;
  getNodeById: (id: string) => GraphNode | undefined;
  getRelatedNodes: (nodeId: string) => GraphNode[];
  getRelatedEdges: (nodeId: string) => GraphEdge[];
  updateGraphSettings: (partial: Partial<GraphSettings>) => void;
  setAnimationPlaying: (playing: boolean) => void;
}

export const useGraphStore = create<GraphState>((set, get) => ({
  nodes: [],
  edges: [],
  isLoading: false,
  settings: { ...DEFAULT_SETTINGS },
  animationPlaying: false,

  buildGraphFromData: (regulations, articlesMap) => {
    const nodes: GraphNode[] = [];
    const edges: GraphEdge[] = [];
    const keywordMap = new Map<string, number>();
    const nodeIdSet = new Set<string>();

    const keywords = [
      '网络安全', '数据安全', '个人信息', '隐私', '加密', '认证',
      '审计', '日志', '备份', '应急', '培训', '制度', '管理',
      '保护', '安全', '监测', '预警', '处置', '报告', '评估',
    ];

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
        for (const keyword of keywords) {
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

    set({ nodes, edges, isLoading: false, animationPlaying: true });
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
}));
