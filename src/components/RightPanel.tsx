import React, { useEffect, useCallback, useRef, useState } from 'react';
import { useGraphStore } from '../store/graphStore';
import { useRegulationStore } from '../store/regulationStore';
import { useUIStore } from '../store/uiStore';

const RightPanel: React.FC = () => {
  const { nodes, edges, buildGraphFromData } = useGraphStore();
  const { regulationFiles, articlesMap } = useRegulationStore();
  const { graphFilter, setGraphFilter, hoveredNodeId, setHoveredNode, setGraphFocusNode } = useUIStore();
  const [searchText, setSearchText] = useState('');
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const animFrameRef = useRef<number>(0);
  const nodesRef = useRef(nodes);
  const [selectedNode, setSelectedNode] = useState<string | null>(null);

  useEffect(() => {
    if (regulationFiles.length > 0) {
      buildGraphFromData(regulationFiles, articlesMap);
    }
  }, [regulationFiles, articlesMap, buildGraphFromData]);

  useEffect(() => {
    nodesRef.current = nodes;
  }, [nodes]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const filteredNodes = nodes.filter(n => {
      if (searchText && !n.label.includes(searchText)) return false;
      if (!graphFilter.nodeTypes.includes(n.type)) return false;
      if (n.status && !graphFilter.statusFilter.includes(n.status)) return false;
      return true;
    });

    const nodeIds = new Set(filteredNodes.map(n => n.id));
    const filteredEdges = edges.filter(e => nodeIds.has(e.source) && nodeIds.has(e.target));

    const positions = new Map<string, { x: number; y: number }>();
    const width = canvas.width;
    const height = canvas.height;
    const centerX = width / 2;
    const centerY = height / 2;

    filteredNodes.forEach((node, i) => {
      const angle = (2 * Math.PI * i) / filteredNodes.length;
      const radius = node.type === 'regulation' ? 120 : node.type === 'keyword' ? 200 : 160;
      positions.set(node.id, {
        x: centerX + Math.cos(angle) * radius + (Math.random() - 0.5) * 20,
        y: centerY + Math.sin(angle) * radius + (Math.random() - 0.5) * 20,
      });
    });

    let dragNode: string | null = null;
    let dragOffset = { x: 0, y: 0 };

    const render = () => {
      ctx.clearRect(0, 0, width, height);
      ctx.fillStyle = '#16213e';
      ctx.fillRect(0, 0, width, height);

      for (const edge of filteredEdges) {
        const sPos = positions.get(edge.source);
        const tPos = positions.get(edge.target);
        if (!sPos || !tPos) continue;

        const isHighlighted = hoveredNodeId && (edge.source === hoveredNodeId || edge.target === hoveredNodeId);
        ctx.strokeStyle = isHighlighted ? '#3b82f6' : '#334155';
        ctx.lineWidth = isHighlighted ? 2 : 1;
        ctx.globalAlpha = isHighlighted ? 1 : 0.4;
        ctx.beginPath();
        ctx.moveTo(sPos.x, sPos.y);
        ctx.lineTo(tPos.x, tPos.y);
        ctx.stroke();
      }
      ctx.globalAlpha = 1;

      for (const node of filteredNodes) {
        const pos = positions.get(node.id);
        if (!pos) continue;

        const isHovered = hoveredNodeId === node.id;
        const isSelected = selectedNode === node.id;
        const size = node.size || 6;

        ctx.beginPath();
        ctx.arc(pos.x, pos.y, isHovered ? size * 1.3 : size, 0, Math.PI * 2);
        ctx.fillStyle = node.color;
        ctx.fill();

        if (isSelected || isHovered) {
          ctx.strokeStyle = '#22c55e';
          ctx.lineWidth = 2;
          ctx.stroke();
        }

        if (size > 8 || isHovered) {
          ctx.fillStyle = '#e2e8f0';
          ctx.font = `${isHovered ? 12 : 10}px sans-serif`;
          ctx.textAlign = 'center';
          ctx.fillText(node.label, pos.x, pos.y + size + 14);
        }
      }

      animFrameRef.current = requestAnimationFrame(render);
    };

    render();

    const handleMouseMove = (e: MouseEvent) => {
      const rect = canvas.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;

      if (dragNode) {
        const pos = positions.get(dragNode);
        if (pos) {
          pos.x = x - dragOffset.x;
          pos.y = y - dragOffset.y;
        }
        return;
      }

      let found: string | null = null;
      for (const node of filteredNodes) {
        const pos = positions.get(node.id);
        if (!pos) continue;
        const dist = Math.sqrt((x - pos.x) ** 2 + (y - pos.y) ** 2);
        if (dist < (node.size || 6) + 4) {
          found = node.id;
          break;
        }
      }
      setHoveredNode(found);
      canvas.style.cursor = found ? 'pointer' : 'default';
    };

    const handleMouseDown = (e: MouseEvent) => {
      const rect = canvas.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;

      for (const node of filteredNodes) {
        const pos = positions.get(node.id);
        if (!pos) continue;
        const dist = Math.sqrt((x - pos.x) ** 2 + (y - pos.y) ** 2);
        if (dist < (node.size || 6) + 4) {
          dragNode = node.id;
          dragOffset = { x: x - pos.x, y: y - pos.y };
          break;
        }
      }
    };

    const handleMouseUp = () => {
      dragNode = null;
    };

    const handleClick = (e: MouseEvent) => {
      const rect = canvas.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;

      for (const node of filteredNodes) {
        const pos = positions.get(node.id);
        if (!pos) continue;
        const dist = Math.sqrt((x - pos.x) ** 2 + (y - pos.y) ** 2);
        if (dist < (node.size || 6) + 4) {
          setSelectedNode(node.id);
          if (node.type === 'regulation' && node.regulationId) {
            const { openTab } = useUIStore.getState();
            const files = useRegulationStore.getState().regulationFiles;
            const file = files.find(f => f.id === node.regulationId);
            if (file) openTab(file.id, file.regulationName);
          }
          setGraphFocusNode(node.id);
          return;
        }
      }
      setSelectedNode(null);
      setGraphFocusNode(null);
    };

    canvas.addEventListener('mousemove', handleMouseMove);
    canvas.addEventListener('mousedown', handleMouseDown);
    canvas.addEventListener('mouseup', handleMouseUp);
    canvas.addEventListener('click', handleClick);

    return () => {
      cancelAnimationFrame(animFrameRef.current);
      canvas.removeEventListener('mousemove', handleMouseMove);
      canvas.removeEventListener('mousedown', handleMouseDown);
      canvas.removeEventListener('mouseup', handleMouseUp);
      canvas.removeEventListener('click', handleClick);
    };
  }, [nodes, edges, searchText, graphFilter, hoveredNodeId, selectedNode, setHoveredNode, setGraphFocusNode]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const resize = () => {
      const parent = canvas.parentElement;
      if (parent) {
        canvas.width = parent.clientWidth;
        canvas.height = parent.clientHeight;
      }
    };
    resize();
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, []);

  const regulationNodes = nodes.filter(n => n.type === 'regulation');
  const articleNodes = nodes.filter(n => n.type === 'article');
  const keywordNodes = nodes.filter(n => n.type === 'keyword');
  const edgeCount = edges.length;

  return (
    <div className="h-full bg-bg-medium flex flex-col">
      {/* 工具栏 */}
      <div className="p-3 border-b border-border">
        <div className="flex items-center justify-between mb-2">
          <h2 className="text-sm font-medium text-text-heading">关系图谱</h2>
          <button
            onClick={() => { setSelectedNode(null); setGraphFocusNode(null); }}
            className="px-2 py-0.5 text-xs text-text-secondary hover:text-text-primary border border-border rounded hover:bg-bg-hover transition-colors"
          >
            重置
          </button>
        </div>
        <input
          type="text"
          placeholder="搜索节点..."
          value={searchText}
          onChange={e => setSearchText(e.target.value)}
          className="w-full px-2 py-1 bg-bg-card border border-border rounded text-xs text-text-primary placeholder-text-muted focus:outline-none focus:ring-1 focus:ring-accent-primary"
        />

        {/* 类型过滤 */}
        <div className="flex flex-wrap gap-1 mt-2">
          {[
            { type: 'regulation' as const, label: '法规', color: '#8b5cf6' },
            { type: 'article' as const, label: '条款', color: '#3b82f6' },
            { type: 'keyword' as const, label: '关键词', color: '#f59e0b' },
          ].map(item => (
            <button
              key={item.type}
              onClick={() => {
                const current = graphFilter.nodeTypes;
                const next = current.includes(item.type)
                  ? current.filter(t => t !== item.type)
                  : [...current, item.type];
                setGraphFilter({ nodeTypes: next });
              }}
              className={`px-2 py-0.5 rounded text-xs transition-colors border ${
                graphFilter.nodeTypes.includes(item.type)
                  ? 'border-current opacity-100'
                  : 'border-border opacity-50'
              }`}
              style={{ color: item.color }}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>

      {/* 图谱画布 */}
      <div className="flex-1 overflow-hidden relative">
        {nodes.length === 0 ? (
          <div className="h-full flex items-center justify-center">
            <div className="text-center text-text-muted">
              <svg className="w-12 h-12 mx-auto mb-3 opacity-50" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
                <circle cx="12" cy="12" r="10"/><line x1="2" y1="12" x2="22" y2="12"/>
                <path d="M12 2a15.3 15.3 0 014 10 15.3 15.3 0 01-4 10 15.3 15.3 0 01-4-10 15.3 15.3 0 014-10z"/>
              </svg>
              <p className="text-sm">上传法规文件后自动生成关系图谱</p>
            </div>
          </div>
        ) : (
          <canvas ref={canvasRef} className="w-full h-full" />
        )}
      </div>

      {/* 图例 */}
      <div className="p-2 border-t border-border">
        <div className="flex flex-wrap gap-3 text-xs text-text-muted">
          <span className="flex items-center space-x-1">
            <div className="w-2.5 h-2.5 rounded-full" style={{ background: '#8b5cf6' }} />
            <span>法规</span>
          </span>
          <span className="flex items-center space-x-1">
            <div className="w-2.5 h-2.5 rounded-full" style={{ background: '#3b82f6' }} />
            <span>条款</span>
          </span>
          <span className="flex items-center space-x-1">
            <div className="w-2 h-2 rotate-45" style={{ background: '#f59e0b' }} />
            <span>关键词</span>
          </span>
          <span className="flex items-center space-x-1">
            <div className="w-2.5 h-2.5 rounded-full" style={{ background: '#22c55e' }} />
            <span>合规</span>
          </span>
          <span className="flex items-center space-x-1">
            <div className="w-2.5 h-2.5 rounded-full" style={{ background: '#ef4444' }} />
            <span>不合规</span>
          </span>
        </div>
      </div>

      {/* 状态栏 */}
      <div className="px-2 py-1 border-t border-border text-xs text-text-muted flex justify-between">
        <span>节点: {nodes.length} | 边: {edgeCount}</span>
        <span>视图: {selectedNode ? '局部' : '全局'}</span>
      </div>
    </div>
  );
};

export default RightPanel;
