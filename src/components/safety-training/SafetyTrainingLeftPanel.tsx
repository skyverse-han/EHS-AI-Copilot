import { translate } from '@/i18n/translate';
import React, { useEffect, useCallback, useState, useSyncExternalStore } from 'react';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { useSafetyTrainingStore } from '../../store/safetyTrainingStore';
import { useUIStore } from '../../store/uiStore';
import { TrainingJob } from '../../types';
import ModuleSwitcher from '../ModuleSwitcher';
import { captureCompanySession, getSessionEpoch, isCompanySessionCurrent, subscribeCompanySession } from '../../renderer/api/companySession';
import type { SessionToken } from '../../renderer/api/companySession';
import { useBusinessOperation } from '../ui/useBusinessOperation';

const STATUS_LABELS: Record<string, { label: string; color: string }> = {
  pending: { label: '待执行', color: 'text-text-muted' },
  running: { label: '执行中', color: 'text-accent-blue' },
  paused: { label: '待确认', color: 'text-warning' },
  completed: { label: '已完成', color: 'text-success' },
  failed: { label: '失败', color: 'text-danger' },
};

const AUDIENCE_LABELS: Record<string, string> = {
  new_employee: '新员工',
  operator: '操作工',
  manager: '管理层',
};

const SafetyTrainingLeftPanel: React.FC = () => {
  const jobs = useSafetyTrainingStore(s => s.jobs);
  const currentJob = useSafetyTrainingStore(s => s.currentJob);
  const isLoading = useSafetyTrainingStore(s => s.isLoading);
  const loadJobs = useSafetyTrainingStore(s => s.loadJobs);
  const loadJob = useSafetyTrainingStore(s => s.loadJob);
  const deleteJob = useSafetyTrainingStore(s => s.deleteJob);
  const setShowSettings = useUIStore(s => s.setShowSettings);
  const epoch = useSyncExternalStore(subscribeCompanySession, getSessionEpoch);
  const operation = useBusinessOperation();
  const [deleteTarget, setDeleteTarget] = useState<{ id: string; topic: string; session: SessionToken }>();
  const activeDeleteTarget = deleteTarget && isCompanySessionCurrent(deleteTarget.session) ? deleteTarget : undefined;

  useEffect(() => {
    setDeleteTarget(undefined);
    void loadJobs();
  }, [loadJobs, epoch]);

  const handleDelete = () => {
    if (!activeDeleteTarget || !isCompanySessionCurrent(activeDeleteTarget.session) || operation.busy || useSafetyTrainingStore.getState().isLoading) return;
    setDeleteTarget(undefined);
    void operation.run(async isCurrent => {
      await deleteJob(activeDeleteTarget.id);
      if (!isCurrent()) return;
      const error = useSafetyTrainingStore.getState().error;
      if (error) throw new Error(error);
    }, translate('删除失败'));
  };

  const handleSelectJob = useCallback((job: TrainingJob) => {
    loadJob(job.id);
  }, [loadJob]);

  const handleNewJob = useCallback(() => {
    useSafetyTrainingStore.getState().setPrefill();
  }, []);

  const formatDate = (ts: number) => {
    try {
      return new Date(ts).toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
    } catch {
      return String(ts);
    }
  };

  return (
    <div className="h-full bg-bg-darkest flex flex-col select-none">
      {/* Brand header */}
      <div className="px-4 pt-4 pb-3">
        <div className="flex items-center justify-between mb-4">
          <ModuleSwitcher />
          <button
            onClick={() => setShowSettings(true)}
            className="w-7 h-7 flex items-center justify-center rounded-lg text-text-muted hover:text-text-primary hover:bg-bg-hover motion-control"
            title={translate("设置")}
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <circle cx="12" cy="12" r="3"/><path d="M12 1v2M12 21v2M4.22 4.22l1.42 1.42M18.36 18.36l1.42 1.42M1 12h2M21 12h2M4.22 19.78l1.42-1.42M18.36 5.64l1.42-1.42"/>
            </svg>
          </button>
        </div>

        {/* 新建按钮 */}
        <div className="flex items-center justify-between gap-2 mb-1">
          <h2 className="text-sm font-semibold text-text-heading">{translate("安全培训管理")}</h2>
          <button
            onClick={handleNewJob}
            className="min-h-9 px-2.5 py-1 text-xs bg-accent-primary/10 text-accent-primary rounded-lg hover:bg-accent-primary/20 motion-control flex items-center gap-1"
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
              <line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>
            </svg>
            {translate("新建")}
          </button>
        </div>
        <p className="text-[11px] text-text-muted">{translate("AI 驱动的培训内容生成器")}</p>
      </div>

      {/* 任务列表 */}
      {operation.error && <p role="alert" className="motion-feedback px-4 pb-2 text-xs text-danger">{operation.error}</p>}
      <div className="flex-1 overflow-y-auto">
        {isLoading && jobs.length === 0 ? (
          <div className="flex items-center justify-center h-32">
            <div role="status" className="motion-feedback text-text-muted text-xs">{translate("加载中...")}</div>
          </div>
        ) : jobs.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-32 px-4">
            <svg className="w-10 h-10 mb-2 opacity-30" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.2">
              <path d="M22 10l-10-5L2 10l10 5 10-5z"/><path d="M6 12v5c3 3 9 3 12 0v-5"/>
            </svg>
            <p className="text-xs text-text-muted text-center">{translate("暂无培训任务")}</p>
            <p className="mx-auto max-w-[12rem] break-words text-center text-[10px] leading-snug text-text-muted mt-1">{translate('点击上方「新建」开始')}</p>
          </div>
        ) : (
          <div className="p-2 space-y-1">
            {jobs.map(job => {
              const status = STATUS_LABELS[job.status] || STATUS_LABELS.pending;
              const isActive = currentJob?.id === job.id;
              return (
                <div
                  key={job.id}
                  className={`flex items-start gap-1 rounded-lg motion-control ${
                    isActive
                      ? 'bg-accent-primary/10 border border-accent-primary/30'
                      : 'hover:bg-bg-hover border border-transparent'
                  }`}
                >
                  <button type="button" aria-pressed={isActive} aria-label={job.input.topic}
                    className="motion-control min-w-0 flex-1 px-3 py-2.5 text-left rounded-lg" onClick={() => handleSelectJob(job)}>
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex-1 min-w-0">
                      <p className="text-xs font-medium text-text-heading truncate">{job.input.topic}</p>
                      <div className="flex items-center gap-2 mt-1">
                        <span className="text-[10px] text-text-muted">
                          {AUDIENCE_LABELS[job.input.audience] || job.input.audience}
                        </span>
                        <span className="text-[10px] text-text-muted">{job.input.duration}{translate("分钟")}</span>
                      </div>
                    </div>
                    <div className="flex items-center gap-1">
                      <span className={`text-[10px] font-medium ${status.color}`}>{status.label}</span>
                    </div>
                  </div>
                  <div className="flex items-center justify-between mt-1.5">
                    <span className="text-[10px] text-text-muted">{formatDate(job.createdAt)}</span>
                    <span className="text-[10px] text-text-muted">{translate("阶段")} {job.stage}/5</span>
                  </div>
                  </button>
                  <button type="button"
                    disabled={isLoading || operation.busy}
                    onClick={() => setDeleteTarget({ id: job.id, topic: job.input.topic, session: captureCompanySession() })}
                    className="motion-control min-h-9 min-w-9 flex items-center justify-center rounded text-text-muted hover:text-danger hover:bg-danger/10"
                    aria-label={translate(`删除培训任务：${job.input.topic}`)} title={translate("删除")}
                  >
                    <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                      <line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>
                    </svg>
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <ConfirmDialog open={!!activeDeleteTarget} title={translate("删除培训任务")} message={translate(`确定删除培训任务“${activeDeleteTarget?.topic ?? ''}”？`)} confirmText={translate('删除')}
        onCancel={() => setDeleteTarget(undefined)} onConfirm={handleDelete} />

      {/* 底部状态栏 */}
      <div className="px-4 py-2 border-t border-border flex-shrink-0">
        <div className="flex items-center justify-between text-[10px] text-text-muted motion-number">
          <span>{translate("共")} {jobs.length} {translate("个任务")}</span>
          <span>{jobs.filter(j => j.status === 'completed').length} {translate("个已完成")}</span>
        </div>
      </div>
    </div>
  );
};

export default SafetyTrainingLeftPanel;
