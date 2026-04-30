import React, { useState } from 'react';
import { RegulationArticle } from '../../types';

interface ArticleTableProps {
  articles: RegulationArticle[];
  onUpdateStatus: (articleId: string, isCompliant: boolean | null, method: 'manual' | 'auto', confidence?: number) => void;
  onUpdateNote: (articleId: string, note: string) => void;
}

const ArticleTable: React.FC<ArticleTableProps> = ({ articles, onUpdateStatus, onUpdateNote }) => {
  const [expandedArticleId, setExpandedArticleId] = useState<string | null>(null);
  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});

  const toggleExpand = (articleId: string) => {
    setExpandedArticleId(expandedArticleId === articleId ? null : articleId);
  };

  const handleStatusChange = (articleId: string, isCompliant: boolean | null) => {
    onUpdateStatus(articleId, isCompliant, 'manual');
  };

  const handleNoteChange = (articleId: string, note: string) => {
    setNotes(prev => ({ ...prev, [articleId]: note }));
    onUpdateNote(articleId, note);
  };

  const getStatusColor = (isCompliant: boolean | null) => {
    if (isCompliant === true) return 'bg-success text-white';
    if (isCompliant === false) return 'bg-danger text-white';
    return 'border border-border text-text-muted';
  };

  const getStatusText = (isCompliant: boolean | null) => {
    if (isCompliant === true) return '合规';
    if (isCompliant === false) return '不合规';
    return '未判定';
  };

  return (
    <div className="overflow-x-auto">
      <table className="w-full">
        <thead>
          <tr className="border-b border-border">
            <th className="px-4 py-3 text-left text-text-secondary font-medium w-16">序号</th>
            <th className="px-4 py-3 text-left text-text-secondary font-medium flex-1">条款内容</th>
            <th className="px-4 py-3 text-left text-text-secondary font-medium w-24">状态</th>
            <th className="px-4 py-3 text-left text-text-secondary font-medium w-48">备注</th>
            <th className="px-4 py-3 text-left text-text-secondary font-medium w-32">验证材料</th>
          </tr>
        </thead>
        <tbody>
          {articles.map((article, index) => (
            <React.Fragment key={article.id}>
              <tr 
                className="border-b border-border hover:bg-bg-hover transition-colors"
                onClick={() => toggleExpand(article.id)}
              >
                <td className="px-4 py-3 text-text-secondary">
                  <button className="focus:outline-none">
                    {expandedArticleId === article.id ? '▼' : '▶'}
                  </button>
                </td>
                <td className="px-4 py-3 text-text-primary">
                  <div className="font-medium">{article.articleNumber}</div>
                  <div className="text-sm text-text-secondary mt-1">
                    {article.content.length > 200 ? `${article.content.substring(0, 200)}...` : article.content}
                  </div>
                </td>
                <td className="px-4 py-3">
                  <div className="relative">
                    <button 
                      className={`px-3 py-1 rounded-full text-sm ${getStatusColor(article.isCompliant)}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        // 这里可以添加状态选择下拉菜单
                      }}
                    >
                      {getStatusText(article.isCompliant)}
                    </button>
                    <div className="absolute right-0 top-0 transform translate-x-full mt-1 bg-bg-darkest border border-border rounded-md shadow-lg p-2 z-10 hidden">
                      <button 
                        onClick={(e) => {
                          e.stopPropagation();
                          handleStatusChange(article.id, true);
                        }}
                        className="block w-full text-left px-2 py-1 hover:bg-bg-hover rounded"
                      >
                        ✅ 合规
                      </button>
                      <button 
                        onClick={(e) => {
                          e.stopPropagation();
                          handleStatusChange(article.id, false);
                        }}
                        className="block w-full text-left px-2 py-1 hover:bg-bg-hover rounded"
                      >
                        ❌ 不合规
                      </button>
                      <button 
                        onClick={(e) => {
                          e.stopPropagation();
                          handleStatusChange(article.id, null);
                        }}
                        className="block w-full text-left px-2 py-1 hover:bg-bg-hover rounded"
                      >
                        ⏳ 未判定
                      </button>
                    </div>
                  </div>
                </td>
                <td className="px-4 py-3">
                  {editingNoteId === article.id ? (
                    <textarea
                      value={notes[article.id] || ''}
                      onChange={(e) => handleNoteChange(article.id, e.target.value)}
                      onBlur={() => setEditingNoteId(null)}
                      className="w-full bg-bg-darkest border border-border rounded-md p-2 text-text-primary text-sm"
                      rows={2}
                    />
                  ) : (
                    <button 
                      onClick={(e) => {
                        e.stopPropagation();
                        setEditingNoteId(article.id);
                      }}
                      className="text-left w-full text-text-secondary hover:text-text-primary"
                    >
                      {notes[article.id] || '点击添加'}
                    </button>
                  )}
                </td>
                <td className="px-4 py-3">
                  <button className="text-text-secondary hover:text-accent-primary">
                    + 上传
                  </button>
                </td>
              </tr>
              {expandedArticleId === article.id && (
                <tr className="border-b border-border bg-bg-card">
                  <td colSpan={5} className="px-4 py-3">
                    <div className="bg-info/10 border-l-4 border-info p-4 rounded-r-md">
                      <h4 className="font-medium text-text-primary mb-2">智能推理</h4>
                      <div className="text-sm text-text-secondary space-y-2">
                        <div>推理模式：本地语义模型（all-MiniLM-L6-v2）</div>
                        <div>置信度：92% <div className="w-full bg-border rounded-full h-1.5 mt-1"><div className="bg-success h-1.5 rounded-full" style={{ width: '92%' }}></div></div></div>
                        <div className="mt-2">
                          <h5 className="font-medium text-text-primary mb-1">推理依据：</h5>
                          <ul className="list-disc list-inside space-y-1">
                            <li>Step 1: 语义检索 - 匹配到《数据安全法》第二十四条（相似度 89%）</li>
                            <li>Step 2: 逻辑推理 - 历史条款要求更全面更严格，企业已满足更严格要求</li>
                            <li>Step 3: 结论 - 推荐判定为合规（置信度 92%）</li>
                          </ul>
                        </div>
                        <div className="mt-2 flex space-x-2">
                          <button className="px-3 py-1 bg-success text-white rounded-md text-sm hover:bg-success/80">
                            ✅ 采纳此判定
                          </button>
                          <button className="px-3 py-1 bg-border text-text-secondary rounded-md text-sm hover:bg-bg-hover">
                            ✏️ 修改判定
                          </button>
                          <button className="px-3 py-1 bg-border text-text-secondary rounded-md text-sm hover:bg-bg-hover">
                            ⏭️ 跳过
                          </button>
                        </div>
                      </div>
                    </div>
                  </td>
                </tr>
              )}
            </React.Fragment>
          ))}
        </tbody>
      </table>
    </div>
  );
};

export default ArticleTable;
