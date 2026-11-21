import React, { useState } from 'react';
import { useDocumentImportStore } from '../../store/documentImportStore';
import { useRegulationStore } from '../../store/regulationStore';
import { useUIStore } from '../../store/uiStore';
import { useGraphStore } from '../../store/graphStore';
import { captureCompanySession, isCompanySessionCurrent } from '../../renderer/api/companySession';
import { toast } from '../ui';

const DocumentSearchPanel: React.FC = () => {
  const page = useDocumentImportStore(state => state.searchPage);
  const error = useDocumentImportStore(state => state.error);
  const search = useDocumentImportStore(state => state.search);
  const loadFiles = useRegulationStore(state => state.loadRegulationFiles);
  const setCurrentFile = useRegulationStore(state => state.setCurrentFile);
  const openTab = useUIStore(state => state.openTab);
  const setScrollToArticleId = useGraphStore(state => state.setScrollToArticleId);
  const [query, setQuery] = useState('');
  const [offset, setOffset] = useState(0);
  const [openingId, setOpeningId] = useState<string | null>(null);

  const runSearch = async (nextOffset = 0) => {
    setOffset(nextOffset);
    await search(query.trim(), nextOffset);
  };

  const openArticle = async (regulationFileId: string, articleId: string) => {
    const token = captureCompanySession();
    setOpeningId(articleId);
    try {
      await loadFiles();
      if (!isCompanySessionCurrent(token)) return;
      const store = useRegulationStore.getState();
      const file = store.regulationFiles.find(item => item.id === regulationFileId);
      if (!file) {
        toast(store.error || '法规文件当前不可用，无法定位条款。', 'error');
        return;
      }
      setCurrentFile(file);
      openTab(file.id, file.regulationName || file.fileName);
      await useRegulationStore.getState().loadArticles(file.id);
      if (!isCompanySessionCurrent(token)) return;
      setScrollToArticleId(articleId);
      useDocumentImportStore.getState().setWorkspaceOpen(false);
    } catch (cause) {
      if (!isCompanySessionCurrent(token)) return;
      toast(`打开法规条款失败：${cause instanceof Error ? cause.message : '未知错误'}`, 'error');
    } finally {
      if (isCompanySessionCurrent(token)) setOpeningId(null);
    }
  };

  return (
    <div className="h-full min-h-0 flex flex-col p-4">
      <div className="mb-4">
        <h2 className="text-sm font-semibold text-text-heading">全库法规搜索</h2>
        <p className="mt-1 text-xs text-text-muted">搜索当前企业已入库的所有法规条款；结果可直接打开并定位。</p>
      </div>
      <form onSubmit={event => { event.preventDefault(); void runSearch(0); }} className="flex gap-2">
        <input value={query} onChange={event => setQuery(event.target.value)} maxLength={500} placeholder="搜索条款编号或正文" className="flex-1 min-w-0 px-3 py-2 rounded-xl bg-bg-darkest border border-border text-sm text-text-primary" />
        <button type="submit" className="px-4 py-2 rounded-xl text-sm text-white" style={{ background: 'var(--brand-gradient)' }}>搜索</button>
      </form>
      {error && <p role="alert" className="mt-3 text-xs text-danger">{error}</p>}
      <div className="flex-1 min-h-0 overflow-y-auto mt-4 space-y-2">
        {page?.items.map(hit => (
          <article key={`${hit.regulationFileId}:${hit.article.id}`} className="rounded-xl border border-border bg-bg-card/50 p-3">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="text-xs font-semibold text-text-primary truncate">{hit.regulationName}</div>
                <div className="mt-1 text-xs text-accent-primary">{hit.articleNumber}{hit.title ? ` · ${hit.title}` : ''}</div>
              </div>
              <button disabled={openingId === hit.article.id} onClick={() => void openArticle(hit.regulationFileId, hit.article.id)} className="shrink-0 px-2.5 py-1.5 rounded-lg border border-border text-[11px] text-text-secondary hover:bg-bg-hover disabled:opacity-50">
                {openingId === hit.article.id ? '打开中…' : '打开并定位'}
              </button>
            </div>
            <p className="mt-2 whitespace-pre-wrap break-words text-xs leading-relaxed text-text-secondary line-clamp-4">{hit.content}</p>
          </article>
        ))}
        {page && page.items.length === 0 && <div className="py-12 text-center text-sm text-text-muted">没有找到匹配条款。</div>}
      </div>
      {page && (
        <footer className="flex items-center justify-between border-t border-border pt-3 text-xs text-text-muted">
          <span>共 {page.total} 条 · 第 {Math.floor(offset / page.limit) + 1} 页</span>
          <div className="flex gap-2">
            <button onClick={() => void runSearch(Math.max(0, offset - page.limit))} disabled={offset === 0} className="px-3 py-1 rounded-lg border border-border disabled:opacity-40">上一页</button>
            <button onClick={() => void runSearch(offset + page.limit)} disabled={!page.hasMore} className="px-3 py-1 rounded-lg border border-border disabled:opacity-40">下一页</button>
          </div>
        </footer>
      )}
    </div>
  );
};

export default DocumentSearchPanel;
