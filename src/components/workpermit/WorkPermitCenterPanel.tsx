import { translate, translateValue } from '@/i18n/translate';
import React, { useState, useEffect } from 'react';
import { useWorkPermitStore } from '../../store/workPermitStore';
import type { WorkPermit } from '../../types';
import type { WorkPermitAction, WorkPermitStatus } from '../../contracts/workPermits';
import WorkPermitStatusBadge from './WorkPermitStatusBadge';
import PersonnelManager from './PersonnelManager';
import { toast } from '../ui/Toast';
import { useBusinessOperation } from '../ui/useBusinessOperation';

const availableActions: Partial<Record<WorkPermitStatus, WorkPermitAction[]>> = {
  draft: ['cancel'],
  rejected: ['cancel'],
  submitted: ['approve', 'reject', 'cancel'],
  ai_analyzing: ['cancel'],
  ai_completed: ['approve', 'reject', 'cancel'],
  approved: ['start', 'cancel'],
  executing: ['suspend', 'close'],
  suspended: ['resume', 'close'],
};

const actionLabels: Record<WorkPermitAction, string> = {
  submit: '提交审核', approve: '批准', reject: '驳回', start: '开始作业',
  suspend: '暂停', resume: '恢复', close: '完成关闭', cancel: '取消申请',
};

function localDateTime(value: number) {
  if (!Number.isFinite(value)) return '';
  const date = new Date(value);
  return new Date(value - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

const WorkPermitCenterPanel: React.FC = () => {
  const { currentPermit, selection, isDetailLoading, error, loadWorkTypes } = useWorkPermitStore();
  useEffect(() => { void loadWorkTypes(); }, [loadWorkTypes]);

  if (currentPermit) return <PermitEditor key={selection} permit={currentPermit} selection={selection} />;

  return (
    <div className="h-full bg-bg-dark flex flex-col">
      <div className="flex-1 flex items-center justify-center">
        <div className="text-center">
          <div className="w-20 h-20 rounded-2xl bg-bg-card flex items-center justify-center mx-auto mb-4">
            <svg width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.2" className="text-text-muted">
              <path d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2"/>
              <rect x="9" y="3" width="6" height="4" rx="1"/>
            </svg>
          </div>
          <h2 className="text-lg font-semibold text-text-heading mb-2">{translate("危险作业许可管理")}</h2>
          <p role={error ? 'alert' : 'status'} className="motion-feedback text-sm text-text-muted max-w-md mx-auto leading-relaxed" key={error || String(isDetailLoading)}>
            {error || (isDetailLoading ? translate('正在读取作业申请…') : translate('从左侧选择一个作业申请查看详情，或创建新的作业申请。'))}
          </p>
        </div>
      </div>
    </div>
  );
};

function PermitEditor({ permit: currentPermit, selection }: { permit: WorkPermit; selection: number }) {
  const { workTypes, isOperating, updatePermit, transitionPermit } = useWorkPermitStore();
  const operation = useBusinessOperation(() => useWorkPermitStore.getState().selection === selection);
  const { busy, error: localError } = operation;
  const [actor, setActor] = useState('');
  const [note, setNote] = useState('');
  const [isEditing, setIsEditing] = useState(true);
  const [edits, setFormData] = useState<Partial<WorkPermit>>({});
  const [activeSection, setActiveSection] = useState<'basic' | 'personnel' | 'review'>('basic');
  const editable = currentPermit.status === 'draft' || currentPermit.status === 'rejected';
  const editing = editable && isEditing;
  const formData = { ...currentPermit, ...edits };
  const actions = availableActions[currentPermit.status] || [];
  const disabled = busy || isOperating;
  const missingOperator = !actor.trim() || !note.trim();

  const run: typeof operation.run = (action, failureLabel) => {
    if (useWorkPermitStore.getState().isOperating) return Promise.resolve();
    return operation.run(action, failureLabel);
  };

  const handleSave = async (isCurrent: () => boolean) => {
    if (!Number.isFinite(formData.workStartTime) || !Number.isFinite(formData.workEndTime)) {
      throw new Error(translate('请填写完整的计划起止时间'));
    }
    await updatePermit(currentPermit.id, edits);
    if (isCurrent()) setFormData({});
  };

  const transition = async (action: WorkPermitAction, isCurrent: () => boolean) => {
    if (!isCurrent()) return;
    await transitionPermit(currentPermit.id, action, actor, note);
    if (!isCurrent()) return;
    setNote('');
    if (action === 'reject') setIsEditing(true);
  };

  const handleSubmit = async (isCurrent: () => boolean) => {
    await handleSave(isCurrent);
    await transition('submit', isCurrent);
  };

  const handleCancel = () => {
    setFormData({});
    setIsEditing(false);
    operation.clearError();
  };

  return (
    <div className="motion-content h-full min-h-0 overflow-y-auto bg-bg-dark flex flex-col">
      {/* 头部 */}
      <div className="shrink-0 px-4 py-3 sm:px-6 border-b border-border">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
          <div className="flex items-center gap-3">
            <h2 className="text-lg font-semibold text-text-heading">
              {currentPermit.permitNumber}
            </h2>
            <span key={currentPermit.status} className="motion-feedback inline-flex"><WorkPermitStatusBadge status={currentPermit.status} /></span>
          </div>
          <div className="flex items-center gap-2">
            {editable && (
              <>
                {!editing ? (
                  <button
                    disabled={disabled} onClick={() => setIsEditing(true)}
                    className="px-3 py-1.5 text-sm text-text-secondary hover:text-text-primary hover:bg-bg-hover rounded-lg motion-control"
                  >
                    {translate("编辑")}
                  </button>
                ) : (
                  <>
                    <button
                      disabled={disabled} onClick={handleCancel}
                      className="px-3 py-1.5 text-sm text-text-secondary hover:text-text-primary hover:bg-bg-hover rounded-lg motion-control"
                    >
                      {translate("取消")}
                    </button>
                    <button
                      disabled={disabled} onClick={() => run(async isCurrent => {
                        await handleSave(isCurrent);
                        if (isCurrent()) toast(translate('作业申请已保存'), 'success');
                      })}
                      className="px-3 py-1.5 text-sm bg-bg-card text-text-primary hover:bg-bg-hover rounded-lg motion-control"
                    >
                      {translate("保存")}
                    </button>
                  </>
                )}
              </>
            )}
            {editable && (
              <button
                disabled={disabled || missingOperator} onClick={() => run(handleSubmit)}
                className="px-3 py-1.5 text-sm bg-accent-primary text-white hover:bg-accent-primary/90 rounded-lg motion-control disabled:opacity-50"
              >
                <span className="break-words">{translate('提交审核')}</span>
              </button>
            )}
          </div>
        </div>

        {localError && <p role="alert" className="motion-feedback text-danger text-sm">{localError}</p>}
        {busy && <p role="status" className="motion-feedback text-sm text-text-secondary">{translate("正在处理作业申请…")}</p>}
        {actions.length > 0 && (
          <fieldset disabled={disabled} className="flex flex-wrap gap-2 mt-3">
            <input aria-label={translate("操作人")} title={translate("操作人姓名（本机记录）")} placeholder={translate("操作人姓名（本机记录）")} value={actor} onChange={e => setActor(e.target.value)} className="min-w-[12rem] flex-1 basis-48 bg-bg-card p-2 rounded text-text-primary" />
            <input aria-label={translate("操作说明")} title={translate("填写操作说明")} placeholder={translate("填写操作说明")} value={note} onChange={e => setNote(e.target.value)} className="min-w-[12rem] flex-1 basis-48 bg-bg-card p-2 rounded text-text-primary" />
            {actions.map(action => (
              <button key={action} disabled={missingOperator} onClick={() => run(isCurrent => transition(action, isCurrent))} className="motion-control min-h-10 px-3 py-2 rounded bg-bg-card text-text-primary hover:bg-bg-hover disabled:opacity-50">
                <span className="break-words leading-tight">{translate(actionLabels[action])}</span>
              </button>
            ))}
          </fieldset>
        )}
        {/* Section tabs */}
        <div className="flex flex-wrap gap-x-4 gap-y-1 mt-3">
          <button
            aria-pressed={activeSection === 'basic'} disabled={disabled} onClick={() => setActiveSection('basic')}
            className={`text-sm pb-2 border-b-2 motion-control ${
              activeSection === 'basic'
                ? 'text-text-heading border-accent-primary'
                : 'text-text-muted border-transparent hover:text-text-secondary'
            }`}
          >
            <span className="break-words">{translate('基本信息')}</span>
          </button>
          <button
            aria-pressed={activeSection === 'personnel'} disabled={disabled} onClick={() => setActiveSection('personnel')}
            className={`text-sm pb-2 border-b-2 motion-control ${
              activeSection === 'personnel'
                ? 'text-text-heading border-accent-primary'
                : 'text-text-muted border-transparent hover:text-text-secondary'
            }`}
          >
            <span className="break-words">{translate('作业人员')}</span>
          </button>
          <button
            aria-pressed={activeSection === 'review'} disabled={disabled} onClick={() => setActiveSection('review')}
            className={`text-sm pb-2 border-b-2 motion-control ${
              activeSection === 'review'
                ? 'text-text-heading border-accent-primary'
                : 'text-text-muted border-transparent hover:text-text-secondary'
            }`}
          >
            <span className="break-words">{translate('审核信息')}</span>
          </button>
        </div>
      </div>

      {/* 内容区 */}
      <div className="flex-1 shrink-0 px-4 py-3 sm:px-6 [container-type:inline-size]">
        {activeSection === 'basic' && (
          <fieldset disabled={disabled} className="motion-content space-y-6">
            {/* 作业类型 */}
            <div>
              <label className="block text-sm font-medium text-text-heading mb-2">
                {translate('作业类型')}
              </label>
              {editing ? (
                <select
                  value={formData.workTypeId || ''}
                  onChange={e => setFormData(prev => ({ ...prev, workTypeId: e.target.value }))}
                  className="w-full px-3 py-2 bg-bg-darkest border border-border rounded-lg text-text-primary"
                >
                  {workTypes.map(type => (
                    <option key={type.id} value={type.id}>{translateValue(type.name)}</option>
                  ))}
                </select>
              ) : (
                <p className="break-words text-text-primary">{translateValue(currentPermit.workTypeName)}</p>
              )}
            </div>

            {/* 作业时间 */}
            <div className="grid gap-4 [@container(min-width:24rem)]:grid-cols-2">
              <div>
                <label className="block text-sm font-medium text-text-heading mb-2">
                  {translate('开始时间')}
                </label>
                {editing ? (
                  <input
                    type="datetime-local"
                    aria-label={translate("开始时间")}
                    value={localDateTime(formData.workStartTime)}
                    onChange={e => setFormData(prev => ({ ...prev, workStartTime: new Date(e.target.value).getTime() }))}
                    className="w-full px-3 py-2 bg-bg-darkest border border-border rounded-lg text-text-primary"
                  />
                ) : (
                  <p className="text-text-primary">
                    {new Date(currentPermit.workStartTime).toLocaleString()}
                  </p>
                )}
              </div>
              <div>
                <label className="block text-sm font-medium text-text-heading mb-2">
                  {translate('结束时间')}
                </label>
                {editing ? (
                  <input
                    type="datetime-local"
                    aria-label={translate("结束时间")}
                    value={localDateTime(formData.workEndTime)}
                    onChange={e => setFormData(prev => ({ ...prev, workEndTime: new Date(e.target.value).getTime() }))}
                    className="w-full px-3 py-2 bg-bg-darkest border border-border rounded-lg text-text-primary"
                  />
                ) : (
                  <p className="text-text-primary">
                    {new Date(currentPermit.workEndTime).toLocaleString()}
                  </p>
                )}
              </div>
            </div>

            {/* 作业地点 */}
            <div>
              <label className="block text-sm font-medium text-text-heading mb-2">
                {translate('作业地点')}
              </label>
              {editing ? (
                <input
                  type="text"
                  value={formData.workLocation || ''}
                  onChange={e => setFormData(prev => ({ ...prev, workLocation: e.target.value }))}
                  placeholder={translate("请输入作业地点")}
                  className="w-full px-3 py-2 bg-bg-darkest border border-border rounded-lg text-text-primary"
                />
              ) : (
                <p className="break-words text-text-primary">{translateValue(currentPermit.workLocation || '-')}</p>
              )}
            </div>

            {/* 作业内容 */}
            <div>
              <label className="block text-sm font-medium text-text-heading mb-2">
                {translate('作业内容')}
              </label>
              {editing ? (
                <textarea
                  value={formData.workContent || ''}
                  onChange={e => setFormData(prev => ({ ...prev, workContent: e.target.value }))}
                  placeholder={translate("请详细描述作业内容")}
                  rows={4}
                  className="w-full px-3 py-2 bg-bg-darkest border border-border rounded-lg text-text-primary"
                />
              ) : (
                <p className="break-words text-text-primary whitespace-pre-wrap">{translateValue(currentPermit.workContent || '-')}</p>
              )}
            </div>

            {/* 申请人信息 */}
            <div className="grid gap-4 [@container(min-width:27rem)]:grid-cols-3">
              <div>
                <label className="block text-sm font-medium text-text-heading mb-2">
                  {translate('申请人')}
                </label>
                {editing ? (
                  <input
                    type="text"
                    value={formData.applicantName || ''}
                    onChange={e => setFormData(prev => ({ ...prev, applicantName: e.target.value }))}
                    placeholder={translate("姓名")}
                    className="w-full px-3 py-2 bg-bg-darkest border border-border rounded-lg text-text-primary"
                  />
                ) : (
                  <p className="break-words text-text-primary">{translateValue(currentPermit.applicantName)}</p>
                )}
              </div>
              <div>
                <label className="block text-sm font-medium text-text-heading mb-2">
                  {translate('部门')}
                </label>
                {editing ? (
                  <input
                    type="text"
                    value={formData.applicantDepartment || ''}
                    onChange={e => setFormData(prev => ({ ...prev, applicantDepartment: e.target.value }))}
                    placeholder={translate("部门")}
                    className="w-full px-3 py-2 bg-bg-darkest border border-border rounded-lg text-text-primary"
                  />
                ) : (
                  <p className="break-words text-text-primary">{translateValue(currentPermit.applicantDepartment || '-')}</p>
                )}
              </div>
              <div>
                <label className="block text-sm font-medium text-text-heading mb-2">
                  {translate('联系电话')}
                </label>
                {editing ? (
                  <input
                    type="text"
                    value={formData.applicantPhone || ''}
                    onChange={e => setFormData(prev => ({ ...prev, applicantPhone: e.target.value }))}
                    placeholder={translate("电话")}
                    className="w-full px-3 py-2 bg-bg-darkest border border-border rounded-lg text-text-primary"
                  />
                ) : (
                  <p className="text-text-primary">{currentPermit.applicantPhone || '-'}</p>
                )}
              </div>
            </div>
          </fieldset>
        )}

        {activeSection === 'personnel' && (
          <div className="motion-content">
            <PersonnelManager key={String(editable)} permitId={currentPermit.id} selection={selection} isEditing={editable} disabled={disabled} />
          </div>
        )}

        {activeSection === 'review' && (
          <div className="motion-content space-y-4">
            <h3 className="text-text-heading">{translate("操作历史")}</h3>
            {currentPermit.events?.length ? currentPermit.events.map(event => (
              <div key={event.id} className="p-3 bg-bg-card rounded text-sm text-text-secondary">
                <p>{event.actor} · {event.action === 'roster' ? '更新人员与资质' : actionLabels[event.action]} · {new Date(event.createdAt).toLocaleString()}</p>
                <p className="flex items-center gap-2 my-1">
                  <WorkPermitStatusBadge status={event.fromStatus} />
                  <span>→</span>
                  <WorkPermitStatusBadge status={event.toStatus} />
                </p>
                <p>{event.note}</p>
                {event.qualificationSnapshot && (
                  <p className="text-xs text-text-muted mt-1">
                    录入资质通过，覆盖 {new Date(event.qualificationSnapshot.workStartTime).toLocaleString()} {translate("至")} {new Date(event.qualificationSnapshot.workEndTime).toLocaleString()}
                  </p>
                )}
              </div>
            )) : <p className="text-text-muted">{translate("暂无流转记录")}</p>}
            {currentPermit.reviewStatus ? (
              <>
                <div className="p-4 bg-bg-card rounded-xl">
                  <div className="flex items-center gap-2 mb-2">
                    <span className={`w-3 h-3 rounded-full ${
                      currentPermit.reviewStatus === 'approved' ? 'bg-green-500' : 'bg-red-500'
                    }`} />
                    <span className="font-medium text-text-heading">
                      {currentPermit.reviewStatus === 'approved' ? '已批准' : '已驳回'}
                    </span>
                  </div>
                  {currentPermit.reviewerName && (
                    <p className="text-sm text-text-muted">
                      审核人：{currentPermit.reviewerName}
                    </p>
                  )}
                  {currentPermit.reviewTime && (
                    <p className="text-sm text-text-muted">
                      审核时间：{new Date(currentPermit.reviewTime).toLocaleString()}
                    </p>
                  )}
                  {currentPermit.reviewComments && (
                    <div className="mt-3 p-3 bg-bg-darkest rounded-lg">
                      <p className="text-sm text-text-secondary">{currentPermit.reviewComments}</p>
                    </div>
                  )}
                </div>
              </>
            ) : !currentPermit.events?.length && (
              <div className="flex flex-col items-center justify-center py-12 text-center">
                <div className="w-16 h-16 rounded-2xl bg-bg-card flex items-center justify-center mb-4">
                  <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" className="text-text-muted">
                    <path d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z"/>
                  </svg>
                </div>
                <h3 className="text-sm font-medium text-text-heading mb-1">{translate("暂无审核信息")}</h3>
                <p className="text-xs text-text-muted">
                  {currentPermit.status === 'draft' ? '请先提交作业申请' : '此申请没有已记录的审核信息'}
                </p>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};

export default WorkPermitCenterPanel;
