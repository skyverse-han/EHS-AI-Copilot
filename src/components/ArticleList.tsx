import React, { useState, useMemo, useCallback } from 'react';
import { FixedSizeList as List } from 'react-window';
import { AutoSizer } from 'react-virtualized-auto-sizer';
import { RegulationArticle } from '../types';
import { useUploadStore } from '../store/uploadStore';
import { SkeletonList } from './ui';

// 虚拟滚动列表中的单条条款项
interface ArticleItemProps {
  article: RegulationArticle;
  index: number;
  style: React.CSSProperties;
  onStatusChange: (id: string, status: boolean | null | 'not_applicable') => void;
  onNoteChange: (id: string, notes: string) => void;
}

const ArticleItem: React.FC<ArticleItemProps> = React.memo(({
  article, index, style, onStatusChange, onNoteChange
}) => {
  const [isExpanded, setIsExpanded] = useState(false);
  const [noteInput, setNoteInput] = useState(article.notes || '');

  const handleSaveNote = useCallback(() => {
    onNoteChange(article.id, noteInput);
    setIsExpanded(false);
  }, [article.id, noteInput, onNoteChange]);

  const statusConfig = {
    true: { label: '✅ 合规', bg: 'bg-success', text: 'text-success', hover: 'hover:bg-success/30' },
    false: { label: '❌ 不合规', bg: 'bg-danger', text: 'text-danger', hover: 'hover:bg-danger/30' },
    not_applicable: { label: '🚫 不涉及', bg: 'bg-info', text: 'text-info', hover: 'hover:bg-info/30' },
    null: { label: '⏳ 待确认', bg: 'bg-warning', text: 'text-warning', hover: 'hover:bg-warning/30' },
  };

  const currentStatus = String(article.isCompliant) as keyof typeof statusConfig;

  return (
    <div style={style} className="px-4 py-2">
      <div className="bg-bg-card rounded-lg p-4 border border-border hover:border-accent-primary transition-colors">
        <div className="flex items-start justify-between mb-3">
          <div className="flex items-center space-x-2">
            <span className="px-2 py-1 bg-accent-primary/20 text-accent-primary text-xs font-medium rounded">
              第{index + 1}条
            </span>
            <span className="text-sm text-text-secondary">{article.articleNumber}</span>
          </div>
          {article.title && (
            <span className="text-sm font-medium text-text-primary">{article.title}</span>
          )}
        </div>

        <div className="text-text-primary text-sm leading-relaxed mb-4 whitespace-pre-wrap">
          {article.content}
        </div>

        {/* 合规评价选项 */}
        <div className="flex items-center justify-between pt-3 border-t border-border">
          <div className="text-xs text-text-muted">
            判定方式: {article.judgmentMethod === 'manual' ? '👤 人工' : article.judgmentMethod === 'auto' ? '🤖 自动' : '⏳ 待确认'}
            {article.judgmentTime && (
              <span className="ml-2">判定时间: {new Date(article.judgmentTime).toLocaleDateString()}</span>
            )}
          </div>
          <div className="flex space-x-2">
            <button
              onClick={() => onStatusChange(article.id, true)}
              className={`px-3 py-1.5 rounded-md text-sm font-medium transition-all border border-border ${
                article.isCompliant === true
                  ? 'bg-success text-white'
                  : 'bg-success/20 text-success hover:bg-success/30'
              }`}
            >
              ✅ 合规
            </button>
            <button
              onClick={() => onStatusChange(article.id, false)}
              className={`px-3 py-1.5 rounded-md text-sm font-medium transition-all border border-border ${
                article.isCompliant === false
                  ? 'bg-danger text-white'
                  : 'bg-danger/20 text-danger hover:bg-danger/30'
              }`}
            >
              ❌ 不合规
            </button>
            <button
              onClick={() => onStatusChange(article.id, 'not_applicable')}
              className={`px-3 py-1.5 rounded-md text-sm font-medium transition-all border border-border ${
                article.isCompliant === 'not_applicable'
                  ? 'bg-info text-white'
                  : 'bg-info/20 text-info hover:bg-info/30'
              }`}
            >
              🚫 不涉及
            </button>
            <button
              onClick={() => onStatusChange(article.id, null)}
              className={`px-3 py-1.5 rounded-md text-sm font-medium transition-all border border-border ${
                article.isCompliant === null
                  ? 'bg-warning text-white'
                  : 'bg-warning/20 text-warning hover:bg-warning/30'
              }`}
            >
              ⏳ 待确认
            </button>
            <button
              onClick={() => {
                setIsExpanded(!isExpanded);
                if (!isExpanded) {
                  setNoteInput(article.isCompliant === true ? '已合规' : (article.notes || ''));
                }
              }}
              className="px-3 py-1.5 rounded-md text-sm font-medium transition-all border border-border bg-accent-primary/20 text-accent-primary hover:bg-accent-primary/30"
            >
              📝 备注
            </button>
          </div>
        </div>

        {/* 备注输入框 */}
        {isExpanded && (
          <div className="mt-3 p-3 bg-bg-darkest rounded-md border border-border">
            <div className="flex flex-col space-y-2">
              <textarea
                value={noteInput}
                onChange={(e) => setNoteInput(e.target.value)}
                placeholder={article.isCompliant === true ? '已合规' : '请输入备注信息...'}
                className="w-full px-3 py-2 bg-bg-card border border-border rounded-md text-sm text-text-primary focus:outline-none focus:ring-1 focus:ring-accent-primary resize-none"
                rows={3}
              />
              <div className="flex justify-end space-x-2">
                <button
                  onClick={() => setIsExpanded(false)}
                  className="px-4 py-1.5 rounded-md text-sm font-medium transition-all bg-border text-text-secondary hover:bg-bg-hover"
                >
                  取消
                </button>
                <button
                  onClick={handleSaveNote}
                  className="px-4 py-1.5 rounded-md text-sm font-medium transition-all bg-accent-primary text-white hover:bg-accent-primary/80"
                >
                  确认
                </button>
              </div>
            </div>
          </div>
        )}

        {/* 已保存的备注 */}
        {article.notes && !isExpanded && (
          <div className="mt-3 p-3 bg-bg-darkest rounded-md border border-border">
            <div className="flex items-start justify-between">
              <div className="text-sm text-text-primary">
                <div className="text-xs text-text-muted mb-1">备注:</div>
                <div className="whitespace-pre-wrap">{article.notes}</div>
              </div>
              <button
                onClick={() => {
                  setIsExpanded(true);
                  setNoteInput(article.notes || '');
                }}
                className="px-2 py-1 text-xs text-accent-primary hover:underline"
              >
                编辑
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
});

ArticleItem.displayName = 'ArticleItem';

const ArticleList: React.FC = () => {
  const articles = useUploadStore(s => s.articles);
  const currentFile = useUploadStore(s => s.currentFile);
  const updateArticleStatus = useUploadStore(s => s.updateArticleStatus);
  const updateArticleNotes = useUploadStore(s => s.updateArticleNotes);
  const [isHeaderCollapsed, setIsHeaderCollapsed] = useState(false);
  const [activeFilter, setActiveFilter] = useState<'all' | 'compliant' | 'non-compliant' | 'not-applicable' | 'pending'>('all');

  const filteredArticles = useMemo(() => {
    switch (activeFilter) {
      case 'compliant':
        return articles.filter(article => article.isCompliant === true);
      case 'non-compliant':
        return articles.filter(article => article.isCompliant === false);
      case 'not-applicable':
        return articles.filter(article => article.isCompliant === 'not_applicable');
      case 'pending':
        return articles.filter(article => article.isCompliant === null);
      default:
        return articles;
    }
  }, [articles, activeFilter]);

  const handleStatusChange = useCallback((articleId: string, status: boolean | null | 'not_applicable') => {
    updateArticleStatus(articleId, status);
  }, [updateArticleStatus]);

  const handleNoteChange = useCallback((articleId: string, notes: string) => {
    updateArticleNotes(articleId, notes);
  }, [updateArticleNotes]);

  if (!currentFile) {
    return (
      <div className="h-full flex items-center justify-center bg-bg-dark">
        <div className="text-center text-text-muted">
          <div className="text-6xl mb-4">📄</div>
          <h3 className="text-xl font-medium text-text-secondary mb-2">暂无文件</h3>
          <p className="text-sm">请在左侧上传法规文件</p>
        </div>
      </div>
    );
  }

  // 条款数量较少时（< 20），不使用虚拟滚动，保持原有体验
  const useVirtualScroll = filteredArticles.length > 20;

  return (
    <div className="h-full bg-bg-dark flex flex-col">
      {/* 文件信息头部 - 可折叠 */}
      <div className={`border-b border-border bg-bg-card transition-all duration-300 ease-in-out overflow-hidden ${isHeaderCollapsed ? 'py-2 px-4' : 'p-4'}`}>
        {/* 标题行 - 始终显示 */}
        <div className="flex items-center justify-between">
          <h2 className={`font-bold text-text-heading transition-all duration-300 ease-in-out ${isHeaderCollapsed ? 'text-2xl' : 'text-xl'}`}>
            {currentFile.regulationName}
          </h2>
          <button
            onClick={() => setIsHeaderCollapsed(!isHeaderCollapsed)}
            className="px-3 py-1.5 bg-accent-primary/20 text-accent-primary rounded-md hover:bg-accent-primary/30 transition-all duration-200 flex items-center space-x-1"
            title={isHeaderCollapsed ? '展开详细信息' : '隐藏详细信息'}
          >
            <span className="text-lg">{isHeaderCollapsed ? '↓' : '↑'}</span>
            <span className="text-sm font-medium">{isHeaderCollapsed ? '展开' : '隐藏'}</span>
          </button>
        </div>

        {/* 统计标签 - 始终显示 */}
        <div className="mt-2 flex space-x-2 flex-wrap gap-y-1">
          <button
            onClick={() => setActiveFilter(activeFilter === 'compliant' ? 'all' : 'compliant')}
            className={`px-2 py-1 rounded text-xs font-medium transition-all border border-border ${
              activeFilter === 'compliant'
                ? 'bg-success text-white'
                : 'bg-success/20 text-success hover:bg-success/30'
            }`}
            title="仅显示合规条款"
          >
            {currentFile.compliantCount} 合规
          </button>
          <button
            onClick={() => setActiveFilter(activeFilter === 'non-compliant' ? 'all' : 'non-compliant')}
            className={`px-2 py-1 rounded text-xs font-medium transition-all border border-border ${
              activeFilter === 'non-compliant'
                ? 'bg-danger text-white'
                : 'bg-danger/20 text-danger hover:bg-danger/30'
            }`}
            title="仅显示不合规条款"
          >
            {currentFile.nonCompliantCount} 不合规
          </button>
          <button
            onClick={() => setActiveFilter(activeFilter === 'not-applicable' ? 'all' : 'not-applicable')}
            className={`px-2 py-1 rounded text-xs font-medium transition-all border border-border ${
              activeFilter === 'not-applicable'
                ? 'bg-info text-white'
                : 'bg-info/20 text-info hover:bg-info/30'
            }`}
            title="仅显示不涉及条款"
          >
            {currentFile.notApplicableCount || 0} 不涉及
          </button>
          <button
            onClick={() => setActiveFilter(activeFilter === 'pending' ? 'all' : 'pending')}
            className={`px-2 py-1 rounded text-xs font-medium transition-all border border-border ${
              activeFilter === 'pending'
                ? 'bg-warning text-white'
                : 'bg-warning/20 text-warning hover:bg-warning/30'
            }`}
            title="仅显示待确认条款"
          >
            {currentFile.unjudgedCount} 待确认
          </button>
        </div>

        {/* 可折叠的详细信息 */}
        <div className={`transition-all duration-300 ease-in-out ${isHeaderCollapsed ? 'max-h-0 opacity-0 mt-0' : 'max-h-96 opacity-100 mt-3'}`}>
          <div className="text-sm text-text-secondary space-y-1">
            <div className="flex items-center space-x-4 flex-wrap">
              <span>📅 发布日期: {currentFile.publishDate || '未知'}</span>
              <span>📅 实施日期: {currentFile.effectiveDate || '未知'}</span>
            </div>
            <div className="truncate">🏛️ 发布机构: {currentFile.publishOrg || '未知'}</div>
            <div>📊 条款总数: {articles.length} | 合规率: {currentFile.complianceRate.toFixed(1)}%</div>
          </div>
        </div>
      </div>

      {/* 条款列表 */}
      <div className="flex-1 overflow-hidden">
        <h3 className="text-lg font-medium text-text-primary px-4 pt-4 mb-2">
          法规条款 ({filteredArticles.length})
        </h3>

        {useVirtualScroll ? (
          <AutoSizer
            renderProp={({ height, width }) => (
              <List
                height={height - 40}
                itemCount={filteredArticles.length}
                itemSize={280}
                width={width}
                itemData={filteredArticles}
              >
                {({ index, style }) => (
                  <ArticleItem
                    article={filteredArticles[index]}
                    index={index}
                    style={style}
                    onStatusChange={handleStatusChange}
                    onNoteChange={handleNoteChange}
                  />
                )}
              </List>
            )}
          />
        ) : (
          <div className="overflow-y-auto h-full px-4 pb-4 space-y-4">
            {filteredArticles.map((article, index) => (
              <ArticleItem
                key={article.id}
                article={article}
                index={index}
                style={{}}
                onStatusChange={handleStatusChange}
                onNoteChange={handleNoteChange}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
};

export default ArticleList;
