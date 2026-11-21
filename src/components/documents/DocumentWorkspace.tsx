import React, { useEffect, useRef, useState } from 'react';
import { useCompanyStore } from '../../store/companyStore';
import { useDocumentImportStore } from '../../store/documentImportStore';
import type { ImportJob } from '../../contracts/documents';
import DocumentReview from './DocumentReview';
import DocumentSearchPanel from './DocumentSearchPanel';
import RegulationVersionsPanel from './RegulationVersionsPanel';

const statusLabels: Record<ImportJob['status'], string> = {
  pending: '排队中', parsing: '解析中', needs_review: '待核对', committing: '入库中',
  completed: '已入库', failed: '失败', cancelled: '已取消', interrupted: '已中断',
};

const statusClasses: Record<ImportJob['status'], string> = {
  pending: 'text-text-muted bg-bg-hover', parsing: 'text-accent-primary bg-accent-primary/10',
  needs_review: 'text-warning bg-warning/10', committing: 'text-accent-primary bg-accent-primary/10',
  completed: 'text-success bg-success/10', failed: 'text-danger bg-danger/10',
  cancelled: 'text-text-muted bg-bg-hover', interrupted: 'text-warning bg-warning/10',
};

const DocumentWorkspace: React.FC = () => {
  const activeCompanyId = useCompanyStore(state => state.activeCompany?.id || null);
  const jobs = useDocumentImportStore(state => state.jobs);
  const selectedJob = useDocumentImportStore(state => state.selectedJob);
  const workspaceOpen = useDocumentImportStore(state => state.workspaceOpen);
  const isLoading = useDocumentImportStore(state => state.isLoading);
  const error = useDocumentImportStore(state => state.error);
  const setWorkspaceOpen = useDocumentImportStore(state => state.setWorkspaceOpen);
  const loadJobs = useDocumentImportStore(state => state.loadJobs);
  const openJob = useDocumentImportStore(state => state.openJob);
  const cancelJob = useDocumentImportStore(state => state.cancelJob);
  const retryJob = useDocumentImportStore(state => state.retryJob);
  const inputRef = useRef<HTMLInputElement>(null);
  const [tab, setTab] = useState<'tasks' | 'search' | 'versions'>('tasks');

  useEffect(() => {
    if (activeCompanyId) void loadJobs();
  }, [activeCompanyId, loadJobs]);

  if (!workspaceOpen) return null;

  const handleFiles = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files || []);
    if (files.length) await useDocumentImportStore.getState().submitFiles(files);
    if (inputRef.current) inputRef.current.value = '';
  };

  const selectedSummary = jobs.find(job => job.id === selectedJob?.id) || null;
  const selectedDetail = selectedJob && (!selectedSummary || selectedSummary.attempt === selectedJob.attempt)
    ? selectedJob
    : null;
  const latestTaskState = selectedSummary && selectedDetail
    ? selectedSummary.updatedAt > selectedDetail.updatedAt ? selectedSummary : selectedDetail
    : selectedSummary || selectedDetail;
  const selected = latestTaskState && selectedDetail
    ? { ...selectedDetail, ...latestTaskState, draft: selectedDetail.draft, checkpoints: selectedDetail.checkpoints }
    : latestTaskState;
  const isReview = selected?.status === 'needs_review' && selectedDetail !== null;
  const isLoadingReview = selected?.status === 'needs_review' && selectedDetail === null;

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/65 p-4" role="presentation">
      <section role="dialog" aria-modal="true" aria-labelledby="document-workspace-title" className="w-full max-w-[1440px] h-[min(88vh,920px)] min-h-[560px] flex flex-col overflow-hidden rounded-2xl border border-border bg-bg-dark shadow-2xl">
        <header className="flex items-center gap-4 px-5 py-3 border-b border-border bg-bg-card/70">
          <div className="min-w-0 flex-1">
            <h1 id="document-workspace-title" className="text-sm font-semibold text-text-heading">文档导入与法规检索</h1>
            <p className="text-[11px] text-text-muted">{activeCompanyId ? `当前企业 ${activeCompanyId}` : '尚未选择企业'}</p>
          </div>
          <nav className="flex p-1 rounded-xl bg-bg-darkest border border-border" aria-label="文档工作区">
            <button onClick={() => setTab('tasks')} className={`px-3 py-1.5 rounded-lg text-xs ${tab === 'tasks' ? 'bg-bg-hover text-text-primary' : 'text-text-muted'}`}>导入任务</button>
            <button onClick={() => setTab('search')} className={`px-3 py-1.5 rounded-lg text-xs ${tab === 'search' ? 'bg-bg-hover text-text-primary' : 'text-text-muted'}`}>全库搜索</button>
            <button onClick={() => setTab('versions')} aria-pressed={tab === 'versions'} className={`px-3 py-1.5 rounded-lg text-xs ${tab === 'versions' ? 'bg-bg-hover text-text-primary' : 'text-text-muted'}`}>法规版本</button>
          </nav>
          {tab === 'tasks' && (
            <label className="px-3 py-2 rounded-xl text-xs font-medium text-white cursor-pointer" style={{ background: 'var(--brand-gradient)' }}>
              上传 PDF / DOCX
              <input ref={inputRef} type="file" multiple accept=".pdf,.docx" onChange={handleFiles} className="hidden" disabled={!activeCompanyId} />
            </label>
          )}
          <button onClick={() => setWorkspaceOpen(false)} aria-label="关闭文档工作区" className="w-8 h-8 rounded-lg text-text-muted hover:text-text-primary hover:bg-bg-hover">✕</button>
        </header>

        {error && <div role="alert" className="px-5 py-2 text-xs text-danger border-b border-border bg-danger/5">{error}</div>}

        {tab === 'versions' ? (
          activeCompanyId ? <RegulationVersionsPanel key={activeCompanyId} /> : (
            <p className="p-5 text-sm text-text-muted">请选择企业后查看法规版本。</p>
          )
        ) : tab === 'search' ? <DocumentSearchPanel /> : (
          <div className="flex-1 min-h-0 flex">
            <aside className="w-[330px] shrink-0 flex flex-col border-r border-border bg-bg-darkest/35">
              <div className="flex items-center justify-between px-4 py-3 border-b border-border">
                <div>
                  <h2 className="text-xs font-semibold text-text-primary">持久导入任务</h2>
                  <p className="text-[10px] text-text-muted mt-0.5">解析一次只运行一个任务</p>
                </div>
                <button onClick={() => void loadJobs()} disabled={isLoading} className="text-[11px] text-accent-primary disabled:opacity-50">{isLoading ? '刷新中…' : '刷新'}</button>
              </div>
              <div className="flex-1 min-h-0 overflow-y-auto p-2 space-y-2">
                {jobs.map(job => {
                  const active = selected?.id === job.id;
                  return (
                    <article key={job.id} className={`rounded-xl border p-3 ${active ? 'border-accent-primary/50 bg-accent-primary/5' : 'border-border bg-bg-card/40'}`}>
                      <button onClick={() => { setTab('tasks'); void openJob(job.id); }} className="w-full min-w-0 text-left">
                        <div className="flex items-start justify-between gap-2">
                          <span className="min-w-0 flex-1 truncate text-xs font-medium text-text-primary" title={job.fileName}>{job.fileName}</span>
                          <span className={`shrink-0 px-1.5 py-0.5 rounded-md text-[10px] ${statusClasses[job.status]}`}>{statusLabels[job.status]}</span>
                        </div>
                        <div className="mt-2 h-1 rounded-full bg-bg-darkest overflow-hidden"><div className="h-full bg-accent-primary transition-all" style={{ width: `${Math.round(job.progress * 100)}%` }} /></div>
                        <div className="mt-1.5 flex justify-between gap-2 text-[10px] text-text-muted">
                          <span className="truncate">{job.stage || (job.status === 'needs_review' ? '等待人工核对' : '')}</span>
                          <span>{Math.round(job.progress * 100)}%</span>
                        </div>
                      </button>
                      {job.error && <p className="mt-2 text-[10px] text-danger line-clamp-2">{job.error}</p>}
                      <div className="mt-2 flex items-center justify-between text-[10px] text-text-muted">
                        <span>{new Date(job.updatedAt).toLocaleString()}</span>
                        {['pending', 'parsing'].includes(job.status) ? <button onClick={() => void cancelJob(job.id)} className="text-danger hover:underline">取消</button> : null}
                        {['failed', 'cancelled', 'interrupted'].includes(job.status) ? <button onClick={() => void retryJob(job.id)} className="text-accent-primary hover:underline">重试</button> : null}
                        {job.status === 'needs_review' ? <button onClick={() => { setTab('tasks'); void openJob(job.id); }} className="text-accent-primary hover:underline">继续核对</button> : null}
                      </div>
                    </article>
                  );
                })}
                {!jobs.length && !isLoading && <div className="px-4 py-10 text-center text-xs text-text-muted">还没有导入任务。上传法规文件后，解析任务会保存在此处。</div>}
              </div>
            </aside>

            <main className="flex-1 min-w-0 min-h-0">
              {selected && isReview ? <DocumentReview key={`${selected.id}:${selected.attempt}`} job={selected} onBack={() => useDocumentImportStore.setState({ selectedJob: null, original: null, originalReferenceKey: null })} /> : (
                <div className="h-full flex flex-col items-center justify-center p-8 text-center">
                  {selected ? (
                    <>
                      <div className="w-12 h-12 rounded-2xl bg-bg-card border border-border flex items-center justify-center text-accent-primary text-lg">{selected.status === 'completed' ? '✓' : '…'}</div>
                      <h2 className="mt-4 text-sm font-semibold text-text-heading">{isLoadingReview ? '正在读取核对稿' : statusLabels[selected.status]}</h2>
                      <p className="mt-2 max-w-lg text-xs text-text-muted break-words">{isLoadingReview ? `正在载入 ${selected.fileName} 的草稿和来源检查点…` : selected.error || selected.stage || selected.fileName}</p>
                      {selected.status === 'completed' && <p className="mt-2 text-xs text-text-secondary">法规已加入当前企业法规库。</p>}
                    </>
                  ) : (
                    <>
                      <div className="w-14 h-14 rounded-2xl bg-accent-primary/10 border border-accent-primary/20 flex items-center justify-center text-accent-primary text-xl">↥</div>
                      <h2 className="mt-4 text-sm font-semibold text-text-heading">选择一个任务开始</h2>
                      <p className="mt-2 max-w-md text-xs leading-relaxed text-text-muted">PDF/DOCX 原文先保存到当前企业的隔离存储中，再解析并生成可编辑草稿。只有点击“确认入库”后，法规和条款才会写入正式法规库。</p>
                    </>
                  )}
                </div>
              )}
            </main>
          </div>
        )}
      </section>
    </div>
  );
};

export default DocumentWorkspace;
