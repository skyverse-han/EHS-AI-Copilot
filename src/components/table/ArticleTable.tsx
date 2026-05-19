import React, { useState, useCallback, useRef, useEffect } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { RegulationArticle } from '../../types';
import ReasoningPanel from '../ReasoningPanel';

interface ArticleTableProps {
  articles: RegulationArticle[];
  onUpdateStatus: (articleId: string, isCompliant: boolean | null | 'not_applicable') => void;
  onUpdateNote: (articleId: string, notes: string) => void;
  onUpdateContent?: (articleId: string, content: string) => void;
  onDeleteArticle?: (articleId: string) => void;
  onAddArticle?: (articleNumber: string, content: string) => void;
  onBatchUpdateStatus?: (articleIds: string[], status: boolean | null | 'not_applicable') => void;
  onExportExcel?: () => void;
  onArticleExpand?: (articleId: string | null) => void;
}

const ArticleTable: React.FC<ArticleTableProps> = ({
  articles, onUpdateStatus, onUpdateNote, onUpdateContent, onDeleteArticle, onAddArticle, onBatchUpdateStatus, onExportExcel, onArticleExpand
}) => {
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);
  const [noteValue, setNoteValue] = useState('');
  const [editingContentId, setEditingContentId] = useState<string | null>(null);
  const [contentValue, setContentValue] = useState('');
  const [filter, setFilter] = useState<'all' | 'compliant' | 'non-compliant' | 'not-applicable' | 'pending'>('all');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [showAddForm, setShowAddForm] = useState(false);
  const [newArticleNumber, setNewArticleNumber] = useState('');
  const [newArticleContent, setNewArticleContent] = useState('');
  const parentRef = useRef<HTMLDivElement>(null);

  const filteredArticles = articles.filter(a => {
    switch (filter) {
      case 'compliant': return a.isCompliant === true;
      case 'non-compliant': return a.isCompliant === false;
      case 'not-applicable': return a.isCompliant === 'not_applicable';
      case 'pending': return a.isCompliant === null;
      default: return true;
    }
  });

  const allSelected = filteredArticles.length > 0 && filteredArticles.every(a => selectedIds.has(a.id));
  const someSelected = filteredArticles.some(a => selectedIds.has(a.id));

  const toggleSelectAll = () => {
    setSelectedIds(prev => {
      const next = new Set(prev);
      if (allSelected) filteredArticles.forEach(a => next.delete(a.id));
      else filteredArticles.forEach(a => next.add(a.id));
      return next;
    });
  };
  const toggleSelect = (id: string) => {
    setSelectedIds(prev => { const n = new Set(prev); n.has(id) ? n.delete(id) : n.add(id); return n; });
  };
  const selectedArray = Array.from(selectedIds);
  const hasSelection = selectedArray.length > 0;

  const handleNoteSave = useCallback((articleId: string) => { onUpdateNote(articleId, noteValue); setEditingNoteId(null); }, [noteValue, onUpdateNote]);
  const handleContentSave = useCallback((articleId: string) => { onUpdateContent?.(articleId, contentValue); setEditingContentId(null); }, [contentValue, onUpdateContent]);
  const handleToggleExpand = useCallback((articleId: string) => {
    setExpandedId(prev => {
      const next = prev === articleId ? null : articleId;
      onArticleExpand?.(next);
      return next;
    });
  }, [onArticleExpand]);

  const virtualizer = useVirtualizer({
    count: filteredArticles.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => 72, // simple base estimate; real height from measureElement
    overscan: 10,
  });

  // Re-measure after DOM updates when expand/collapse changes
  useEffect(() => {
    requestAnimationFrame(() => virtualizer.measure());
  }, [expandedId]);

  return (
    <div className="h-full flex flex-col">
      {/* Filter tabs + Add button */}
      <div className="flex items-center gap-2 px-5 py-2.5 border-b border-border bg-bg-card/30 flex-shrink-0">
        {([
          { key: 'all', label: '全部', count: articles.length, color: '' },
          { key: 'compliant', label: '合规', count: articles.filter(a => a.isCompliant === true).length, color: 'text-success' },
          { key: 'non-compliant', label: '不合规', count: articles.filter(a => a.isCompliant === false).length, color: 'text-danger' },
          { key: 'not-applicable', label: '不涉及', count: articles.filter(a => a.isCompliant === 'not_applicable').length, color: 'text-info' },
          { key: 'pending', label: '待确认', count: articles.filter(a => a.isCompliant === null).length, color: 'text-warning' },
        ] as { key: string; label: string; count: number; color?: string }[]).map(item => (
          <button key={item.key} onClick={() => setFilter(item.key as any)}
            className={`px-3 py-1 rounded-lg text-xs font-medium transition-all ${
              filter === item.key
                ? 'text-white shadow-sm'
                : `border border-border text-text-secondary hover:bg-bg-hover ${item.color || ''}`
            }`}
            style={filter === item.key ? { background: 'var(--brand-gradient)' } : undefined}>
            {item.count} {item.label}
          </button>
        ))}
        <div className="ml-auto flex items-center gap-2">
          <button onClick={onExportExcel}
            className="px-3 py-1.5 rounded-lg text-xs font-medium border border-border text-text-secondary hover:bg-bg-hover transition-colors flex items-center gap-1">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4"/><polyline points="7,10 12,15 17,10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
            导出Excel
          </button>
          <button onClick={() => setShowAddForm(!showAddForm)}
            className="px-3 py-1.5 rounded-lg text-xs font-medium text-white transition-all hover:opacity-90"
            style={{ background: 'var(--brand-gradient)' }}>
            + 新增条款
          </button>
        </div>
      </div>

      {/* Batch operations bar */}
      {hasSelection && (
        <div className="flex items-center gap-2 px-5 py-2 border-b border-border flex-shrink-0 animate-in" style={{ background: 'rgba(217,119,6,0.05)' }}>
          <span className="text-xs font-medium" style={{ color: 'var(--accent-primary)' }}>已选 {selectedArray.length} 项</span>
          <div className="h-4 w-px bg-border" />
          <button onClick={() => { onBatchUpdateStatus?.(selectedArray, true); setSelectedIds(new Set()); }}
            className="px-2.5 py-1 bg-success/10 text-success rounded-lg text-xs font-medium hover:bg-success/20 transition-colors">批量合规</button>
          <button onClick={() => { onBatchUpdateStatus?.(selectedArray, false); setSelectedIds(new Set()); }}
            className="px-2.5 py-1 bg-danger/10 text-danger rounded-lg text-xs font-medium hover:bg-danger/20 transition-colors">批量不合规</button>
          <button onClick={() => { onBatchUpdateStatus?.(selectedArray, 'not_applicable'); setSelectedIds(new Set()); }}
            className="px-2.5 py-1 bg-info/10 text-info rounded-lg text-xs font-medium hover:bg-info/20 transition-colors">批量不涉及</button>
          <button onClick={() => { onBatchUpdateStatus?.(selectedArray, null); setSelectedIds(new Set()); }}
            className="px-2.5 py-1 bg-warning/10 text-warning rounded-lg text-xs font-medium hover:bg-warning/20 transition-colors">批量待确认</button>
          <div className="h-4 w-px bg-border" />
          <button onClick={() => {
            if (confirm(`确定删除选中的 ${selectedArray.length} 个条款？`)) { selectedArray.forEach(id => onDeleteArticle?.(id)); setSelectedIds(new Set()); }
          }} className="px-2.5 py-1 bg-danger/10 text-danger rounded-lg text-xs font-medium hover:bg-danger/20 transition-colors">批量删除</button>
          <button onClick={() => setSelectedIds(new Set())}
            className="ml-auto px-2 py-1 text-xs text-text-muted hover:text-text-primary transition-colors">取消选择</button>
        </div>
      )}

      {/* Add article form */}
      {showAddForm && (
        <div className="px-5 py-4 bg-bg-card/30 border-b border-border flex-shrink-0 animate-in">
          <div className="flex items-center gap-2 mb-2">
            <input type="text" placeholder="条款编号（如：第一百条）" value={newArticleNumber}
              onChange={e => setNewArticleNumber(e.target.value)}
              className="w-52 px-3 py-2 bg-bg-dark border border-border rounded-xl text-sm text-text-primary focus:outline-none focus:border-accent-primary/50 transition-colors" />
          </div>
          <textarea placeholder="条款内容..." value={newArticleContent} onChange={e => setNewArticleContent(e.target.value)}
            className="w-full px-3 py-2 bg-bg-dark border border-border rounded-xl text-sm text-text-primary focus:outline-none focus:border-accent-primary/50 transition-colors resize-none mb-3" rows={3} />
          <div className="flex gap-2">
            <button onClick={() => {
              if (newArticleNumber.trim() && newArticleContent.trim()) { onAddArticle?.(newArticleNumber.trim(), newArticleContent.trim()); setNewArticleNumber(''); setNewArticleContent(''); setShowAddForm(false); }
            }} className="px-4 py-1.5 rounded-lg text-xs font-medium text-white transition-all hover:opacity-90" style={{ background: 'var(--brand-gradient)' }}>确认添加</button>
            <button onClick={() => { setShowAddForm(false); setNewArticleNumber(''); setNewArticleContent(''); }}
              className="px-4 py-1.5 bg-bg-card border border-border text-text-secondary rounded-lg text-xs hover:bg-bg-hover transition-colors">取消</button>
          </div>
        </div>
      )}

      {/* Table header */}
      <div className="flex items-center px-5 py-2.5 border-b border-border bg-bg-darkest/50 text-xs font-medium text-text-muted flex-shrink-0">
        <div className="w-8 flex-shrink-0 flex items-center justify-center">
          <input type="checkbox" checked={allSelected}
            ref={el => { if (el) el.indeterminate = someSelected && !allSelected; }}
            onChange={toggleSelectAll} className="w-3.5 h-3.5 rounded border-border accent-accent-primary cursor-pointer" />
        </div>
        <div className="w-10 flex-shrink-0">序号</div>
        <div className="flex-1 min-w-0">条款内容</div>
        <div className="w-24 flex-shrink-0 text-center">状态</div>
        <div className="w-36 flex-shrink-0">备注</div>
        <div className="w-16 flex-shrink-0 text-center">操作</div>
      </div>

      {/* Virtual scroll list */}
      <div ref={parentRef} className="flex-1 overflow-y-auto">
        <div style={{ height: `${virtualizer.getTotalSize()}px`, width: '100%', position: 'relative' }}>
          {virtualizer.getVirtualItems().map(virtualRow => {
            const article = filteredArticles[virtualRow.index];
            const isExpanded = expandedId === article.id;
            const isSelected = selectedIds.has(article.id);
            const isEditingContent = editingContentId === article.id;

            return (
              <div key={article.id} data-index={virtualRow.index}
                ref={virtualizer.measureElement}
                style={{ position: 'absolute', top: 0, left: 0, width: '100%', transform: `translateY(${virtualRow.start}px)` }}>
                {/* Main row */}
                <div className={`flex items-start px-5 py-3 border-b border-border/50 hover:bg-bg-hover/30 transition-colors ${isExpanded ? 'bg-bg-active/30' : ''} ${isSelected ? 'bg-accent-primary/5' : ''}`}
                  style={{ overflow: 'hidden' }}>
                  <div className="w-8 flex-shrink-0 flex items-center justify-center pt-1">
                    <input type="checkbox" checked={isSelected} onChange={() => toggleSelect(article.id)}
                      className="w-3.5 h-3.5 rounded border-border accent-accent-primary cursor-pointer" onClick={e => e.stopPropagation()} />
                  </div>
                  <div className="w-10 flex-shrink-0 flex items-start pt-0.5 cursor-pointer" onClick={() => handleToggleExpand(article.id)}>
                    <svg className={`w-3 h-3 mr-1 mt-0.5 transition-transform text-text-muted flex-shrink-0 ${isExpanded ? 'rotate-90' : ''}`}
                      viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><polyline points="9,18 15,12 9,6" /></svg>
                    <span className="text-text-muted text-xs">{virtualRow.index + 1}</span>
                  </div>
                  <div className="flex-1 pr-3 cursor-pointer" style={{ minWidth: 0, overflow: 'hidden' }} onClick={() => { if (!isEditingContent) handleToggleExpand(article.id); }}>
                    <div className="text-[13px] font-medium text-text-primary mb-0.5">{article.articleNumber}</div>
                    {isEditingContent ? (
                      <textarea value={contentValue} onChange={e => setContentValue(e.target.value)}
                        onBlur={() => handleContentSave(article.id)}
                        onKeyDown={e => { if (e.key === 'Escape') setEditingContentId(null); if (e.key === 'Enter' && e.ctrlKey) handleContentSave(article.id); }}
                        className="w-full px-3 py-2 bg-bg-dark border border-accent-primary rounded-xl text-sm text-text-primary focus:outline-none resize-none"
                        rows={4} autoFocus onClick={e => e.stopPropagation()} />
                    ) : (
                      <div className={`text-xs text-text-secondary leading-relaxed ${isExpanded ? '' : 'line-clamp-2'}`} style={{ wordBreak: 'break-word', overflowWrap: 'break-word' }}>{article.content}</div>
                    )}
                  </div>
                  <div className="w-24 flex-shrink-0 flex justify-center pt-0.5">
                    <StatusDropdown current={article.isCompliant} onChange={(val) => onUpdateStatus(article.id, val)} />
                  </div>
                  <div className="w-36 flex-shrink-0 pl-2 pt-0.5">
                    {editingNoteId === article.id ? (
                      <input type="text" value={noteValue} onChange={e => setNoteValue(e.target.value)}
                        onBlur={() => handleNoteSave(article.id)}
                        onKeyDown={e => { if (e.key === 'Enter') handleNoteSave(article.id); if (e.key === 'Escape') setEditingNoteId(null); }}
                        className="w-full px-2.5 py-1 bg-bg-dark border border-border rounded-lg text-xs text-text-primary focus:outline-none focus:border-accent-primary/50 transition-colors"
                        autoFocus onClick={e => e.stopPropagation()} />
                    ) : (
                      <button onClick={e => { e.stopPropagation(); setEditingNoteId(article.id); setNoteValue(article.notes || ''); }}
                        className="text-left w-full text-xs text-text-muted hover:text-text-secondary truncate">{article.notes || '+ 备注'}</button>
                    )}
                  </div>
                  <div className="w-16 flex-shrink-0 flex items-center justify-center gap-1 pt-0.5">
                    <button onClick={e => { e.stopPropagation(); setEditingContentId(article.id); setContentValue(article.content); }}
                      className="w-6 h-6 flex items-center justify-center rounded-md text-text-muted hover:text-accent-primary hover:bg-accent-primary/10 transition-colors" title="编辑内容">
                      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M11 4H4a2 2 0 00-2 2v14a2 2 0 002 2h14a2 2 0 002-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 013 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
                    </button>
                    <button onClick={e => { e.stopPropagation(); if (confirm(`确定删除「${article.articleNumber}」？`)) onDeleteArticle?.(article.id); }}
                      className="w-6 h-6 flex items-center justify-center rounded-md text-text-muted hover:text-danger hover:bg-danger/10 transition-colors" title="删除条款">
                      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><polyline points="3,6 5,6 21,6"/><path d="M19 6v14a2 2 0 01-2 2H7a2 2 0 01-2-2V6m3 0V4a2 2 0 012-2h4a2 2 0 012 2v2"/></svg>
                    </button>
                  </div>
                </div>
                {isExpanded && (
                  <div className="border-b border-border bg-bg-card/30 animate-in" style={{ overflow: 'hidden', maxWidth: '100%' }}>
                    <ReasoningPanel article={article} />
                  </div>
                )}
              </div>
            );
          })}
        </div>
        {filteredArticles.length === 0 && (
          <div className="text-center text-text-muted py-16 text-sm">暂无条款数据</div>
        )}
      </div>
    </div>
  );
};

const StatusDropdown: React.FC<{
  current: boolean | null | 'not_applicable';
  onChange: (val: boolean | null | 'not_applicable') => void;
}> = ({ current, onChange }) => {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const handler = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, []);

  const statusConfig: Record<string, { text: string; bg: string; textColor: string }> = {
    true: { text: '合规', bg: 'bg-success', textColor: 'text-white' },
    false: { text: '不合规', bg: 'bg-danger', textColor: 'text-white' },
    not_applicable: { text: '不涉及', bg: 'bg-info', textColor: 'text-white' },
    null: { text: '待确认', bg: 'bg-bg-hover', textColor: 'text-text-muted' },
  };
  const key = current === 'not_applicable' ? 'not_applicable' : String(current);
  const cfg = statusConfig[key] || statusConfig['null'];

  return (
    <div ref={ref} className="relative">
      <button onClick={e => { e.stopPropagation(); setOpen(!open); }}
        className={`px-2.5 py-1 rounded-lg text-xs font-medium ${cfg.bg} ${cfg.textColor} transition-colors whitespace-nowrap`}>{cfg.text}</button>
      {open && (
        <div className="absolute z-50 top-full left-1/2 -translate-x-1/2 mt-1.5 bg-bg-darkest border border-border rounded-xl shadow-claude-lg py-1.5 min-w-[90px]">
          {[{ val: true, text: '合规', icon: '✅' }, { val: false, text: '不合规', icon: '❌' },
            { val: 'not_applicable', text: '不涉及', icon: '🚫' }, { val: null, text: '待确认', icon: '⏳' }].map(item => (
            <button key={String(item.val)} onClick={e => { e.stopPropagation(); onChange(item.val as any); setOpen(false); }}
              className="w-full text-left px-3 py-2 text-xs text-text-primary hover:bg-bg-hover flex items-center gap-2 transition-colors">
              <span>{item.icon}</span><span>{item.text}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
};

export default ArticleTable;
