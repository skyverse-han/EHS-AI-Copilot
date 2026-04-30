import React, { useState, useCallback, useRef, useEffect } from 'react';
import { RegulationArticle } from '../../types';
import ReasoningPanel from '../ReasoningPanel';

interface ArticleTableProps {
  articles: RegulationArticle[];
  onUpdateStatus: (articleId: string, isCompliant: boolean | null | 'not_applicable') => void;
  onUpdateNote: (articleId: string, notes: string) => void;
}

const ROW_HEIGHT = 72;
const BUFFER = 5;

const ArticleTable: React.FC<ArticleTableProps> = ({ articles, onUpdateStatus, onUpdateNote }) => {
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);
  const [noteValue, setNoteValue] = useState('');
  const [scrollTop, setScrollTop] = useState(0);
  const [containerHeight, setContainerHeight] = useState(600);
  const [filter, setFilter] = useState<'all' | 'compliant' | 'non-compliant' | 'not-applicable' | 'pending'>('all');
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (containerRef.current) {
      const observer = new ResizeObserver(entries => {
        for (const entry of entries) {
          setContainerHeight(entry.contentRect.height);
        }
      });
      observer.observe(containerRef.current);
      return () => observer.disconnect();
    }
  }, []);

  const filteredArticles = articles.filter(a => {
    switch (filter) {
      case 'compliant': return a.isCompliant === true;
      case 'non-compliant': return a.isCompliant === false;
      case 'not-applicable': return a.isCompliant === 'not_applicable';
      case 'pending': return a.isCompliant === null;
      default: return true;
    }
  });

  const expandedIndex = expandedId ? filteredArticles.findIndex(a => a.id === expandedId) : -1;

  const getRowTop = useCallback((index: number) => {
    let top = index * ROW_HEIGHT;
    if (expandedIndex >= 0 && index > expandedIndex) {
      top += 200;
    }
    return top;
  }, [expandedIndex]);

  const totalHeight = filteredArticles.length * ROW_HEIGHT + (expandedIndex >= 0 ? 200 : 0);
  const startIndex = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - BUFFER);
  const endIndex = Math.min(filteredArticles.length, Math.ceil((scrollTop + containerHeight) / ROW_HEIGHT) + BUFFER);

  const handleScroll = useCallback((e: React.UIEvent<HTMLDivElement>) => {
    setScrollTop(e.currentTarget.scrollTop);
  }, []);

  const getStatusDisplay = (isCompliant: boolean | null | 'not_applicable') => {
    if (isCompliant === true) return { text: '合规', bg: 'bg-success', textColor: 'text-white' };
    if (isCompliant === false) return { text: '不合规', bg: 'bg-danger', textColor: 'text-white' };
    if (isCompliant === 'not_applicable') return { text: '不涉及', bg: 'bg-info', textColor: 'text-white' };
    return { text: '待确认', bg: 'bg-border', textColor: 'text-text-muted' };
  };

  const handleNoteSave = useCallback((articleId: string) => {
    onUpdateNote(articleId, noteValue);
    setEditingNoteId(null);
  }, [noteValue, onUpdateNote]);

  return (
    <div className="h-full flex flex-col">
      {/* 过滤标签 */}
      <div className="flex items-center gap-2 px-4 py-2 border-b border-border bg-bg-card flex-shrink-0">
        {([
          { key: 'all', label: '全部', count: articles.length },
          { key: 'compliant', label: '合规', count: articles.filter(a => a.isCompliant === true).length, color: 'text-success' },
          { key: 'non-compliant', label: '不合规', count: articles.filter(a => a.isCompliant === false).length, color: 'text-danger' },
          { key: 'not-applicable', label: '不涉及', count: articles.filter(a => a.isCompliant === 'not_applicable').length, color: 'text-info' },
          { key: 'pending', label: '待确认', count: articles.filter(a => a.isCompliant === null).length, color: 'text-warning' },
        ] as const).map(item => (
          <button
            key={item.key}
            onClick={() => setFilter(item.key)}
            className={`px-2.5 py-1 rounded text-xs font-medium transition-colors border ${
              filter === item.key
                ? 'bg-accent-primary text-white border-accent-primary'
                : `border-border text-text-secondary hover:bg-bg-hover ${item.color || ''}`
            }`}
          >
            {item.count} {item.label}
          </button>
        ))}
      </div>

      {/* 表头 */}
      <div className="flex items-center px-4 py-2 border-b border-border bg-bg-darkest text-xs font-medium text-text-secondary flex-shrink-0">
        <div className="w-16">序号</div>
        <div className="flex-1 min-w-[200px]">条款内容</div>
        <div className="w-24 text-center">状态</div>
        <div className="w-48">备注</div>
      </div>

      {/* 虚拟滚动列表 */}
      <div
        ref={containerRef}
        className="flex-1 overflow-y-auto"
        onScroll={handleScroll}
      >
        <div style={{ height: totalHeight, position: 'relative' }}>
          {filteredArticles.slice(startIndex, endIndex).map((article, i) => {
            const index = startIndex + i;
            const isExpanded = expandedId === article.id;
            const status = getStatusDisplay(article.isCompliant);
            const top = getRowTop(index);

            return (
              <div key={article.id} style={{ position: 'absolute', top, left: 0, right: 0 }}>
                {/* 主行 */}
                <div
                  className={`flex items-center px-4 border-b border-border hover:bg-bg-hover transition-colors cursor-pointer ${
                    isExpanded ? 'bg-bg-active' : ''
                  }`}
                  style={{ height: ROW_HEIGHT }}
                  onClick={() => setExpandedId(isExpanded ? null : article.id)}
                >
                  <div className="w-16 flex items-center">
                    <svg
                      className={`w-3 h-3 mr-2 transition-transform text-text-muted ${isExpanded ? 'rotate-90' : ''}`}
                      viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
                    >
                      <polyline points="9,18 15,12 9,6" />
                    </svg>
                    <span className="text-text-secondary text-sm">{index + 1}</span>
                  </div>

                  <div className="flex-1 min-w-[200px] pr-4">
                    <div className="text-sm font-medium text-text-primary">{article.articleNumber}</div>
                    <div className="text-xs text-text-secondary mt-0.5 line-clamp-2 leading-relaxed">
                      {article.content.length > 200 ? article.content.substring(0, 200) + '...' : article.content}
                    </div>
                  </div>

                  <div className="w-24 flex justify-center">
                    <StatusDropdown
                      current={article.isCompliant}
                      onChange={(val) => onUpdateStatus(article.id, val)}
                    />
                  </div>

                  <div className="w-48 pl-2">
                    {editingNoteId === article.id ? (
                      <div className="flex items-center space-x-1">
                        <input
                          type="text"
                          value={noteValue}
                          onChange={e => setNoteValue(e.target.value)}
                          onBlur={() => handleNoteSave(article.id)}
                          onKeyDown={e => e.key === 'Enter' && handleNoteSave(article.id)}
                          className="flex-1 px-2 py-1 bg-bg-darkest border border-border rounded text-xs text-text-primary focus:outline-none focus:ring-1 focus:ring-accent-primary"
                          autoFocus
                        />
                      </div>
                    ) : (
                      <button
                        onClick={e => {
                          e.stopPropagation();
                          setEditingNoteId(article.id);
                          setNoteValue(article.notes || '');
                        }}
                        className="text-left w-full text-xs text-text-muted hover:text-text-secondary truncate"
                      >
                        {article.notes || '+ 添加备注'}
                      </button>
                    )}
                  </div>
                </div>

                {/* 展开推理面板 */}
                {isExpanded && (
                  <div className="border-b border-border bg-bg-card" style={{ minHeight: 200 }}>
                    <ReasoningPanel article={article} />
                  </div>
                )}
              </div>
            );
          })}
        </div>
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
    const handler = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, []);

  const statusConfig: Record<string, { text: string; bg: string; textColor: string }> = {
    true: { text: '合规', bg: 'bg-success', textColor: 'text-white' },
    false: { text: '不合规', bg: 'bg-danger', textColor: 'text-white' },
    not_applicable: { text: '不涉及', bg: 'bg-info', textColor: 'text-white' },
    null: { text: '待确认', bg: 'bg-border', textColor: 'text-text-muted' },
  };

  const key = current === 'not_applicable' ? 'not_applicable' : String(current);
  const cfg = statusConfig[key] || statusConfig['null'];

  return (
    <div ref={ref} className="relative">
      <button
        onClick={e => { e.stopPropagation(); setOpen(!open); }}
        className={`px-2.5 py-1 rounded-full text-xs font-medium ${cfg.bg} ${cfg.textColor} transition-colors`}
      >
        {cfg.text}
      </button>

      {open && (
        <div className="absolute z-50 top-full left-1/2 -translate-x-1/2 mt-1 bg-bg-darkest border border-border rounded-md shadow-lg py-1 min-w-[80px]">
          {[
            { val: true, text: '合规', icon: '✅' },
            { val: false, text: '不合规', icon: '❌' },
            { val: 'not_applicable', text: '不涉及', icon: '🚫' },
            { val: null, text: '待确认', icon: '⏳' },
          ].map(item => (
            <button
              key={String(item.val)}
              onClick={e => {
                e.stopPropagation();
                onChange(item.val as any);
                setOpen(false);
              }}
              className="w-full text-left px-3 py-1.5 text-xs text-text-primary hover:bg-bg-hover flex items-center space-x-2"
            >
              <span>{item.icon}</span>
              <span>{item.text}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
};

export default ArticleTable;
