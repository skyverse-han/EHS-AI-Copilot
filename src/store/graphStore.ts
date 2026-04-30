import { create } from 'zustand';
import { GraphNode, GraphEdge, RegulationFile, RegulationArticle } from '../types';
import { useRegulationStore } from './regulationStore';

interface GraphState {
  nodes: GraphNode[];
  edges: GraphEdge[];
  isLoading: boolean;

  buildGraphFromData: (regulations: RegulationFile[], articlesMap: Record<string, RegulationArticle[]>) => void;
  updateNodeStatus: (articleId: string, status: 'compliant' | 'non_compliant' | 'pending') => void;
  getNodeById: (id: string) => GraphNode | undefined;
  getRelatedNodes: (nodeId: string) => GraphNode[];
  getRelatedEdges: (nodeId: string) => GraphEdge[];
}

export const useGraphStore = create<GraphState>((set, get) => ({
  nodes: [],
  edges: [],
  isLoading: false,

  buildGraphFromData: (regulations, articlesMap) => {
    const nodes: GraphNode[] = [];
    const edges: GraphEdge[] = [];
    const keywordMap = new Map<string, number>();

    const keywords = [
      '网络安全', '数据安全', '个人信息', '隐私', '加密', '认证',
      '审计', '日志', '备份', '应急', '培训', '制度', '管理',
      '保护', '安全', '监测', '预警', '处置', '报告', '评估',
    ];

    for (const reg of regulations) {
      nodes.push({
        id: `reg-${reg.id}`,
        label: reg.regulationName.length > 12 ? reg.regulationName.substring(0, 12) + '...' : reg.regulationName,
        type: 'regulation',
        regulationId: reg.id,
        articleCount: reg.articleCount,
        complianceRate: reg.complianceRate,
        size: 16 + Math.min(reg.articleCount, 50) * 0.2,
        color: '#8b5cf6',
        val: reg.articleCount,
      });

      const articles = articlesMap[reg.id] || [];
      for (const article of articles) {
        const status = article.isCompliant === true ? 'compliant'
          : article.isCompliant === false ? 'non_compliant' : 'pending';

        nodes.push({
          id: `art-${article.id}`,
          label: article.articleNumber,
          type: 'article',
          articleId: article.id,
          articleNumber: article.articleNumber,
          status,
          size: 5,
          color: status === 'compliant' ? '#22c55e' : status === 'non_compliant' ? '#ef4444' : '#f59e0b',
          val: 1,
        });

        edges.push({
          source: `reg-${reg.id}`,
          target: `art-${article.id}`,
          type: 'hierarchy',
          weight: 0.8,
          label: '包含',
        });

        for (const keyword of keywords) {
          if (article.content.includes(keyword)) {
            keywordMap.set(keyword, (keywordMap.get(keyword) || 0) + 1);

            const keywordNodeId = `kw-${keyword}`;
            if (!nodes.find(n => n.id === keywordNodeId)) {
              nodes.push({
                id: keywordNodeId,
                label: keyword,
                type: 'keyword',
                keyword,
                frequency: keywordMap.get(keyword)!,
                size: 6,
                color: '#f59e0b',
                val: 2,
              });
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

    for (const [keyword, count] of keywordMap) {
      const node = nodes.find(n => n.id === `kw-${keyword}`);
      if (node) {
        node.frequency = count;
        node.size = 6 + Math.min(count, 20) * 0.3;
        node.val = count;
      }
    }

    set({ nodes, edges, isLoading: false });
  },

  updateNodeStatus: (articleId, status) => {
    set(s => ({
      nodes: s.nodes.map(n =>
        n.articleId === articleId
          ? {
              ...n,
              status,
              color: status === 'compliant' ? '#22c55e' : status === 'non_compliant' ? '#ef4444' : '#f59e0b',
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
}));
