import { translate } from '@/i18n/translate';
import { useRegulationStore } from '../store/regulationStore';
import React, { useState, useCallback, useMemo, useRef, useEffect } from 'react';
import { useGraphStore, MatchedArticle } from '../store/graphStore';
import { captureCompanySession, isCompanySessionCurrent } from '../renderer/api/companySession';
import { useLocaleStore } from '../store/localeStore';
import { useUIStore } from '../store/uiStore';
import { Presence } from './ui/Presence';

function highlightSnippet(content: string, kws: string[]) {
  const snippet = content.length > 120 ? content.substring(0, 120) + '...' : content;
  const parts: React.ReactNode[] = [];
  let remaining = snippet;
  let key = 0;

  while (remaining.length > 0) {
    let earliest = -1;
    let matchedKw = '';
    for (const kw of kws) {
      const idx = remaining.indexOf(kw);
      if (idx >= 0 && (earliest < 0 || idx < earliest)) {
        earliest = idx;
        matchedKw = kw;
      }
    }
    if (earliest < 0) {
      parts.push(<span key={key++}>{remaining}</span>);
      break;
    }
    if (earliest > 0) parts.push(<span key={key++}>{remaining.substring(0, earliest)}</span>);
    parts.push(<span key={key++} className="text-warning font-medium bg-warning/10 rounded px-0.5">{matchedKw}</span>);
    remaining = remaining.substring(earliest + matchedKw.length);
  }
  return parts;
}

const RightPanel: React.FC = () => {
  const currentArticleId = useGraphStore(s => s.currentArticleId);
  const detectedKeywords = useGraphStore(s => s.detectedKeywords);
  const matchedArticles = useGraphStore(s => s.matchedArticles);
  const isSearching = useGraphStore(s => s.isSearching);
  const searchError = useGraphStore(s => s.searchError);
  const keywords = useGraphStore(s => s.keywords);
  const addKeyword = useGraphStore(s => s.addKeyword);
  const removeKeyword = useGraphStore(s => s.removeKeyword);
  const editKeyword = useGraphStore(s => s.editKeyword);
  const resetKeywords = useGraphStore(s => s.resetKeywords);
  const setScrollToArticleId = useGraphStore(s => s.setScrollToArticleId);
  const openTab = useUIStore(s => s.openTab);

  const [showKeywordMgr, setShowKeywordMgr] = useState(false);
  const [newKeyword, setNewKeyword] = useState('');
  const [editingKeyword, setEditingKeyword] = useState<string | null>(null);
  const [editText, setEditText] = useState('');
  const [activeFilter, setActiveFilter] = useState<string | null>(null);
  const effectiveFilter = activeFilter && detectedKeywords.includes(activeFilter) ? activeFilter : null;

  const navigationRequest = useRef(0);
  useEffect(() => {
    const invalidate = () => { navigationRequest.current += 1; };
    const unsubs = [
      useUIStore.subscribe((s, p) => { if (s.activeTabId !== p.activeTabId || s.activeModule !== p.activeModule) invalidate(); }),
      useRegulationStore.subscribe((s, p) => { if (s.currentFile?.id !== p.currentFile?.id) invalidate(); }),
      useGraphStore.subscribe((s, p) => { if (s.currentArticleId !== p.currentArticleId) invalidate(); }),
    ];
    return () => { invalidate(); unsubs.forEach(unsub => unsub()); };
  }, []);
  const handleArticleClick = useCallback(async (item: MatchedArticle) => {
    const request = ++navigationRequest.current;
    const session = captureCompanySession();
    const context = { file: useRegulationStore.getState().currentFile?.id, tab: useUIStore.getState().activeTabId, article: useGraphStore.getState().currentArticleId };
    await useRegulationStore.getState().loadArticles(item.article.regulationFileId);
    if (!isCompanySessionCurrent(session) || request !== navigationRequest.current
      || context.file !== useRegulationStore.getState().currentFile?.id
      || context.tab !== useUIStore.getState().activeTabId
      || context.article !== useGraphStore.getState().currentArticleId) return;
    const store = useRegulationStore.getState();
    const file = store.regulationFiles.find(f => f.id === item.article.regulationFileId);
    if (!file || !store.articlesMap[item.article.regulationFileId]?.some(a => a.id === item.article.id)) return;
    // 校验完成后才同步导航，自身更新不会中断后续动作。
    store.setCurrentFile(file);
    openTab(item.article.regulationFileId, item.regulationName);
    setScrollToArticleId(item.article.id);
  }, [openTab, setScrollToArticleId]);

  const filtered = useMemo(
    () => effectiveFilter ? matchedArticles.filter(a => a.matchedKeywords.includes(effectiveFilter)) : matchedArticles,
    [matchedArticles, effectiveFilter]
  );

  const regulationGroups = useMemo(() => {
    const groups = new Map<string, MatchedArticle[]>();
    for (const item of filtered) {
      const key = item.article.regulationFileId;
      let group = groups.get(key);
      if (!group) { group = []; groups.set(key, group); }
      group.push(item);
    }
    return groups;
  }, [filtered]);

  const keywordCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of matchedArticles) {
      for (const kw of item.matchedKeywords) {
        counts.set(kw, (counts.get(kw) || 0) + 1);
      }
    }
    return counts;
  }, [matchedArticles]);

  return (
    <div className="h-full bg-bg-medium flex flex-col relative">
      {/* Header */}
      <div className="p-4 border-b border-border flex-shrink-0">
        <div className="flex items-center justify-between mb-2">
          <h2 className="text-sm font-semibold text-text-heading">{translate("法条引力")}</h2>
          <button
            onClick={() => setShowKeywordMgr(!showKeywordMgr)}
            aria-expanded={showKeywordMgr}
            className={`px-2 py-1 text-xs border rounded-lg transition-colors ${showKeywordMgr ? 'bg-bg-active border-accent-primary text-accent-primary' : 'text-text-muted hover:text-text-primary border-border hover:bg-bg-hover'}`}
            title={translate("管理引力关键词")}
          >
            {translate("关键词设置")}
          </button>
        </div>
        <p role="status" className="motion-number text-[11px] text-text-muted">
          {searchError ? translate(`检索失败：${searchError}`) : isSearching ? translate('正在检索当前企业全库…') : currentArticleId
            ? (useLocaleStore.getState().language === 'en'
              ? `Detected ${detectedKeywords.length} keywords and found ${matchedArticles.length} related articles`
              : `已检测到 ${detectedKeywords.length} 个引力关键词，找到 ${matchedArticles.length} 条关联条款`)
            : translate('展开任意条款后自动检测关键词并检索关联条款')}
        </p>
      </div>

      {currentArticleId && <p className="px-4 py-1 text-[10px] text-text-muted">{translate("全库关联：最多8个关键词，每词200条，展示前100条。")}</p>}
      {/* Keyword management panel */}
      <Presence show={showKeywordMgr} className="border-b border-border bg-bg-darkest p-3 flex-shrink-0">
          <div className="flex items-center justify-between mb-2">
            <p className="text-[11px] text-text-muted">{translate("共")} {keywords.length} {translate("个引力关键词")}</p>
            <button onClick={resetKeywords} className="text-[10px] text-text-muted hover:text-accent-primary transition-colors">{translate("恢复默认")}</button>
          </div>
          <div className="space-y-0.5 max-h-[min(200px,26vh)] overflow-y-auto mb-3">
            {keywords.map(kw => (
              <div key={kw} className="flex items-center gap-1.5 px-2 py-1.5 rounded-lg hover:bg-bg-hover/50 transition-colors group">
                {editingKeyword === kw ? (
                  <>
                    <input
                      type="text" value={editText}
                      onChange={e => setEditText(e.target.value)}
                      onKeyDown={e => {
                        if (e.key === 'Enter' && editText.trim()) { editKeyword(kw, editText); setEditingKeyword(null); }
                        if (e.key === 'Escape') setEditingKeyword(null);
                      }}
                      autoFocus
                      className="min-w-0 flex-1 px-2 py-0.5 bg-bg-dark border border-accent-primary/50 rounded text-[11px] text-text-primary focus:outline-none"
                    />
                    <button onClick={() => { if (editText.trim()) { editKeyword(kw, editText); setEditingKeyword(null); } }} className="text-[10px] text-accent-primary hover:underline">{translate("确认")}</button>
                    <button onClick={() => setEditingKeyword(null)} className="text-[10px] text-text-muted hover:text-text-primary">{translate("取消")}</button>
                  </>
                ) : (
                  <>
                    <span className="text-[11px] flex-1 text-text-primary">{kw}</span>
                    <button onClick={() => { setEditingKeyword(kw); setEditText(kw); }} className="motion-control size-7 rounded text-text-muted hover:bg-bg-hover hover:text-accent-primary text-[11px]" aria-label={translate(`编辑关键词 ${kw}`)}>✎</button>
                    <button onClick={() => removeKeyword(kw)} className="motion-control size-7 rounded text-danger hover:bg-danger/10 text-[11px]" aria-label={translate(`删除关键词 ${kw}`)}>✕</button>
                  </>
                )}
              </div>
            ))}
            {keywords.length === 0 && <p className="text-[11px] text-text-muted text-center py-2">{translate("暂无关键词")}</p>}
          </div>
          <div className="flex gap-1.5">
            <input type="text" value={newKeyword} onChange={e => setNewKeyword(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter' && newKeyword.trim()) { addKeyword(newKeyword); setNewKeyword(''); } }}
              placeholder={translate("输入新关键词...")}
              className="min-w-0 flex-1 px-3 py-1.5 bg-bg-dark border border-border rounded-lg text-[11px] text-text-primary placeholder-text-muted focus:outline-none focus:border-accent-primary/50"
            />
            <button onClick={() => { if (newKeyword.trim()) { addKeyword(newKeyword); setNewKeyword(''); } }}
              className="px-3 py-1.5 bg-bg-card border border-border text-text-secondary rounded-lg text-[11px] hover:bg-bg-hover hover:text-text-primary transition-colors"
            >{translate("添加")}</button>
          </div>
      </Presence>

      {/* Detected keywords bar */}
      {detectedKeywords.length > 0 && (
        <div className="px-4 py-2.5 border-b border-border flex-shrink-0">
          <p className="text-[10px] text-text-muted mb-1.5">{translate("当前条款检测到的关键词")}</p>
          <div className="flex flex-wrap gap-1.5">
            <button
              onClick={() => setActiveFilter(null)}
              aria-pressed={effectiveFilter === null}
              className={`motion-control px-2 py-0.5 rounded-full text-[10px] font-medium border ${
                effectiveFilter === null ? 'bg-accent-primary/20 border-accent-primary text-accent-primary' : 'border-border text-text-muted hover:text-text-secondary'
              }`}
            >{translate("全部 (")}<span className="motion-number">{matchedArticles.length}</span>)</button>
            {detectedKeywords.map(kw => (
              <button key={kw} onClick={() => setActiveFilter(effectiveFilter === kw ? null : kw)} aria-pressed={effectiveFilter === kw}
                className={`motion-control px-2 py-0.5 rounded-full text-[10px] font-medium border ${
                  effectiveFilter === kw ? 'bg-warning/20 border-warning text-warning' : 'border-border text-text-muted hover:text-text-secondary'
                }`}
              >{kw} ({keywordCounts.get(kw) || 0})</button>
            ))}
          </div>
        </div>
      )}

      {/* Results list */}
      <div className="min-h-0 flex-1 overflow-y-auto">
        {!currentArticleId ? (
          <div className="motion-content h-full flex items-center justify-center">
            <div className="text-center text-text-muted px-6">
              <svg className="w-12 h-12 mx-auto mb-3 opacity-30" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.2">
                <circle cx="11" cy="11" r="8" /><line x1="21" y1="21" x2="16.65" y2="16.65" />
              </svg>
              <p className="text-sm mb-1">{translate("法条引力")}</p>
              <p className="text-xs">{translate("在中间面板展开任意条款，")}<br />{translate("自动检测关键词并检索关联条款")}</p>
            </div>
          </div>
        ) : searchError || isSearching ? (
          <div className="motion-feedback p-6 text-xs text-text-muted">{searchError ? translate(`检索失败：${searchError}`) : translate('正在检索当前企业全库…')}</div>
        ) : matchedArticles.length === 0 ? (
          <div className="motion-feedback h-full flex items-center justify-center">
            <div className="text-center text-text-muted px-6">
              <p className="text-sm mb-1">{translate("未找到关联条款")}</p>
              <p className="text-xs">{translate("当前条款中没有匹配到引力关键词，")}<br />{translate("或数据库中无其他条款包含相同关键词")}</p>
            </div>
          </div>
        ) : (
          <div key={currentArticleId} className="motion-content p-3 space-y-3">
            {Array.from(regulationGroups.entries()).map(([regId, items]) => (
              <div key={regId} className="bg-bg-card rounded-xl border border-border overflow-hidden">
                <div className="px-3 py-2 bg-bg-darkest/50 border-b border-border">
                  <div className="flex items-center gap-2">
                    <svg className="w-3.5 h-3.5 text-accent-purple flex-shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                      <path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z" /><polyline points="14,2 14,8 20,8" />
                    </svg>
                    <span className="text-xs font-medium text-text-heading truncate">{items[0].regulationName}</span>
                    <span className="text-[10px] text-text-muted ml-auto flex-shrink-0">{items.length} {translate("条")}</span>
                  </div>
                </div>
                {items.map(item => (
                  <div key={item.article.id} className="relative">
                    <button type="button"
                      onClick={() => handleArticleClick(item)}
                      className="w-full px-3 py-2.5 text-left transition-colors border-b border-border/50 last:border-b-0 hover:bg-bg-hover/60"
                      title={`${item.regulationName} · ${item.article.articleNumber}`}
                    >
                      <div className="flex items-start gap-2">
                        <span className="text-[11px] text-accent-blue font-medium flex-shrink-0 mt-0.5">{item.article.articleNumber}</span>
                        <div className="flex-1 min-w-0">
                          <p className="text-[11px] text-text-primary leading-relaxed">
                            {highlightSnippet(item.article.content, item.matchedKeywords)}
                          </p>
                          <div className="flex flex-wrap gap-1 mt-1.5">
                            {item.matchedKeywords.map(kw => (
                              <span key={kw} className="px-1.5 py-0.5 rounded text-[9px] font-medium bg-warning/10 text-warning border border-warning/20">{kw}</span>
                            ))}
                          </div>
                        </div>
                      </div>
                    </button>
                  </div>
                ))}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Status bar */}
      <div className="px-4 py-1.5 border-t border-border text-[11px] text-text-muted flex justify-between flex-shrink-0">
        <span>{translate("关键词:")} {keywords.length}</span>
        <span>{currentArticleId ? translate(`关联: ${matchedArticles.length} 条`) : translate('等待选择条款')}</span>
      </div>
    </div>
  );
};

export default RightPanel;
