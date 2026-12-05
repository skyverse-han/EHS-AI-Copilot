import { translate } from '@/i18n/translate';
import React, { useEffect, useRef, useState } from 'react';
import { useCompanyStore } from '../../store/companyStore';
import { useDocumentImportStore } from '../../store/documentImportStore';
import type { ImportJob } from '../../contracts/documents';
import DocumentReview from './DocumentReview';
import DocumentSearchPanel from './DocumentSearchPanel';
import RegulationVersionsPanel from './RegulationVersionsPanel';
import { ModalSurface } from '../ui/ModalSurface';
import './documents.css';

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
  const activeCompany = useCompanyStore(state => state.activeCompany);
  const activeCompanyId = activeCompany?.id ?? null;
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
  const [showTaskDetail, setShowTaskDetail] = useState(true);

  useEffect(() => {
    if (activeCompanyId) void loadJobs();
  }, [activeCompanyId, loadJobs]);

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
  const returnToTasks = () => setShowTaskDetail(false);
  const selectTask = (job: ImportJob) => {
    setShowTaskDetail(true);
    if (selectedJob?.id !== job.id || selectedJob.attempt !== job.attempt) void openJob(job.id);
  };

  return (
    <ModalSurface
      show={workspaceOpen}
      onCancel={() => setWorkspaceOpen(false)}
      labelledBy="document-workspace-title"
      backdropClassName="z-[60] p-2 sm:p-4"
      className="document-workspace w-full max-w-[1440px] flex flex-col overflow-hidden rounded-2xl border border-border bg-bg-dark shadow-2xl"
    >
        <header className="document-workspace-header shrink-0 gap-2 px-3 py-2 sm:gap-4 sm:px-5 sm:py-3 border-b border-border bg-bg-card/70">
          <div className="document-workspace-title min-w-0">
            <h1 id="document-workspace-title" className="text-sm font-semibold text-text-heading">{translate("文档导入与法规检索")}</h1>
            <p className="truncate text-[11px] text-text-muted" title={activeCompany?.name}>{activeCompany?.name ? translate(`当前企业 ${activeCompany.name}`) : activeCompanyId ? translate('当前企业') : translate('尚未选择企业')}</p>
          </div>
          <nav className="document-workspace-nav flex p-1 rounded-xl bg-bg-darkest border border-border" aria-label={translate("文档工作区")}>
            <button onClick={() => setTab('tasks')} aria-pressed={tab === 'tasks'} className="document-tab">{translate("导入任务")}</button>
            <button onClick={() => setTab('search')} aria-pressed={tab === 'search'} className="document-tab">{translate("全库搜索")}</button>
            <button onClick={() => setTab('versions')} aria-pressed={tab === 'versions'} className="document-tab">{translate("法规版本")}</button>
          </nav>
          {tab === 'tasks' && (
            <div className="document-workspace-upload">
              <button type="button" disabled={!activeCompanyId} onClick={() => inputRef.current?.click()} className="motion-control px-3 py-2 rounded-xl text-xs font-medium text-white disabled:opacity-50" style={{ background: 'var(--brand-gradient)' }}>{translate("上传 PDF / DOCX")}</button>
              <input ref={inputRef} type="file" multiple accept=".pdf,.docx" onChange={handleFiles} className="hidden" disabled={!activeCompanyId} />
            </div>
          )}
          <button onClick={() => setWorkspaceOpen(false)} aria-label={translate("关闭文档工作区")} className="document-workspace-close h-8 w-8 rounded-lg text-text-muted hover:text-text-primary hover:bg-bg-hover">✕</button>
        </header>

        {tab === 'tasks' && !isReview && error && <div role="alert" className="motion-feedback max-h-20 overflow-auto px-4 py-2 text-xs text-danger border-b border-border bg-danger/5">{error}</div>}

        {tab === 'versions' ? (
          activeCompanyId ? <RegulationVersionsPanel key={activeCompanyId} /> : (
            <p className="p-5 text-sm text-text-muted">{translate("请选择企业后查看法规版本。")}</p>
          )
        ) : tab === 'search' ? <DocumentSearchPanel /> : null}
          <div className="document-task-layout min-h-0 flex-1" data-selected={showTaskDetail && Boolean(selected)} hidden={tab !== 'tasks'}>
            <aside className="document-task-list min-h-0 min-w-0 flex flex-col border-r border-border bg-bg-darkest/35" aria-label={translate("导入任务列表")}>
              <div className="flex items-center justify-between px-4 py-3 border-b border-border">
                <div>
                  <h2 className="text-xs font-semibold text-text-primary">{translate("持久导入任务")}</h2>
                  <p className="text-[10px] text-text-muted mt-0.5">{translate("解析一次只运行一个任务")}</p>
                </div>
                <button onClick={() => void loadJobs()} disabled={isLoading} className="text-[11px] text-accent-primary disabled:opacity-50">{isLoading ? translate('刷新中…') : translate('刷新')}</button>
              </div>
              <div className="flex-1 min-h-0 overflow-y-auto p-2 space-y-2">
                {jobs.map(job => {
                  const active = showTaskDetail && selected?.id === job.id;
                  return (
                    <article key={job.id} className={`rounded-xl border p-3 transition-colors ${active ? 'border-accent-primary/50 bg-accent-primary/5' : 'border-border bg-bg-card/40'}`}>
                      <button onClick={() => selectTask(job)} aria-pressed={active} className="w-full min-w-0 rounded text-left">
                        <div className="flex items-start justify-between gap-2">
                          <span className="min-w-0 flex-1 truncate text-xs font-medium text-text-primary" title={job.fileName}>{job.fileName}</span>
                          <span key={job.status} className={`motion-feedback shrink-0 px-1.5 py-0.5 rounded-md text-[10px] ${statusClasses[job.status]}`}>{translate(statusLabels[job.status])}</span>
                        </div>
                        <div className="mt-2 h-1 rounded-full bg-bg-darkest overflow-hidden" role="progressbar" aria-label={translate(`${job.fileName} 导入进度`)} aria-valuenow={Math.round(job.progress * 100)}>
                          <div className="motion-meter h-full bg-accent-primary" style={{ transform: `scaleX(${job.progress})` }} />
                        </div>
                        <div className="mt-1.5 flex justify-between gap-2 text-[10px] text-text-muted">
                          <span className="truncate">{job.stage || (job.status === 'needs_review' ? translate('等待人工核对') : '')}</span>
                          <span key={Math.round(job.progress * 100)} className="motion-number">{Math.round(job.progress * 100)}%</span>
                        </div>
                      </button>
                      {job.error && <p className="mt-2 text-[10px] text-danger line-clamp-2">{job.error}</p>}
                      <div className="mt-2 flex items-center justify-between text-[10px] text-text-muted">
                        <span>{new Date(job.updatedAt).toLocaleString()}</span>
                        {['pending', 'parsing'].includes(job.status) ? <button onClick={() => void cancelJob(job.id)} className="text-danger hover:underline">{translate("取消")}</button> : null}
                        {['failed', 'cancelled', 'interrupted'].includes(job.status) ? <button onClick={() => void retryJob(job.id)} className="text-accent-primary hover:underline">{translate("重试")}</button> : null}
                        {job.status === 'needs_review' ? <button onClick={() => selectTask(job)} className="text-accent-primary hover:underline">{translate("继续核对")}</button> : null}
                      </div>
                    </article>
                  );
                })}
                {!jobs.length && !isLoading && <div className="motion-feedback px-4 py-10 text-center text-xs text-text-muted">{translate("还没有导入任务。上传法规文件后，解析任务会保存在此处。")}</div>}
              </div>
            </aside>

            <main className="document-task-detail min-w-0 min-h-0">
              {selected && isReview && (
                <div className="h-full" hidden={!showTaskDetail}>
                  <DocumentReview key={`${selected.id}:${selected.attempt}`} job={selected} onBack={returnToTasks} />
                </div>
              )}
              {(!showTaskDetail || !isReview) && (
                <div className="h-full overflow-y-auto flex flex-col p-4 sm:p-8 text-center">
                  {showTaskDetail && selected && <button onClick={returnToTasks} className="self-start px-3 py-1.5 rounded-lg border border-border text-xs text-text-secondary hover:bg-bg-hover">{translate("返回任务")}</button>}
                  <div key={selected?.id || 'empty'} className="motion-content m-auto flex flex-col items-center">
                  {showTaskDetail && selected ? (
                    <>
                      <div key={selected.status} aria-hidden="true" className={`motion-feedback w-12 h-12 rounded-2xl border border-border flex items-center justify-center text-lg ${statusClasses[selected.status]}`}>{selected.status === 'completed' ? '✓' : selected.status === 'failed' ? '!' : selected.status === 'cancelled' ? '×' : '…'}</div>
                      <h2 role="status" className="mt-4 text-sm font-semibold text-text-heading">{isLoadingReview ? translate('正在读取核对稿') : translate(statusLabels[selected.status])}</h2>
                      <p className="mt-2 max-w-lg text-xs text-text-muted break-words">{isLoadingReview ? translate(`正在载入 ${selected.fileName} 的草稿和来源检查点…`) : selected.error || selected.stage || selected.fileName}</p>
                      {selected.status === 'completed' && <p className="mt-2 text-xs text-text-secondary">{translate("法规已加入当前企业法规库。")}</p>}
                    </>
                  ) : (
                    <>
                      <div className="w-14 h-14 rounded-2xl bg-accent-primary/10 border border-accent-primary/20 flex items-center justify-center text-accent-primary text-xl">↥</div>
                      <h2 className="mt-4 text-sm font-semibold text-text-heading">{translate("选择一个任务开始")}</h2>
                      <p className="mt-2 max-w-md text-xs leading-relaxed text-text-muted">{translate("PDF/DOCX 原文先保存到当前企业的隔离存储中，再解析并生成可编辑草稿。只有点击“确认入库”后，法规和条款才会写入正式法规库。")}</p>
                    </>
                  )}
                  </div>
                </div>
              )}
            </main>
          </div>
    </ModalSurface>
  );
};

export default DocumentWorkspace;
