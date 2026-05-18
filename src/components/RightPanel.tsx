import React, { useEffect, useRef, useState, useCallback } from 'react';
import { useGraphStore } from '../store/graphStore';
import { useRegulationStore } from '../store/regulationStore';
import { useUIStore } from '../store/uiStore';
import { GraphNode } from '../types';

interface Vec2 { x: number; y: number; vx: number; vy: number; }

const RightPanel: React.FC = () => {
  const { nodes, edges, buildGraphFromData, settings, updateGraphSettings, animationPlaying, setAnimationPlaying, keywords, addKeyword, removeKeyword, editKeyword, resetKeywords } = useGraphStore();
  const { regulationFiles, articlesMap } = useRegulationStore();
  const { graphFilter, setGraphFilter, setHoveredNode, setGraphFocusNode } = useUIStore();
  const [searchText, setSearchText] = useState('');
  const [showSettings, setShowSettings] = useState(false);
  const [settingsTab, setSettingsTab] = useState<'appearance' | 'forces' | 'keywords'>('appearance');
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const simRef = useRef<Map<string, Vec2>>(new Map());
  const frameRef = useRef<number>(0);
  const dragRef = useRef<{ id: string; ox: number; oy: number } | null>(null);
  const [selectedNode, setSelectedNode] = useState<string | null>(null);
  const [newKeyword, setNewKeyword] = useState('');
  const [editingKeyword, setEditingKeyword] = useState<string | null>(null);
  const [editText, setEditText] = useState('');
  const mouseRef = useRef<{ x: number; y: number }>({ x: -999, y: -999 });
  const hoverRef = useRef<string | null>(null);

  // Growth animation state
  const visibleNodesRef = useRef<Set<string>>(new Set());
  const animTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const [animProgress, setAnimProgress] = useState({ current: 0, total: 0 });

  useEffect(() => {
    if (regulationFiles.length > 0) buildGraphFromData(regulationFiles, articlesMap);
  }, [regulationFiles, articlesMap, buildGraphFromData]);

  const filteredNodes = nodes.filter(n => {
    if (searchText && !n.label.includes(searchText)) return false;
    if (!graphFilter.nodeTypes.includes(n.type)) return false;
    if (n.status && !graphFilter.statusFilter.includes(n.status)) return false;
    return true;
  });
  const nodeIds = new Set(filteredNodes.map(n => n.id));
  const filteredEdges = edges.filter(e => nodeIds.has(e.source) && nodeIds.has(e.target));

  // Growth animation: when animationPlaying changes to true, replay
  useEffect(() => {
    if (!animationPlaying || filteredNodes.length === 0) return;

    // Sort nodes by createdAt
    const sorted = [...filteredNodes].sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
    visibleNodesRef.current = new Set();
    setAnimProgress({ current: 0, total: sorted.length });

    let idx = 0;
    const BATCH = Math.max(2, Math.floor(sorted.length / 60)); // ~60 batches total

    if (animTimerRef.current) clearInterval(animTimerRef.current);

    animTimerRef.current = setInterval(() => {
      const end = Math.min(idx + BATCH, sorted.length);
      for (let i = idx; i < end; i++) {
        visibleNodesRef.current.add(sorted[i].id);
      }
      idx = end;
      setAnimProgress({ current: idx, total: sorted.length });

      // Reheat alpha so new nodes spread out
      const sim = simRef.current;
      // alpha is managed in the tick loop, we just signal it

      if (idx >= sorted.length) {
        if (animTimerRef.current) clearInterval(animTimerRef.current);
        animTimerRef.current = null;
        setAnimationPlaying(false);
      }
    }, 60);

    return () => {
      if (animTimerRef.current) clearInterval(animTimerRef.current);
    };
  }, [animationPlaying, filteredNodes.length]);

  // When not playing animation, show all nodes
  const isAnimating = animationPlaying && animProgress.current < animProgress.total;
  const visibleNodeIds = isAnimating ? visibleNodesRef.current : null; // null = show all
  const displayNodes = visibleNodeIds ? filteredNodes.filter(n => visibleNodeIds.has(n.id)) : filteredNodes;
  const displayEdges = visibleNodeIds
    ? filteredEdges.filter(e => visibleNodeIds.has(e.source) && visibleNodeIds.has(e.target))
    : filteredEdges;

  const replayAnimation = useCallback(() => {
    visibleNodesRef.current = new Set();
    setAnimationPlaying(true);
  }, [setAnimationPlaying]);

  // Canvas rendering
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || displayNodes.length === 0) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const s = settings;
    let isActive = true;

    const resize = () => {
      if (!isActive) return;
      const p = canvas.parentElement;
      if (!p) return;
      const dpr = window.devicePixelRatio || 1;
      canvas.width = p.clientWidth * dpr;
      canvas.height = p.clientHeight * dpr;
      canvas.style.width = p.clientWidth + 'px';
      canvas.style.height = p.clientHeight + 'px';
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();

    const cw = canvas.clientWidth;
    const ch = canvas.clientHeight;
    const cx = cw / 2;
    const cy = ch / 2;

    // Initialize positions
    const sim = simRef.current;
    displayNodes.forEach((node, i) => {
      if (!sim.has(node.id)) {
        const angle = (2 * Math.PI * i) / displayNodes.length;
        const r = node.type === 'regulation' ? 80 + Math.random() * 40
          : node.type === 'keyword' ? 160 + Math.random() * 40
          : 120 + Math.random() * 40;
        sim.set(node.id, {
          x: cx + Math.cos(angle) * r,
          y: cy + Math.sin(angle) * r,
          vx: 0, vy: 0,
        });
      }
    });

    let alpha = 1;
    const ALPHA_DECAY = 0.04;
    const ALPHA_MIN = 0;
    const DAMPING = 0.65;
    const DT = 0.12;

    // Track which nodes are "new" for pulse effect
    const nodeBirthTime = new Map<string, number>();
    const now = Date.now();
    displayNodes.forEach(n => {
      if (!nodeBirthTime.has(n.id)) nodeBirthTime.set(n.id, now);
    });

    const tick = () => {
      if (!isActive) return;
      const p = canvas.parentElement;
      if (!p) return;
      const w = p.clientWidth;
      const h = p.clientHeight;

      ctx.setTransform(window.devicePixelRatio || 1, 0, 0, window.devicePixelRatio || 1, 0, 0);
      ctx.clearRect(0, 0, w, h);
      ctx.fillStyle = '#1e1e1e';
      ctx.fillRect(0, 0, w, h);

      // === Force simulation ===
      if (alpha > ALPHA_MIN) {
        const CULL_DIST = displayNodes.length > 50 ? 250 : 500;

        for (const node of displayNodes) {
          const pos = sim.get(node.id);
          if (!pos || dragRef.current?.id === node.id) continue;

          // Center gravity
          pos.vx += (cx - pos.x) * s.centerGravity * alpha;
          pos.vy += (cy - pos.y) * s.centerGravity * alpha;

          // Repulsion (spatial culling)
          for (const other of displayNodes) {
            if (other.id === node.id) continue;
            const op = sim.get(other.id);
            if (!op) continue;
            const dx = pos.x - op.x;
            const dy = pos.y - op.y;
            const distSq = dx * dx + dy * dy;
            if (distSq > CULL_DIST * CULL_DIST) continue;
            const dist = Math.sqrt(distSq) || 1;
            const force = -s.repulsion * alpha / (dist * dist);
            pos.vx += (dx / dist) * force;
            pos.vy += (dy / dist) * force;
          }
        }

        // Attraction (links)
        for (const edge of displayEdges) {
          const sp = sim.get(edge.source);
          const tp = sim.get(edge.target);
          if (!sp || !tp) continue;
          let dx = tp.x - sp.x;
          let dy = tp.y - sp.y;
          let dist = Math.sqrt(dx * dx + dy * dy) || 1;
          const force = (dist - s.linkLength) * s.attraction * alpha;
          const fx = (dx / dist) * force;
          const fy = (dy / dist) * force;
          sp.vx += fx; sp.vy += fy;
          tp.vx -= fx; tp.vy -= fy;
        }

        // Update positions
        for (const node of displayNodes) {
          const pos = sim.get(node.id);
          if (!pos || dragRef.current?.id === node.id) continue;
          pos.vx *= DAMPING;
          pos.vy *= DAMPING;
          pos.x += pos.vx * DT;
          pos.y += pos.vy * DT;
          pos.x = Math.max(20, Math.min(w - 20, pos.x));
          pos.y = Math.max(20, Math.min(h - 20, pos.y));
        }

        alpha = Math.max(ALPHA_MIN, alpha - ALPHA_DECAY);
      }

      // If animating, reheat alpha periodically
      if (isAnimating) {
        alpha = Math.max(alpha, 0.15);
      }

      // === Draw edges ===
      const hov = hoverRef.current;
      const baseLineWidth = s.lineWidthMultiplier;

      for (const edge of displayEdges) {
        const sp = sim.get(edge.source);
        const tp = sim.get(edge.target);
        if (!sp || !tp) continue;
        const isHigh = hov && (edge.source === hov || edge.target === hov);

        ctx.beginPath();
        ctx.moveTo(sp.x, sp.y);
        ctx.lineTo(tp.x, tp.y);
        ctx.strokeStyle = isHigh ? 'rgba(217,119,6,0.5)' : 'rgba(64,64,64,0.3)';
        ctx.lineWidth = (isHigh ? 1.8 : 0.8) * baseLineWidth;
        ctx.stroke();

        // Draw arrow if enabled
        if (s.showArrows && edge.type === 'hierarchy') {
          const angle = Math.atan2(tp.y - sp.y, tp.x - sp.x);
          const arrowLen = 6 * baseLineWidth;
          const midX = sp.x + (tp.x - sp.x) * 0.7;
          const midY = sp.y + (tp.y - sp.y) * 0.7;
          ctx.beginPath();
          ctx.moveTo(midX, midY);
          ctx.lineTo(midX - arrowLen * Math.cos(angle - Math.PI / 6), midY - arrowLen * Math.sin(angle - Math.PI / 6));
          ctx.moveTo(midX, midY);
          ctx.lineTo(midX - arrowLen * Math.cos(angle + Math.PI / 6), midY - arrowLen * Math.sin(angle + Math.PI / 6));
          ctx.strokeStyle = isHigh ? 'rgba(217,119,6,0.5)' : 'rgba(64,64,64,0.4)';
          ctx.lineWidth = (isHigh ? 1.5 : 0.7) * baseLineWidth;
          ctx.stroke();
        }
      }

      // === Draw nodes ===
      const mx = mouseRef.current.x;
      const my = mouseRef.current.y;
      let newHover: string | null = null;
      const currentTime = Date.now();

      for (const node of displayNodes) {
        const pos = sim.get(node.id);
        if (!pos) continue;

        const baseSize = (node.size || 6) * s.nodeSizeMultiplier;
        const birth = nodeBirthTime.get(node.id) || 0;
        const age = currentTime - birth;
        // Pulse effect for new nodes (fade in over 400ms, scale up)
        const birthAlpha = Math.min(1, age / 400);
        const birthScale = 0.3 + 0.7 * Math.min(1, age / 300);

        const dx = mx - pos.x;
        const dy = my - pos.y;
        const isHover = Math.sqrt(dx * dx + dy * dy) < baseSize + 6;
        if (isHover) newHover = node.id;

        const isSel = selectedNode === node.id;
        const isRel = hov && edges.some(e =>
          (e.source === hov && e.target === node.id) ||
          (e.target === hov && e.source === node.id));
        const dim = hov && !isHover && !isRel && hov !== node.id;

        const size = baseSize * (isHover ? 1.2 : birthScale);

        ctx.globalAlpha = (dim ? 0.15 : 1) * birthAlpha;

        // Glow for hover/select
        if ((isHover || isSel) && birthAlpha > 0.5) {
          ctx.beginPath();
          ctx.arc(pos.x, pos.y, size + 5, 0, Math.PI * 2);
          ctx.fillStyle = node.color + '22';
          ctx.fill();
        }

        // Node circle
        ctx.beginPath();
        ctx.arc(pos.x, pos.y, size, 0, Math.PI * 2);
        ctx.fillStyle = node.color;
        ctx.fill();

        if (isSel) {
          ctx.strokeStyle = '#d97706';
          ctx.lineWidth = 2;
          ctx.stroke();
        }

        // Label
        const textAlpha = (s.textOpacity / 100) * (dim ? 0.2 : 1) * birthAlpha;
        if ((baseSize > 7 || isHover || isSel) && birthAlpha > 0.3) {
          ctx.globalAlpha = textAlpha;
          ctx.fillStyle = '#ececec';
          ctx.font = `${isHover ? 'bold 11px' : '10px'} Inter, system-ui, sans-serif`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'top';
          ctx.fillText(node.label, pos.x, pos.y + size + 4);
        }
      }
      ctx.globalAlpha = 1;

      // Update hover
      if (newHover !== hov) {
        hoverRef.current = newHover;
        setHoveredNode(newHover);
      }
      canvas.style.cursor = newHover ? 'pointer' : 'default';

      frameRef.current = requestAnimationFrame(tick);
    };

    frameRef.current = requestAnimationFrame(tick);

    // === Events ===
    const hitTest = (x: number, y: number) => {
      for (let i = displayNodes.length - 1; i >= 0; i--) {
        const pos = sim.get(displayNodes[i].id);
        if (!pos) continue;
        const size = (displayNodes[i].size || 6) * s.nodeSizeMultiplier;
        if (Math.sqrt((x - pos.x) ** 2 + (y - pos.y) ** 2) < size + 6)
          return displayNodes[i].id;
      }
      return null;
    };

    const onMouseMove = (e: MouseEvent) => {
      if (!isActive) return;
      const r = canvas.getBoundingClientRect();
      mouseRef.current = { x: e.clientX - r.left, y: e.clientY - r.top };
      if (dragRef.current) {
        const pos = sim.get(dragRef.current.id);
        if (pos) {
          const targetX = mouseRef.current.x - dragRef.current.ox;
          const targetY = mouseRef.current.y - dragRef.current.oy;
          pos.x += (targetX - pos.x) * 0.35;
          pos.y += (targetY - pos.y) * 0.35;
          pos.vx = 0; pos.vy = 0;
          alpha = Math.max(alpha, 0.05);
        }
      }
    };

    const onMouseDown = (e: MouseEvent) => {
      if (!isActive) return;
      const r = canvas.getBoundingClientRect();
      const x = e.clientX - r.left;
      const y = e.clientY - r.top;
      const hitId = hitTest(x, y);
      if (hitId) {
        const pos = sim.get(hitId);
        if (pos) dragRef.current = { id: hitId, ox: x - pos.x, oy: y - pos.y };
      }
    };

    const onMouseUp = () => { dragRef.current = null; };

    const onClick = (e: MouseEvent) => {
      if (!isActive) return;
      const r = canvas.getBoundingClientRect();
      const hitId = hitTest(e.clientX - r.left, e.clientY - r.top);
      if (hitId) {
        setSelectedNode(hitId);
        const node = displayNodes.find(n => n.id === hitId);
        if (node?.type === 'regulation' && node.regulationId) {
          const files = useRegulationStore.getState().regulationFiles;
          const file = files.find(f => f.id === node.regulationId);
          if (file) useUIStore.getState().openTab(file.id, file.regulationName);
        }
        setGraphFocusNode(hitId);
      } else {
        setSelectedNode(null);
        setGraphFocusNode(null);
      }
    };

    const onDblClick = (e: MouseEvent) => {
      if (!isActive) return;
      const r = canvas.getBoundingClientRect();
      if (!hitTest(e.clientX - r.left, e.clientY - r.top)) {
        sim.clear();
        alpha = 1;
      }
    };

    const onLeave = () => {
      mouseRef.current = { x: -999, y: -999 };
      hoverRef.current = null;
      setHoveredNode(null);
    };

    const onResize = () => {
      if (isActive) resize();
    };

    canvas.addEventListener('mousemove', onMouseMove);
    canvas.addEventListener('mousedown', onMouseDown);
    canvas.addEventListener('mouseup', onMouseUp);
    canvas.addEventListener('click', onClick);
    canvas.addEventListener('dblclick', onDblClick);
    canvas.addEventListener('mouseleave', onLeave);
    window.addEventListener('resize', onResize);

    return () => {
      isActive = false;
      cancelAnimationFrame(frameRef.current);
      canvas.removeEventListener('mousemove', onMouseMove);
      canvas.removeEventListener('mousedown', onMouseDown);
      canvas.removeEventListener('mouseup', onMouseUp);
      canvas.removeEventListener('click', onClick);
      canvas.removeEventListener('dblclick', onDblClick);
      canvas.removeEventListener('mouseleave', onLeave);
      window.removeEventListener('resize', onResize);
      // Clear simulation data to free memory
      nodeBirthTime.clear();
      dragRef.current = null;
      hoverRef.current = null;
      mouseRef.current = { x: -999, y: -999 };
    };
  }, [displayNodes, displayEdges, selectedNode, settings, isAnimating, setHoveredNode, setGraphFocusNode]);

  // Slider component
  const Slider: React.FC<{
    label: string;
    value: number;
    min: number;
    max: number;
    step: number;
    onChange: (v: number) => void;
    suffix?: string;
  }> = ({ label, value, min, max, step, onChange, suffix = '' }) => (
    <div className="mb-3">
      <div className="flex justify-between mb-1">
        <span className="text-[11px] text-text-secondary">{label}</span>
        <span className="text-[11px] text-text-muted">{typeof value === 'number' ? (Number.isInteger(step) ? value : value.toFixed(step < 0.1 ? 3 : 2)) : value}{suffix}</span>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={e => onChange(parseFloat(e.target.value))}
        className="w-full h-1 bg-bg-hover rounded-full appearance-none cursor-pointer accent-accent-primary"
      />
    </div>
  );

  return (
    <div className="h-full bg-bg-medium flex flex-col relative">
      {/* Header */}
      <div className="p-4 border-b border-border flex-shrink-0">
        <div className="flex items-center justify-between mb-3">
          <h2 className="text-sm font-semibold text-text-heading">关系图谱</h2>
          <div className="flex gap-1.5">
            <button onClick={replayAnimation}
              className="px-2.5 py-1 text-xs text-text-muted hover:text-text-primary border border-border rounded-lg hover:bg-bg-hover transition-colors"
              title="播放生长动画">
              ▶ 播放动画
            </button>
            <button onClick={() => { setSelectedNode(null); setGraphFocusNode(null); simRef.current.clear(); }}
              className="px-2.5 py-1 text-xs text-text-muted hover:text-text-primary border border-border rounded-lg hover:bg-bg-hover transition-colors">
              重置布局
            </button>
            <button onClick={() => setShowSettings(!showSettings)}
              className={`px-2 py-1 text-xs border rounded-lg transition-colors ${showSettings ? 'bg-bg-active border-accent-primary text-accent-primary' : 'text-text-muted hover:text-text-primary border-border hover:bg-bg-hover'}`}>
              ⚙
            </button>
          </div>
        </div>
        <div className="relative">
          <svg className="absolute left-3 top-1/2 -translate-y-1/2 text-text-muted" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/>
          </svg>
          <input type="text" placeholder="搜索节点..." value={searchText}
            onChange={e => setSearchText(e.target.value)}
            className="w-full pl-9 pr-3 py-2 bg-bg-card border border-border rounded-xl text-xs text-text-primary placeholder-text-muted focus:outline-none focus:border-accent-primary/50 transition-colors" />
        </div>
        <div className="flex flex-wrap gap-1.5 mt-3">
          {([
            { type: 'regulation' as const, label: '法规', color: '#a78bfa' },
            { type: 'article' as const, label: '条款', color: '#60a5fa' },
            { type: 'keyword' as const, label: '关键词', color: '#fbbf24' },
          ]).map(item => (
            <button key={item.type}
              onClick={() => {
                const c = graphFilter.nodeTypes;
                setGraphFilter({ nodeTypes: c.includes(item.type) ? c.filter(t => t !== item.type) : [...c, item.type] });
              }}
              className={`px-2.5 py-1 rounded-lg text-xs font-medium transition-all border ${
                graphFilter.nodeTypes.includes(item.type)
                  ? 'border-current opacity-100 bg-bg-card'
                  : 'border-border opacity-40'
              }`}
              style={{ color: item.color }}>{item.label}</button>
          ))}
        </div>
      </div>

      {/* Settings panel (collapsible) */}
      {showSettings && (
        <div className="border-b border-border bg-bg-darkest p-3 flex-shrink-0 animate-in">
          <div className="flex gap-1 mb-3">
            <button onClick={() => setSettingsTab('appearance')}
              className={`px-2.5 py-1 rounded-lg text-[11px] font-medium transition-all ${
                settingsTab === 'appearance' ? 'bg-bg-card text-text-heading' : 'text-text-muted hover:text-text-secondary'
              }`}>外观</button>
            <button onClick={() => setSettingsTab('forces')}
              className={`px-2.5 py-1 rounded-lg text-[11px] font-medium transition-all ${
                settingsTab === 'forces' ? 'bg-bg-card text-text-heading' : 'text-text-muted hover:text-text-secondary'
              }`}>力度</button>
            <button onClick={() => setSettingsTab('keywords')}
              className={`px-2.5 py-1 rounded-lg text-[11px] font-medium transition-all ${
                settingsTab === 'keywords' ? 'bg-bg-card text-text-heading' : 'text-text-muted hover:text-text-secondary'
              }`}>关键词</button>
          </div>

          {settingsTab === 'appearance' && (
            <div>
              {/* Arrow toggle */}
              <div className="flex items-center justify-between mb-3 cursor-pointer" onClick={() => updateGraphSettings({ showArrows: !settings.showArrows })}>
                <span className="text-[11px] text-text-secondary">箭头</span>
                <div
                  style={{
                    width: 32, height: 18, borderRadius: 9,
                    backgroundColor: settings.showArrows ? 'var(--accent-primary)' : 'var(--bg-hover)',
                    transition: 'background-color 0.2s',
                    position: 'relative',
                  }}
                >
                  <div style={{
                    position: 'absolute', left: settings.showArrows ? 16 : 2, top: 2,
                    width: 14, height: 14, borderRadius: '50%', backgroundColor: '#fff',
                    transition: 'left 0.2s', boxShadow: '0 1px 2px rgba(0,0,0,0.2)',
                  }} />
                </div>
              </div>
              <Slider label="文本透明度" value={settings.textOpacity} min={0} max={100} step={1}
                onChange={v => updateGraphSettings({ textOpacity: v })} suffix="%" />
              <Slider label="节点大小" value={settings.nodeSizeMultiplier} min={0.5} max={2.0} step={0.1}
                onChange={v => updateGraphSettings({ nodeSizeMultiplier: v })} suffix="x" />
              <Slider label="连线粗细" value={settings.lineWidthMultiplier} min={0.5} max={3.0} step={0.1}
                onChange={v => updateGraphSettings({ lineWidthMultiplier: v })} suffix="x" />
            </div>
          )}

          {settingsTab === 'forces' && (
            <div>
              <Slider label="图谱向心力" value={settings.centerGravity} min={0.002} max={0.05} step={0.002}
                onChange={v => updateGraphSettings({ centerGravity: v })} />
              <Slider label="节点间排斥力" value={settings.repulsion} min={20} max={300} step={5}
                onChange={v => updateGraphSettings({ repulsion: v })} />
              <Slider label="相连节点吸引力" value={settings.attraction} min={0.005} max={0.06} step={0.002}
                onChange={v => updateGraphSettings({ attraction: v })} />
              <Slider label="连线长度" value={settings.linkLength} min={40} max={250} step={5}
                onChange={v => updateGraphSettings({ linkLength: v })} />
            </div>
          )}

          {settingsTab === 'keywords' && (
            <div>
              <div className="flex items-center justify-between mb-2">
                <p className="text-[11px] text-text-muted">共 {keywords.length} 个关键词，修改后实时生效</p>
                <button
                  onClick={resetKeywords}
                  className="text-[10px] text-text-muted hover:text-accent-primary transition-colors"
                >恢复默认</button>
              </div>
              <div className="space-y-0.5 max-h-[240px] overflow-y-auto mb-3">
                {keywords.map((kw, idx) => (
                  <div key={kw + idx} className="flex items-center gap-1.5 px-2 py-1.5 rounded-lg hover:bg-bg-hover/50 transition-colors group">
                    {editingKeyword === kw ? (
                      <>
                        <input
                          type="text"
                          value={editText}
                          onChange={e => setEditText(e.target.value)}
                          onKeyDown={e => {
                            if (e.key === 'Enter' && editText.trim()) {
                              editKeyword(kw, editText);
                              setEditingKeyword(null);
                            }
                            if (e.key === 'Escape') setEditingKeyword(null);
                          }}
                          autoFocus
                          className="flex-1 px-2 py-0.5 bg-bg-dark border border-accent-primary/50 rounded text-[11px] text-text-primary focus:outline-none"
                        />
                        <button
                          onClick={() => {
                            if (editText.trim()) {
                              editKeyword(kw, editText);
                              setEditingKeyword(null);
                            }
                          }}
                          className="text-[10px] text-accent-primary hover:underline"
                        >确认</button>
                        <button
                          onClick={() => setEditingKeyword(null)}
                          className="text-[10px] text-text-muted hover:text-text-primary"
                        >取消</button>
                      </>
                    ) : (
                      <>
                        <span className="text-[11px] flex-1 text-text-primary">{kw}</span>
                        <button
                          onClick={() => { setEditingKeyword(kw); setEditText(kw); }}
                          className="opacity-0 group-hover:opacity-100 text-text-muted hover:text-accent-primary text-[10px] transition-opacity"
                          title="编辑关键词"
                        >✎</button>
                        <button
                          onClick={() => removeKeyword(kw)}
                          className="opacity-0 group-hover:opacity-100 text-danger text-[10px] transition-opacity"
                          title="删除关键词"
                        >✕</button>
                      </>
                    )}
                  </div>
                ))}
                {keywords.length === 0 && (
                  <p className="text-[11px] text-text-muted text-center py-2">暂无关键词，请添加</p>
                )}
              </div>
              <div className="flex gap-1.5">
                <input
                  type="text"
                  value={newKeyword}
                  onChange={e => setNewKeyword(e.target.value)}
                  onKeyDown={e => {
                    if (e.key === 'Enter' && newKeyword.trim()) {
                      addKeyword(newKeyword);
                      setNewKeyword('');
                    }
                  }}
                  placeholder="输入新关键词..."
                  className="flex-1 px-3 py-1.5 bg-bg-dark border border-border rounded-lg text-[11px] text-text-primary placeholder-text-muted focus:outline-none focus:border-accent-primary/50"
                />
                <button
                  onClick={() => {
                    if (newKeyword.trim()) {
                      addKeyword(newKeyword);
                      setNewKeyword('');
                    }
                  }}
                  className="px-3 py-1.5 bg-bg-card border border-border text-text-secondary rounded-lg text-[11px] hover:bg-bg-hover hover:text-text-primary transition-colors"
                >添加</button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Growth animation progress bar */}
      {isAnimating && (
        <div className="px-4 py-1.5 bg-bg-darkest border-b border-border flex-shrink-0">
          <div className="flex items-center gap-2">
            <span className="text-[10px] text-text-muted">生长动画</span>
            <div className="flex-1 h-1 bg-bg-hover rounded-full overflow-hidden">
              <div className="h-full rounded-full transition-all duration-100" style={{
                width: `${(animProgress.current / animProgress.total) * 100}%`,
                background: 'var(--brand-gradient)',
              }} />
            </div>
            <span className="text-[10px] text-text-muted">{animProgress.current}/{animProgress.total}</span>
          </div>
        </div>
      )}

      {/* Canvas */}
      <div className="flex-1 overflow-hidden relative">
        {nodes.length === 0 ? (
          <div className="h-full flex items-center justify-center">
            <div className="text-center text-text-muted">
              <svg className="w-14 h-14 mx-auto mb-3 opacity-30" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.2">
                <circle cx="12" cy="12" r="10"/><line x1="2" y1="12" x2="22" y2="12"/>
                <path d="M12 2a15.3 15.3 0 014 10 15.3 15.3 0 01-4 10 15.3 15.3 0 01-4-10 15.3 15.3 0 014-10z"/>
              </svg>
              <p className="text-sm">上传法规文件后自动生成关系图谱</p>
            </div>
          </div>
        ) : <canvas ref={canvasRef} className="w-full h-full" />}
      </div>

      {/* Legend */}
      <div className="px-4 py-2.5 border-t border-border flex-shrink-0">
        <div className="flex flex-wrap gap-4 text-xs text-text-muted">
          {[{ c: '#a78bfa', l: '法规', r: true }, { c: '#60a5fa', l: '条款', r: true }, { c: '#fbbf24', l: '关键词', r: false },
            { c: '#34d399', l: '合规', r: true }, { c: '#f87171', l: '不合规', r: true }].map(i => (
            <span key={i.l} className="flex items-center gap-1.5">
              {i.r ? <div className="w-2 h-2 rounded-full" style={{ background: i.c }} />
                    : <div className="w-1.5 h-1.5 rotate-45" style={{ background: i.c }} />}
              <span>{i.l}</span>
            </span>
          ))}
        </div>
      </div>

      {/* Status bar */}
      <div className="px-4 py-1.5 border-t border-border text-[11px] text-text-muted flex justify-between flex-shrink-0">
        <span>节点: {displayNodes.length} · 边: {displayEdges.length}</span>
        <span>{selectedNode ? '局部视图' : '全局视图'}</span>
      </div>
    </div>
  );
};

export default RightPanel;
