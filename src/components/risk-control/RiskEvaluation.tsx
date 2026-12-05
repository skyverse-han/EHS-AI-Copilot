import { translate } from '@/i18n/translate';
import { Presence } from '../ui/Presence';
import { RegulationScopeDetails } from '../RegulationScopeDialog';
import React, { useState, useEffect, useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import { useSafetyTrainingStore } from '../../store/safetyTrainingStore';
import { useDualPreventionStore, RiskItem } from '../../store/dualPreventionStore';
import { getSessionEpoch, subscribeCompanySession } from '../../renderer/api/companySession';
import { calculateRiskCandidateLec } from '../../contracts/riskCandidates';
import RiskCandidatePanel, { HAZARD_CATEGORIES, LEC_PARAMS } from './RiskCandidatePanel';
import { RiskExportButton } from './RiskExportButton';

// 风险等级配置
const RISK_LEVELS = [
  { value: 'red', label: '红色（重大风险）', color: 'bg-red-500', textColor: 'text-red-500', bgColor: 'bg-red-500/10' },
  { value: 'orange', label: '橙色（较大风险）', color: 'bg-orange-500', textColor: 'text-orange-500', bgColor: 'bg-orange-500/10' },
  { value: 'yellow', label: '黄色（一般风险）', color: 'bg-yellow-500', textColor: 'text-yellow-500', bgColor: 'bg-yellow-500/10' },
  { value: 'blue', label: '蓝色（低风险）', color: 'bg-blue-500', textColor: 'text-blue-500', bgColor: 'bg-blue-500/10' },
];

interface RiskEvaluationProps {
  onNext: () => void;
  onPrev: () => void;
}

const RiskEvaluation: React.FC<RiskEvaluationProps> = ({ onNext, onPrev }) => {
  const {
    activities,
    exportRiskExcel,
    riskItems,
    loadActivities,
    loadRiskItems,
    updateRiskItem,
  } = useDualPreventionStore();

  const epoch = useSyncExternalStore(subscribeCompanySession, getSessionEpoch);
  const [selection, setSelection] = useState<{ id: number; epoch: number } | null>(null);
  const selectedActivity = selection?.epoch === epoch ? activities.find(activity => activity.id === selection.id) : undefined;
  const selectedActivityId = selectedActivity?.id;
  const activeRiskRead = useRef<object | null>(null);
  const [editingItem, setEditingItem] = useState<number | null>(null);
  const [adjustReason, setAdjustReason] = useState('');

  // 加载数据
  useEffect(() => {
    loadActivities();
  }, [epoch, loadActivities]);

  // 当选择活动时加载风险条目
  useLayoutEffect(() => {
    activeRiskRead.current = {};
    return () => { activeRiskRead.current = null; };
  }, [epoch, selectedActivityId]);

  useEffect(() => {
    if (selectedActivityId != null) {
      const readScope = activeRiskRead.current;
      void loadRiskItems(selectedActivityId, () => activeRiskRead.current === readScope);
    }
  }, [epoch, selectedActivityId, loadRiskItems]);

  // 获取风险等级配置
  const getRiskLevelConfig = (level: string) => {
    return RISK_LEVELS.find(l => l.value === level) || RISK_LEVELS[3];
  };

  // 处理LEC参数变化
  const handleLECChange = (itemId: number, field: 'lecL' | 'lecE' | 'lecC', value: number) => {
    const item = riskItems.find(i => i.id === itemId);
    if (!item) return;

    const updatedItem = { ...item, [field]: value };
    const updates: Partial<RiskItem> = { [field]: value };

    // 重新计算D值和风险等级
    if (updatedItem.lecL && updatedItem.lecE && updatedItem.lecC) {
      const { lecD, riskLevel } = calculateRiskCandidateLec(updatedItem.lecL, updatedItem.lecE, updatedItem.lecC);
      updates.lecD = lecD;
      updates.riskLevel = riskLevel;
      updates.aiAdjusted = true;
      updates.adjustReason = adjustReason || translate('人工调整LEC参数');
    }

    updateRiskItem(itemId, updates);
  };

  // 处理风险等级调整
  const handleRiskLevelChange = (itemId: number, newLevel: string) => {
    updateRiskItem(itemId, {
      riskLevel: newLevel as 'red' | 'orange' | 'yellow' | 'blue',
      aiAdjusted: true,
      adjustReason: adjustReason || translate('人工调整风险等级'),
    });
    setEditingItem(null);
    setAdjustReason('');
  };

  // 按活动分组风险条目
  const groupedRiskItems = activities.reduce((acc, activity) => {
    acc[activity.id!] = riskItems.filter(item => item.activityId === activity.id);
    return acc;
  }, {} as Record<number, RiskItem[]>);
  const visibleRiskItems = selectedActivityId == null ? riskItems : groupedRiskItems[selectedActivityId] || [];

  // 风险统计
  const riskStats = {
    total: visibleRiskItems.length,
    red: visibleRiskItems.filter(r => r.riskLevel === 'red').length,
    orange: visibleRiskItems.filter(r => r.riskLevel === 'orange').length,
    yellow: visibleRiskItems.filter(r => r.riskLevel === 'yellow').length,
    blue: visibleRiskItems.filter(r => r.riskLevel === 'blue').length,
  };

  return (
    <div className="max-w-6xl mx-auto p-6">
      <div className="mb-6">
        <h2 className="text-2xl font-bold text-text-heading mb-2">{translate("危险源辨识与风险评价")}</h2>
        <p className="text-text-muted">
          {translate("选择作业活动查看现有风险条目。您可以调整 LEC 参数或风险等级，系统会记录调整理由。")}
        </p>
      </div>

      <RiskExportButton label={translate('导出企业风险清单 XLSX')} exportFile={exportRiskExcel}
        className="px-3 py-2 bg-bg-card text-text-primary rounded mb-4 motion-control disabled:opacity-50" />
      {/* 统计卡片 */}
      <div className="grid grid-cols-5 gap-4 mb-6">
        <div className="p-4 bg-bg-dark rounded-lg text-center">
          <div className="text-2xl font-bold text-text-heading">{riskStats.total}</div>
          <div className="text-xs text-text-muted">{translate("总风险数")}</div>
        </div>
        {RISK_LEVELS.map(level => (
          <div key={level.value} className={`p-4 rounded-lg text-center ${level.bgColor}`}>
            <div className={`text-2xl font-bold ${level.textColor}`}>
              {riskStats[level.value as keyof typeof riskStats]}
            </div>
            <div className={`text-xs ${level.textColor}`}>{level.label.split('（')[0]}</div>
          </div>
        ))}
      </div>

      {/* 操作栏 */}
      <div className="flex items-center justify-between mb-4 p-4 bg-bg-dark rounded-lg">
        <div className="flex items-center gap-4">
          <select
            aria-label={translate("作业活动")}
            value={selectedActivity?.id || ''}
            onChange={(e) => {
              setSelection(e.target.value ? { id: Number(e.target.value), epoch } : null);
              setEditingItem(null);
              setAdjustReason('');
            }}
            className="px-4 py-2 bg-bg-darkest border border-border rounded-lg text-text-primary focus:outline-none focus:border-accent-primary"
          >
            <option value="">{translate("选择作业活动")}</option>
            {activities.map(activity => (
              <option key={activity.id} value={activity.id}>
                {activity.name} ({groupedRiskItems[activity.id!]?.length || 0} 项风险)
              </option>
            ))}
          </select>
        </div>

      </div>

      {selectedActivity?.status === 'confirmed' && selectedActivityId != null ? (
        <RiskCandidatePanel
          key={JSON.stringify([epoch, selectedActivityId, selectedActivity.name, selectedActivity.activityType])}
          activityId={selectedActivityId}
        />
      ) : selectedActivity?.status === 'draft' && (
        <p className="mb-4 text-sm text-text-muted">{translate("请先在作业活动列表确认此活动，再生成危险源候选。")}</p>
      )}

      {/* 风险条目列表 */}
      {selectedActivity ? (
        <div className="space-y-4">
          <h3 className="text-lg font-semibold text-text-heading">
            {selectedActivity.name} - 风险辨识结果
          </h3>

          {visibleRiskItems.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-12 text-center">
              <div className="w-16 h-16 rounded-2xl bg-bg-dark flex items-center justify-center mb-4">
                <svg className="w-8 h-8 text-text-muted" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/>
                  <line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/>
                </svg>
              </div>
              <h3 className="text-lg font-medium text-text-heading mb-2">{translate("暂无风险条目")}</h3>
            </div>
          ) : (
            <div className="space-y-3">
              {visibleRiskItems.map(item => {
                const levelConfig = getRiskLevelConfig(item.riskLevel);
                const isEditing = editingItem === item.id;

                return (
                  <div
                    key={item.id}
                    className={`p-4 rounded-lg border ${levelConfig.bgColor} border-${item.riskLevel}-500/30`}
                  >
                    <div className="flex items-start justify-between mb-3">
                      <div className="flex-1">
                        <div className="flex items-center gap-2 mb-1">
                          <span className={`px-2 py-0.5 rounded text-xs font-medium ${levelConfig.textColor} ${levelConfig.bgColor}`}>
                            {levelConfig.label}
                          </span>
                          <span className="text-xs text-text-muted">
                            {HAZARD_CATEGORIES.find(c => c.value === item.hazardCategory)?.label}
                          </span>
                          {item.aiAdjusted && (
                            <span className="text-xs text-yellow-500">{translate("已调整")}</span>
                          )}
                        </div>
                        <h4 className="text-sm font-medium text-text-heading">{item.hazardSource}</h4>
                        <p className="text-xs text-text-muted mt-1">{translate("事故类型：")}{item.accidentType}</p>
                        {item.regulationScope && <RegulationScopeDetails scope={item.regulationScope} label={translate('采纳时法规依据')} />}
                      </div>

                      {item.id != null && <button type="button"
                        onClick={() => useSafetyTrainingStore.getState().setPrefill({
                          source: { kind: 'risk', id: item.id }, topic: translate(`${item.hazardSource}安全培训`),
                        })}
                        className="px-3 py-1 mr-2 text-xs border border-border rounded text-accent-primary"
                      >{translate("发起安全培训")}</button>}
                      <button
                        aria-expanded={isEditing} onClick={() => setEditingItem(isEditing ? null : item.id)}
                        className="px-3 py-1 text-xs border border-border rounded text-text-secondary hover:text-text-primary hover:border-accent-primary/50 transition-colors"
                      >
                        {isEditing ? translate('取消') : translate('调整')}
                      </button>
                    </div>

                    {/* LEC评价 */}
                    {item.evalMethod === 'lec' && (
                      <div className="grid grid-cols-4 gap-3 mb-3">
                        <div>
                          <label className="block text-xs text-text-muted mb-1">{translate("L（可能性）")}</label>
                          <input
                            type="number"
                            value={item.lecL || ''}
                            onChange={(e) => handleLECChange(item.id!, 'lecL', parseFloat(e.target.value))}
                            min={LEC_PARAMS.L.min}
                            max={LEC_PARAMS.L.max}
                            step={0.1}
                            className="w-full px-2 py-1 text-sm bg-bg-darkest border border-border rounded text-text-primary focus:outline-none focus:border-accent-primary"
                            disabled={!isEditing}
                          />
                        </div>
                        <div>
                          <label className="block text-xs text-text-muted mb-1">{translate("E（暴露频率）")}</label>
                          <input
                            type="number"
                            value={item.lecE || ''}
                            onChange={(e) => handleLECChange(item.id!, 'lecE', parseFloat(e.target.value))}
                            min={LEC_PARAMS.E.min}
                            max={LEC_PARAMS.E.max}
                            step={0.5}
                            className="w-full px-2 py-1 text-sm bg-bg-darkest border border-border rounded text-text-primary focus:outline-none focus:border-accent-primary"
                            disabled={!isEditing}
                          />
                        </div>
                        <div>
                          <label className="block text-xs text-text-muted mb-1">{translate("C（后果严重性）")}</label>
                          <input
                            type="number"
                            value={item.lecC || ''}
                            onChange={(e) => handleLECChange(item.id!, 'lecC', parseFloat(e.target.value))}
                            min={LEC_PARAMS.C.min}
                            max={LEC_PARAMS.C.max}
                            step={1}
                            className="w-full px-2 py-1 text-sm bg-bg-darkest border border-border rounded text-text-primary focus:outline-none focus:border-accent-primary"
                            disabled={!isEditing}
                          />
                        </div>
                        <div>
                          <label className="block text-xs text-text-muted mb-1">{translate("D（风险值）")}</label>
                          <div className={`px-2 py-1 text-sm font-medium rounded ${levelConfig.textColor} ${levelConfig.bgColor}`}>
                            {item.lecD?.toFixed(1) || '-'}
                          </div>
                        </div>
                      </div>
                    )}

                    {/* 法规依据 */}
                    {item.legalBasis && item.legalBasis.length > 0 && (
                      <div className="mb-3">
                        <label className="block text-xs text-text-muted mb-1">{translate("法规依据")}</label>
                        <div className="flex flex-wrap gap-1">
                          {item.legalBasis.map((basis, index) => (
                            <span key={index} className="px-2 py-0.5 text-xs bg-bg-dark rounded text-text-secondary">
                              {basis}
                            </span>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* 调整界面 */}
                    <Presence show={isEditing} className="mt-3 pt-3 border-t border-border">
                      <div className="mb-3">
                        <label className="block text-xs text-text-muted mb-1">{translate("调整理由")}</label>
                        <input
                          type="text"
                          value={adjustReason}
                          onChange={(e) => setAdjustReason(e.target.value)}
                          className="w-full px-3 py-2 text-sm bg-bg-darkest border border-border rounded text-text-primary focus:outline-none focus:border-accent-primary"
                          placeholder={translate("请输入调整理由（必填）")}
                        />
                      </div>
                      <div className="flex flex-wrap gap-2">
                        {RISK_LEVELS.map(level => (
                          <button
                            key={level.value}
                            onClick={() => handleRiskLevelChange(item.id!, level.value)}
                            className={`px-3 py-1 text-xs rounded ${level.textColor} ${level.bgColor} hover:opacity-80 transition-opacity`}
                          >
                            {level.label.split('（')[0]}
                          </button>
                        ))}
                      </div>
                    </Presence>

                    {/* 调整历史 */}
                    {item.aiAdjusted && item.adjustReason && (
                      <div className="mt-2 text-xs text-text-muted">
                        <span className="text-yellow-500">{translate("调整原因：")}</span>
                        {item.adjustReason}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      ) : (
        <div className="flex flex-col items-center justify-center py-12 text-center">
          <div className="w-16 h-16 rounded-2xl bg-bg-dark flex items-center justify-center mb-4">
            <svg className="w-8 h-8 text-text-muted" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/>
              <line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/>
            </svg>
          </div>
          <h3 className="text-lg font-medium text-text-heading mb-2">{translate("请选择作业活动")}</h3>
          <p className="text-sm text-text-muted">
            {translate("从上方下拉菜单选择一项作业活动，查看其风险辨识结果")}
          </p>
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
          onClick={onNext}
          disabled={visibleRiskItems.length === 0}
          className="px-8 py-3 bg-accent-primary text-white rounded-lg font-medium hover:bg-accent-primary/80 motion-control disabled:opacity-50 disabled:cursor-not-allowed"
        >
          {translate("确认并进入下一步")}
        </button>
      </div>
    </div>
  );
};

export default RiskEvaluation;
