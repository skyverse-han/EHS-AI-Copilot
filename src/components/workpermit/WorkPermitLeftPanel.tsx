import { translate, translateValue } from '@/i18n/translate';
import React, { useState, useEffect, useCallback } from 'react';
import { useWorkPermitStore } from '../../store/workPermitStore';
import { useUIStore } from '../../store/uiStore';
import { useCompanyStore } from '../../store/companyStore';
import ModuleSwitcher from '../ModuleSwitcher';
import WorkPermitStatusBadge from './WorkPermitStatusBadge';
import { WorkPermit } from '../../types';
import { captureCompanySession, getCurrentCompanySession, isCompanySessionCurrent } from '../../renderer/api/companySession';

const WorkPermitLeftPanel: React.FC = () => {
  const {
    permits,
    currentPermit,
    workTypes,
    filters,
    isLoading,
    error,
    loadPermits,
    loadWorkTypes,
    loadPermitById,
    isCreating,
    setFilters,
    createPermit,
    clearError,
  } = useWorkPermitStore();
  const setShowSettings = useUIStore(s => s.setShowSettings);
  const activeCompany = useCompanyStore(s => s.activeCompany);
  const session = getCurrentCompanySession();
  const [activeTab, setActiveTab] = useState<'list' | 'types'>('list');
  const [createError, setCreateError] = useState<string | null>(null);

  useEffect(() => {
    setCreateError(null);
    loadPermits();
    loadWorkTypes();
  }, [activeCompany?.id, session.revision, loadPermits, loadWorkTypes]);

  const handleFilterChange = (key: string, value: string) => {
    setFilters({ [key]: value || undefined });
    loadPermits({ ...filters, [key]: value || undefined });
  };

  const handleCreateNew = useCallback(async () => {
    setCreateError(null);
    if (!session.companyId) {
      setCreateError(translate('无法获取公司信息，请先完成公司设置'));
      return;
    }

    const token = captureCompanySession();
    const now = Date.now();
    try {
      await createPermit({
        workTypeId: workTypes[0]?.id || 'wt-hot-work',
        workLocation: '',
        workStartTime: now,
        workEndTime: now + 8 * 60 * 60 * 1000,
        workContent: '',
        applicantName: '',
        companyId: session.companyId,
      });
    } catch (error) {
      if (isCompanySessionCurrent(token)) setCreateError(error.message || translate('创建作业申请失败'));
    }
  }, [session.companyId, workTypes, createPermit]);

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

        {/* Tab switcher */}
        <div className="flex bg-bg-dark rounded-xl p-0.5 mb-3">
          <button
            aria-pressed={activeTab === 'list'}
            onClick={() => setActiveTab('list')}
            className={`flex-1 px-3 py-1.5 rounded-lg text-xs font-medium motion-control ${
              activeTab === 'list'
                ? 'bg-bg-card text-text-heading shadow-sm'
                : 'text-text-muted hover:text-text-secondary'
            }`}
          >
            {translate("作业申请")}
          </button>
          <button
            aria-pressed={activeTab === 'types'}
            onClick={() => setActiveTab('types')}
            className={`flex-1 px-3 py-1.5 rounded-lg text-xs font-medium motion-control ${
              activeTab === 'types'
                ? 'bg-bg-card text-text-heading shadow-sm'
                : 'text-text-muted hover:text-text-secondary'
            }`}
          >
            {translate("作业类型")}
          </button>
        </div>

        {/* 筛选器 */}
        {activeTab === 'list' && (
          <div className="motion-content space-y-2 mb-3">
            <select
              aria-label={translate("作业申请状态")}
              value={filters.status || ''}
              onChange={e => handleFilterChange('status', e.target.value)}
              className="w-full px-3 py-1.5 bg-bg-dark border border-border rounded-lg text-text-primary text-xs"
            >
              <option value="">{translate("全部状态")}</option>
              <option value="draft">{translate("草稿")}</option>
              <option value="submitted">{translate("已提交")}</option>
              <option value="ai_analyzing">{translate("AI 分析中")}</option>
              <option value="ai_completed">{translate("分析完成")}</option>
              <option value="approved">{translate("已批准")}</option>
              <option value="rejected">{translate("已驳回")}</option>
              <option value="executing">{translate("执行中")}</option><option value="suspended">{translate("已暂停")}</option><option value="closed">{translate("已关闭")}</option>
              <option value="cancelled">{translate("已取消")}</option>
            </select>
          </div>
        )}
      </div>

      {/* 内容区 */}
      <div className="flex-1 min-h-0 overflow-y-auto px-4 pb-4">
        <div key={activeTab} className="motion-content min-h-full">
        {activeTab === 'list' ? (
          // 作业申请列表
          isLoading ? (
            <div className="flex items-center justify-center h-full">
              <div role="status" className="motion-feedback text-text-muted text-sm">{translate("加载中...")}</div>
            </div>
          ) : permits.length === 0 ? (
            <div className="flex flex-col items-center justify-center h-full text-center">
              <div className="w-16 h-16 rounded-2xl bg-bg-card flex items-center justify-center mb-4">
                <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" className="text-text-muted">
                  <path d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2"/>
                  <rect x="9" y="3" width="6" height="4" rx="1"/>
                </svg>
              </div>
              <h3 className="text-sm font-medium text-text-heading mb-1">{translate("暂无作业申请")}</h3>
              <p className="text-xs text-text-muted max-w-[200px]">
                {translate("点击下方按钮创建新的危险作业申请")}
              </p>
            </div>
          ) : (
            <div className="space-y-2">
              {permits.map(permit => (
                <button
                  type="button"
                  key={permit.id}
                  aria-pressed={currentPermit?.id === permit.id}
                  onClick={() => { void loadPermitById(permit.id); }}
                  className="motion-control p-3 w-full text-left bg-bg-card rounded-xl border border-transparent hover:bg-bg-hover hover:border-border aria-pressed:bg-accent-primary/10 aria-pressed:border-accent-primary/30"
                >
                  <div className="flex items-center justify-between mb-1">
                    <span className="text-sm font-medium text-text-heading truncate">
                      {permit.permitNumber}
                    </span>
                    <WorkPermitStatusBadge status={permit.status} />
                  </div>
                  <p className="mb-1 break-words text-xs text-text-muted">{translateValue(permit.workTypeName)}</p>
                  <p className="text-xs text-text-secondary truncate">{permit.workLocation}</p>
                  <div className="flex items-center gap-2 mt-2 text-xs text-text-muted">
                    <span>{new Date(permit.workStartTime).toLocaleDateString()}</span>
                    <span>·</span>
                    <span>{permit.applicantName}</span>
                  </div>
                </button>
              ))}
            </div>
          )
        ) : (
          // 作业类型列表
          <div className="space-y-2">
            {workTypes.map(type => (
              <div
                key={type.id}
                className="p-3 bg-bg-card rounded-xl border border-transparent"
              >
                <div className="flex items-center justify-between mb-1">
                  <span className="min-w-0 break-words text-sm font-medium leading-snug text-text-heading">{translateValue(type.name)}</span>
                  <span className={`text-xs px-2 py-0.5 rounded-full ${
                    type.category === 'standard'
                      ? 'bg-accent-primary/10 text-accent-primary'
                      : 'bg-bg-dark text-text-muted'
                  }`}>
                    {type.category === 'standard' ? translate('标准') : translate('自定义')}
                  </span>
                </div>
                {type.description && (
                  <p className="break-words text-xs leading-relaxed text-text-muted">{translate(type.description)}</p>
                )}
                <div className="flex items-center gap-1 mt-2">
                  {[1, 2, 3, 4, 5].map(level => (
                    <div
                      key={level}
                      className={`w-2 h-2 rounded-full ${
                        level <= type.riskLevel
                          ? level <= 2 ? 'bg-green-500' : level <= 3 ? 'bg-yellow-500' : 'bg-red-500'
                          : 'bg-bg-dark'
                      }`}
                    />
                  ))}
                  <span className="text-xs text-text-muted ml-1">
                    {translate('风险等级')} {type.riskLevel}
                  </span>
                </div>
              </div>
            ))}
          </div>
        )}
        </div>
      </div>

      {/* 新建按钮 */}
      {activeTab === 'list' && (
        <div className="px-4 pb-4">
          {(createError || error) && (
            <div role="alert" className="motion-feedback mb-2 p-2 bg-danger/10 text-danger text-xs rounded-lg">
              {createError || error}
              <button
                onClick={() => { setCreateError(null); clearError(); }}
                className="ml-2 text-red-300 hover:text-red-200"
              >
                ✕
              </button>
            </div>
          )}
          <button
            onClick={handleCreateNew}
            disabled={isLoading || isCreating}
            className="w-full py-2 bg-accent-primary hover:bg-accent-primary/90 text-white rounded-xl text-sm font-medium motion-control disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {isCreating ? translate('创建中...') : translate('+ 新建作业申请')}
          </button>
        </div>
      )}
    </div>
  );
};

export default WorkPermitLeftPanel;
