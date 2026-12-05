import { translate } from '@/i18n/translate';
import { Presence } from '../ui/Presence';
import React, { useState, useEffect, useRef, useSyncExternalStore } from 'react';
import { useDualPreventionStore, Activity } from '../../store/dualPreventionStore';
import { getSessionEpoch, subscribeCompanySession } from '../../renderer/api/companySession';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { toast } from '../ui/Toast';
import { useBusinessOperation } from '../ui/useBusinessOperation';
import { useFollowupScope } from './RiskFollowupSelection';

// 活动类型配置
const ACTIVITY_TYPES = [
  { value: 'regular', label: '常规作业', color: 'bg-blue-500/10 text-blue-500' },
  { value: 'unusual', label: '非常规作业', color: 'bg-yellow-500/10 text-yellow-500' },
  { value: 'emergency', label: '紧急作业', color: 'bg-red-500/10 text-red-500' },
];

interface ActivityListProps {
  onNext: () => void;
  onPrev: () => void;
}

const ActivityList: React.FC<ActivityListProps> = props => {
  const epoch = useSyncExternalStore(subscribeCompanySession, getSessionEpoch);
  return <ActivityEditor key={epoch} {...props} />;
};

function ActivityEditor({ onNext, onPrev }: ActivityListProps) {
  const activities = useDualPreventionStore(state => state.activities);
  const loadActivities = useDualPreventionStore(state => state.loadActivities);
  const saveActivities = useDualPreventionStore(state => state.saveActivities);
  const deleteActivity = useDualPreventionStore(state => state.deleteActivity);
  const isGenerating = useDualPreventionStore(state => state.isGenerating);
  const isLoading = useDualPreventionStore(state => state.isLoading);
  const storeError = useDualPreventionStore(state => state.error);
  const companyProfile = useDualPreventionStore(state => state.companyProfile);

  const [editMode, setEditMode] = useState(false);
  const [newActivity, setNewActivity] = useState({
    name: '',
    activityType: 'regular' as 'regular' | 'unusual' | 'emergency',
  });
  const [selectedActivities, setSelectedActivities] = useState<number[]>([]);
  const [deleteTarget, setDeleteTarget] = useState<{ ids: number[]; isCurrent: () => boolean } | null>(null);
  const deleteButton = useRef<HTMLButtonElement>(null);
  const captureScope = useFollowupScope();
  const operation = useBusinessOperation();
  const disabled = operation.busy || isLoading || isGenerating;

  // 加载活动列表
  useEffect(() => {
    loadActivities();
  }, [companyProfile?.id, loadActivities]);

  // 切换选择状态
  const toggleSelect = (id: number) => {
    setSelectedActivities(prev =>
      prev.includes(id) ? prev.filter(i => i !== id) : [...prev, id]
    );
  };

  // 全选/取消全选
  const toggleSelectAll = () => {
    if (selectedActivities.length === activities.length) {
      setSelectedActivities([]);
    } else {
      setSelectedActivities(activities.map(a => a.id!));
    }
  };

  // 添加新活动
  const handleAddActivity = () => operation.run(async isCurrent => {
    if (!newActivity.name.trim()) return;

    const activity: Activity = {
      companyId: companyProfile?.id || '',
      name: newActivity.name.trim(),
      activityType: newActivity.activityType,
      sortOrder: activities.length,
      status: 'confirmed',
      source: 'manual',
    };

    if (await saveActivities([...activities, activity]) && isCurrent()) {
      setNewActivity(current => current === newActivity ? { name: '', activityType: 'regular' } : current);
      toast(translate('作业活动已保存'), 'success');
    }
  }, '保存失败');

  // 删除选中的活动
  const handleDeleteSelected = () => {
    if (!deleteTarget?.isCurrent() || disabled) return;
    const { ids } = deleteTarget;
    setDeleteTarget(null);
    void operation.run(async isCurrent => {
      for (const id of ids) {
        if (!isCurrent() || !await deleteActivity(id) || !isCurrent()) break;
        setSelectedActivities(current => current.filter(selected => selected !== id));
      }
    }, translate('删除失败'));
  };

  // 确认并进入下一步
  const handleConfirm = () => operation.run(async isCurrent => {
    // 更新所有活动状态为confirmed
    const updatedActivities = activities.map(a => ({
      ...a,
      status: 'confirmed' as const,
    }));
    if (await saveActivities(updatedActivities) && isCurrent()) {
      toast(translate('作业活动已保存'), 'success');
      onNext();
    }
  }, '保存失败');

  // 获取活动类型配置
  const getActivityTypeConfig = (type: string) => {
    return ACTIVITY_TYPES.find(t => t.value === type) || ACTIVITY_TYPES[0];
  };

  // 按类型分组活动
  const groupedActivities = {
    regular: activities.filter(a => a.activityType === 'regular'),
    unusual: activities.filter(a => a.activityType === 'unusual'),
    emergency: activities.filter(a => a.activityType === 'emergency'),
  };

  return (
    <div className="max-w-4xl mx-auto p-6">
      {(operation.error || storeError) && <p role="alert" className="motion-feedback mb-4 text-danger">{operation.error || storeError}</p>}
      <ConfirmDialog open={!!deleteTarget} title={translate("删除作业活动")}
        message={`确定要删除选中的 ${deleteTarget?.ids.length ?? 0} 项活动吗？`} confirmText="删除"
        onCancel={() => {
          setDeleteTarget(null);
          deleteButton.current?.focus({ preventScroll: true });
        }} onConfirm={handleDeleteSelected} />
      <div className="mb-6">
        <h2 className="text-2xl font-bold text-text-heading mb-2">{translate("作业活动梳理")}</h2>
        <p className="text-text-muted">
          {translate("AI已根据企业信息推荐以下作业活动，请确认并完善。您可以勾选适用项、新增企业特有作业或删除不适用项。")}
        </p>
      </div>

      {/* 操作栏 */}
      <div className="flex items-center justify-between mb-4 p-4 bg-bg-dark rounded-lg">
        <div className="flex items-center gap-4">
          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              disabled={disabled}
              checked={selectedActivities.length === activities.length && activities.length > 0}
              onChange={toggleSelectAll}
              className="w-4 h-4 rounded border-border text-accent-primary focus:ring-accent-primary"
            />
            <span className="text-sm text-text-secondary">
              全选 ({selectedActivities.length}/{activities.length})
            </span>
          </label>

          {selectedActivities.length > 0 && (
            <button
              ref={deleteButton}
              disabled={disabled} onClick={() => setDeleteTarget({ ids: selectedActivities, isCurrent: captureScope() })}
              className="px-3 py-1 text-sm text-red-500 hover:bg-red-500/10 rounded motion-control"
            >
              {translate("删除选中")}
            </button>
          )}
        </div>

        <div className="flex gap-2">
          <button
            aria-expanded={editMode} disabled={disabled} onClick={() => setEditMode(!editMode)}
            className={`px-4 py-2 text-sm rounded-lg transition-colors ${
              editMode
                ? 'bg-accent-primary text-white'
                : 'border border-border text-text-secondary hover:text-text-primary hover:border-accent-primary/50'
            }`}
          >
            {editMode ? '完成编辑' : '添加活动'}
          </button>
        </div>
      </div>

      {/* 添加新活动表单 */}
      <Presence show={editMode} className="mb-4 p-4 bg-bg-dark rounded-lg">
        <h3 className="text-sm font-medium text-text-heading mb-3">{translate("添加新活动")}</h3>
        <div className="flex flex-wrap gap-3">
          <input
            type="text"
            disabled={disabled}
            value={newActivity.name}
            onChange={(e) => setNewActivity(prev => ({ ...prev, name: e.target.value }))}
            className="flex-1 px-4 py-2 bg-bg-darkest border border-border rounded-lg text-text-primary focus:outline-none focus:border-accent-primary"
            placeholder={translate("输入作业活动名称")}
            onKeyPress={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                handleAddActivity();
              }
            }}
          />
          <select
            value={newActivity.activityType}
            disabled={disabled}
            onChange={(e) => setNewActivity(prev => ({
              ...prev,
              activityType: e.target.value as 'regular' | 'unusual' | 'emergency',
            }))}
            className="px-4 py-2 bg-bg-darkest border border-border rounded-lg text-text-primary focus:outline-none focus:border-accent-primary"
          >
            {ACTIVITY_TYPES.map(type => (
              <option key={type.value} value={type.value}>{translate(type.label)}</option>
            ))}
          </select>
          <button
            disabled={disabled || !newActivity.name.trim()} onClick={handleAddActivity}
            className="px-4 py-2 bg-accent-primary text-white rounded-lg hover:bg-accent-primary/80 motion-control"
          >
            {translate('添加')}
          </button>
        </div>
      </Presence>

      {/* 活动列表 */}
      {isGenerating ? (
        <div role="status" className="motion-feedback flex flex-col items-center justify-center py-12">
          <svg aria-hidden="true" className="motion-safe:animate-spin h-8 w-8 text-accent-primary mb-4" viewBox="0 0 24 24">
            <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" fill="none"/>
            <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"/>
          </svg>
          <p className="text-text-muted">{translate("AI正在生成作业活动清单...")}</p>
        </div>
      ) : activities.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-12 text-center">
          <div className="w-16 h-16 rounded-2xl bg-bg-dark flex items-center justify-center mb-4">
            <svg className="w-8 h-8 text-text-muted" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/>
              <line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/>
            </svg>
          </div>
          <h3 className="text-lg font-medium text-text-heading mb-2">{translate("暂无作业活动")}</h3>
          <p className="text-sm text-text-muted mb-4">
            {translate("请先完成企业信息录入，AI将自动生成作业活动清单")}
          </p>
          <button
            onClick={onPrev}
            className="px-4 py-2 text-sm border border-border rounded-lg text-text-secondary hover:text-text-primary hover:border-accent-primary/50 motion-control"
          >
            {translate("返回上一步")}
          </button>
        </div>
      ) : (
        <div className="motion-content space-y-6">
          {/* 按类型分组显示 */}
          {Object.entries(groupedActivities).map(([type, typeActivities]) => {
            if (typeActivities.length === 0) return null;
            const typeConfig = getActivityTypeConfig(type);

            return (
              <div key={type} className="space-y-2">
                <div className="flex items-center gap-2 mb-2">
                  <span className={`px-2 py-1 rounded text-xs font-medium ${typeConfig.color}`}>
                    {typeConfig.label}
                  </span>
                  <span className="text-xs text-text-muted">{typeActivities.length} {translate("项")}</span>
                </div>

                <div className="space-y-1">
                  {typeActivities.map(activity => (
                    <div
                      key={activity.id}
                      className={`flex items-center gap-3 p-3 rounded-lg border transition-colors ${
                        selectedActivities.includes(activity.id!)
                          ? 'bg-accent-primary/10 border-accent-primary'
                          : 'bg-bg-dark border-border hover:border-accent-primary/50'
                      }`}
                    >
                      <input
                        type="checkbox"
                        disabled={disabled}
                        aria-label={activity.name} checked={selectedActivities.includes(activity.id!)}
                        onChange={() => toggleSelect(activity.id!)}
                        className="w-4 h-4 rounded border-border text-accent-primary focus:ring-accent-primary"
                      />
                      <div className="flex-1">
                        <span className="text-sm text-text-primary">{activity.name}</span>
                        {activity.source === 'manual' && (
                          <span className="ml-2 text-xs text-text-muted">{translate("手动添加")}</span>
                        )}
                      </div>
                      <span className={`px-2 py-0.5 rounded text-xs ${typeConfig.color}`}>
                        {typeConfig.label}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* 底部按钮 */}
      <div className="flex justify-between mt-8 pt-6 border-t border-border">
        <button
          onClick={onPrev}
          className="px-6 py-2 text-sm border border-border rounded-lg text-text-secondary hover:text-text-primary hover:border-accent-primary/50 motion-control"
        >
          {translate("上一步")}
        </button>
        <button
          onClick={handleConfirm}
          disabled={disabled || activities.length === 0}
          className="px-8 py-3 bg-accent-primary text-white rounded-lg font-medium hover:bg-accent-primary/80 motion-control disabled:opacity-50 disabled:cursor-not-allowed"
        >
          {translate("确认并进入下一步")}
        </button>
      </div>
    </div>
  );
}

export default ActivityList;
