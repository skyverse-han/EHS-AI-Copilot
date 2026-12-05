import { translate } from '@/i18n/translate';
import { useLocaleStore } from '@/store/localeStore';
import React, { useLayoutEffect, useRef, useState } from 'react';
import { useDocumentImportStore } from '../../store/documentImportStore';
import { useRegulationStore } from '../../store/regulationStore';
import { useUIStore } from '../../store/uiStore';
import { useGraphStore } from '../../store/graphStore';
import { captureCompanySession, isCompanySessionCurrent } from '../../renderer/api/companySession';
import { toast } from '../ui';

const DocumentSearchPanel: React.FC = () => {
  const language = useLocaleStore(s => s.language);
  const page = useDocumentImportStore(state => state.searchPage);
  const error = useDocumentImportStore(state => state.error);
  const search = useDocumentImportStore(state => state.search);
  const loadFiles = useRegulationStore(state => state.loadRegulationFiles);
  const setCurrentFile = useRegulationStore(state => state.setCurrentFile);
  const openTab = useUIStore(state => state.openTab);
  const setScrollToArticleId = useGraphStore(state => state.setScrollToArticleId);
  const [query, setQuery] = useState('');
  const [submittedQuery, setSubmittedQuery] = useState('');
  const [isSearching, setIsSearching] = useState(false);
  const [openingId, setOpeningId] = useState<string | null>(null);
  const searchRequest = useRef(0);
  const navigationRequest = useRef(0);

  useLayoutEffect(() => {
    const unsubscribe = useDocumentImportStore.subscribe((state, previous) => {
      if (previous.workspaceOpen && !state.workspaceOpen) {
        searchRequest.current += 1;
        navigationRequest.current += 1;
        setIsSearching(false);
        setOpeningId(null);
      }
    });
    return () => {
      unsubscribe();
      searchRequest.current += 1;
      navigationRequest.current += 1;
    };
  }, []);

  const runSearch = async (text: string, nextOffset = 0) => {
    const token = captureCompanySession();
    const request = ++searchRequest.current;
    navigationRequest.current += 1;
    setOpeningId(null);
    setSubmittedQuery(text);
    setIsSearching(true);
    await search(text, nextOffset);
    if (request === searchRequest.current && isCompanySessionCurrent(token)) setIsSearching(false);
  };

  const openArticle = async (regulationFileId: string, articleId: string) => {
    const token = captureCompanySession();
    const request = ++navigationRequest.current;
    const isCurrent = () => request === navigationRequest.current && isCompanySessionCurrent(token);
    setOpeningId(articleId);
    try {
      await loadFiles();
      if (!isCurrent()) return;
      const store = useRegulationStore.getState();
      const file = store.regulationFiles.find(item => item.id === regulationFileId);
      if (!file) {
        toast(store.error || translate('法规文件当前不可用，无法定位条款。'), 'error');
        return;
      }
      await store.loadArticles(file.id);
      if (!isCurrent()) return;
      const ui = useUIStore.getState();
      if (ui.activeModule !== 'compliance') ui.setActiveModule('compliance');
      setCurrentFile(file);
      openTab(file.id, file.regulationName || file.fileName);
      setScrollToArticleId(articleId);
      useDocumentImportStore.getState().setWorkspaceOpen(false);
    } catch (cause) {
      if (!isCurrent()) return;
      toast(translate(`打开法规条款失败：${cause instanceof Error ? cause.message : '未知错误'}`), 'error');
    } finally {
      if (isCurrent()) setOpeningId(null);
    }
  };

  return (
    <div className="motion-content flex-1 min-h-0 flex flex-col p-4">
      <div className="mb-4">
        <h2 className="text-sm font-semibold text-text-heading">{translate("全库法规搜索")}</h2>
        <p className="mt-1 text-xs text-text-muted">{translate("搜索当前企业已入库的所有法规条款；结果可直接打开并定位。")}</p>
      </div>
      <form onSubmit={event => { event.preventDefault(); void runSearch(query.trim()); }} className="flex gap-2">
        <input value={query} onChange={event => setQuery(event.target.value)} maxLength={500} placeholder={translate("搜索条款编号或正文")} className="flex-1 min-w-0 px-3 py-2 rounded-xl bg-bg-darkest border border-border text-sm text-text-primary" />
        <button type="submit" className="px-4 py-2 rounded-xl text-sm text-white" style={{ background: 'var(--brand-gradient)' }}>{translate("搜索")}</button>
      </form>
      {error && <p role="alert" className="motion-feedback mt-3 text-xs text-danger">{error}</p>}
      <div aria-busy={isSearching} className="flex-1 min-h-0 overflow-y-auto mt-4 space-y-2">
        {isSearching && <p role="status" className="motion-feedback py-10 text-center text-xs text-text-muted">{translate("正在搜索当前企业的法规条款…")}</p>}
        {page?.items.map(hit => (
          <article key={`${hit.regulationFileId}:${hit.article.id}`} className="rounded-xl border border-border bg-bg-card/50 p-3">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="text-xs font-semibold text-text-primary truncate">{hit.regulationName}</div>
                <div className="mt-1 text-xs text-accent-primary">{hit.articleNumber}{hit.title ? ` · ${hit.title}` : ''}</div>
              </div>
              <button disabled={openingId === hit.article.id} onClick={() => void openArticle(hit.regulationFileId, hit.article.id)} className="shrink-0 px-2.5 py-1.5 rounded-lg border border-border text-[11px] text-text-secondary hover:bg-bg-hover disabled:opacity-50">
                {openingId === hit.article.id ? translate('打开中…') : translate('打开并定位')}
              </button>
            </div>
            <p className="mt-2 whitespace-pre-wrap break-words text-xs leading-relaxed text-text-secondary line-clamp-4">{hit.content}</p>
          </article>
        ))}
        {page && page.items.length === 0 && <div className="motion-feedback py-12 text-center text-sm text-text-muted">{translate("没有找到匹配条款。")}</div>}
      </div>
      {page && (
        <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3 text-xs text-text-muted">
          <span key={`${page.offset}:${page.total}`} className="motion-number min-w-0 break-words" role="status">{language === 'en' ? `${page.total} results · page ${page.page}` : `共 ${page.total} 条 · 第 ${page.page} 页`}</span>
          <div className="flex gap-2">
            <button onClick={() => void runSearch(submittedQuery, Math.max(0, page.offset - page.limit))} disabled={page.offset === 0} className="px-3 py-1 rounded-lg border border-border disabled:opacity-40">{translate("上一页")}</button>
            <button onClick={() => void runSearch(submittedQuery, page.offset + page.limit)} disabled={!page.hasMore} className="px-3 py-1 rounded-lg border border-border disabled:opacity-40">{translate("下一页")}</button>
          </div>
        </footer>
      )}
    </div>
  );
};

export default DocumentSearchPanel;
