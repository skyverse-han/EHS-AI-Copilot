import React, { useState } from 'react';
import { RegulationArticle } from '../types';
import { useUploadStore } from '../store/uploadStore';

const ArticleList: React.FC = () => {
  const { articles, currentFile, updateArticleStatus, updateArticleNotes } = useUploadStore();
  const [isHeaderCollapsed, setIsHeaderCollapsed] = useState(false);
  const [expandedNotes, setExpandedNotes] = useState<string | null>(null);
  const [noteInputs, setNoteInputs] = useState<Record<string, string>>({});
  const [activeFilter, setActiveFilter] = useState<'all' | 'compliant' | 'non-compliant' | 'not-applicable' | 'pending'>('all');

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
        <div className="mt-2 flex space-x-2">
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
      <div className="flex-1 overflow-y-auto p-4">
        <h3 className="text-lg font-medium text-text-primary mb-4">法规条款</h3>
        <div className="space-y-4">
          {(() => {
            let filteredArticles = articles;
            switch (activeFilter) {
              case 'compliant':
                filteredArticles = articles.filter(article => article.isCompliant === true);
                break;
              case 'non-compliant':
                filteredArticles = articles.filter(article => article.isCompliant === false);
                break;
              case 'not-applicable':
                filteredArticles = articles.filter(article => article.isCompliant === 'not_applicable');
                break;
              case 'pending':
                filteredArticles = articles.filter(article => article.isCompliant === null);
                break;
              default:
                filteredArticles = articles;
            }
            return filteredArticles;
          })().map((article, index) => (
            <div key={article.id} className="bg-bg-card rounded-lg p-4 border border-border hover:border-accent-primary transition-colors">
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
                    onClick={() => {
                      updateArticleStatus(article.id, true);
                    }}
                    className={`px-3 py-1.5 rounded-md text-sm font-medium transition-all border border-border ${
                      article.isCompliant === true
                        ? 'bg-success text-white'
                        : 'bg-success/20 text-success hover:bg-success/30'
                    }`}
                  >
                    ✅ 合规
                  </button>

                  <button
                    onClick={() => updateArticleStatus(article.id, false)}
                    className={`px-3 py-1.5 rounded-md text-sm font-medium transition-all border border-border ${
                      article.isCompliant === false
                        ? 'bg-danger text-white'
                        : 'bg-danger/20 text-danger hover:bg-danger/30'
                    }`}
                  >
                    ❌ 不合规
                  </button>
                  <button
                    onClick={() => updateArticleStatus(article.id, 'not_applicable')}
                    className={`px-3 py-1.5 rounded-md text-sm font-medium transition-all border border-border ${
                      article.isCompliant === 'not_applicable'
                        ? 'bg-info text-white'
                        : 'bg-info/20 text-info hover:bg-info/30'
                    }`}
                  >
                    🚫 不涉及
                  </button>
                  <button
                    onClick={() => updateArticleStatus(article.id, null)}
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
                      setExpandedNotes(expandedNotes === article.id ? null : article.id);
                      // 初始化备注输入框内容
                      if (expandedNotes !== article.id) {
                        if (article.isCompliant === true) {
                          setNoteInputs(prev => ({ ...prev, [article.id]: '已合规' }));
                        } else {
                          setNoteInputs(prev => ({ ...prev, [article.id]: article.notes || '' }));
                        }
                      }
                    }}
                    className="px-3 py-1.5 rounded-md text-sm font-medium transition-all border border-border bg-accent-primary/20 text-accent-primary hover:bg-accent-primary/30"
                  >
                    📝 备注
                  </button>
                </div>
              </div>

              {/* 备注输入框 */}
              {expandedNotes === article.id && (
                <div className="mt-3 p-3 bg-bg-darkest rounded-md border border-border">
                  <div className="flex flex-col space-y-2">
                    <textarea
                      value={noteInputs[article.id] || ''}
                      onChange={(e) => setNoteInputs(prev => ({ ...prev, [article.id]: e.target.value }))}
                      placeholder={article.isCompliant === true ? '已合规' : '请输入备注信息...'}
                      className="w-full px-3 py-2 bg-bg-card border border-border rounded-md text-sm text-text-primary focus:outline-none focus:ring-1 focus:ring-accent-primary resize-none"
                      rows={3}
                    />
                    <div className="flex justify-end space-x-2">
                      <button
                        onClick={() => {
                          setExpandedNotes(null);
                          setNoteInputs(prev => {
                            const newInputs = { ...prev };
                            delete newInputs[article.id];
                            return newInputs;
                          });
                        }}
                        className="px-4 py-1.5 rounded-md text-sm font-medium transition-all bg-border text-text-secondary hover:bg-bg-hover"
                      >
                        取消
                      </button>
                      <button
                        onClick={() => {
                          updateArticleNotes(article.id, noteInputs[article.id] || '');
                          setExpandedNotes(null);
                          setNoteInputs(prev => {
                            const newInputs = { ...prev };
                            delete newInputs[article.id];
                            return newInputs;
                          });
                        }}
                        className="px-4 py-1.5 rounded-md text-sm font-medium transition-all bg-accent-primary text-white hover:bg-accent-primary/80"
                      >
                        确认
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {/* 已保存的备注 */}
              {article.notes && expandedNotes !== article.id && (
                <div className="mt-3 p-3 bg-bg-darkest rounded-md border border-border">
                  <div className="flex items-start justify-between">
                    <div className="text-sm text-text-primary">
                      <div className="text-xs text-text-muted mb-1">备注:</div>
                      <div className="whitespace-pre-wrap">{article.notes}</div>
                    </div>
                    <button
                      onClick={() => {
                        setExpandedNotes(article.id);
                        setNoteInputs(prev => ({ ...prev, [article.id]: article.notes || '' }));
                      }}
                      className="px-2 py-1 text-xs text-accent-primary hover:underline"
                    >
                      编辑
                    </button>
                  </div>
                </div>
              )}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};

export default ArticleList;
