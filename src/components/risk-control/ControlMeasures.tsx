import { translate } from '@/i18n/translate';
import { RegulationScopeDetails } from '../RegulationScopeDialog';
import React, { useState } from 'react';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { toast } from '../ui/Toast';
import { useDualPreventionStore, type ControlMeasure, type RiskItem } from '../../store/dualPreventionStore';
import RiskFollowupCandidatePanel from './RiskFollowupCandidatePanel';
import { RiskFollowupSelection, useFollowupScope } from './RiskFollowupSelection';
import { useFollowupMutation, useFollowupRows } from './useFollowupRows';

// NIOSH控制层级配置
const HIERARCHY_LEVELS = [
  { value: 'eliminate', label: '消除', color: 'bg-green-500/10 text-green-500', description: '从根本上消除危险源' },
  { value: 'substitute', label: '替代', color: 'bg-blue-500/10 text-blue-500', description: '用低风险替代高风险' },
  { value: 'engineering', label: '工程控制', color: 'bg-yellow-500/10 text-yellow-500', description: '通过工程手段隔离危险' },
  { value: 'administrative', label: '管理措施', color: 'bg-orange-500/10 text-orange-500', description: '通过管理制度降低风险' },
  { value: 'ppe', label: '个人防护', color: 'bg-red-500/10 text-red-500', description: '配备个人防护装备' },
];

// 管控层级配置
const CONTROL_LEVELS = [
  { value: 'company', label: '公司级', color: 'text-red-500', responsible: '安全总监/总经理' },
  { value: 'workshop', label: '车间级', color: 'text-orange-500', responsible: '车间主任/部门负责人' },
  { value: 'team', label: '班组级', color: 'text-yellow-500', responsible: '班组长' },
  { value: 'post', label: '岗位级', color: 'text-blue-500', responsible: '操作人员' },
];

interface ControlMeasuresProps {
  onNext: () => void;
  onPrev: () => void;
}

const emptyMeasure = {
  hierarchy: 'eliminate',
  controlLevel: 'company',
  content: '',
};

const ControlMeasures: React.FC<ControlMeasuresProps> = props => (
  <div className="max-w-6xl mx-auto p-6">
    <h2 className="text-2xl font-bold text-text-heading mb-6">{translate("管控措施生成")}</h2>
    <RiskFollowupSelection empty={<MeasureNavigation {...props} />}>
      {risk => <RiskMeasures selectedRiskItem={risk} {...props} />}
    </RiskFollowupSelection>
  </div>
);

function RiskMeasures({ selectedRiskItem, onNext, onPrev }: ControlMeasuresProps & {
  selectedRiskItem: RiskItem & { id: number };
}) {
  const { loadControlMeasures, addControlMeasure, deleteControlMeasure } = useDualPreventionStore();
  const { rows: controlMeasures, loading, error, refresh } = useFollowupRows(selectedRiskItem.id, loadControlMeasures);
  const mutation = useFollowupMutation(refresh);
  const [newMeasure, setNewMeasure] = useState(emptyMeasure);
  const captureScope = useFollowupScope();
  const [deleteTarget, setDeleteTarget] = useState<{ id: number; isCurrent: () => boolean } | null>(null);

  // 获取风险等级配置
  const getRiskLevelConfig = (level: string) => {
    const configs = {
      red: { color: 'text-red-500', bg: 'bg-red-500/10', label: translate('红色') },
      orange: { color: 'text-orange-500', bg: 'bg-orange-500/10', label: translate('橙色') },
      yellow: { color: 'text-yellow-500', bg: 'bg-yellow-500/10', label: translate('黄色') },
      blue: { color: 'text-blue-500', bg: 'bg-blue-500/10', label: translate('蓝色') },
    };
    return configs[level as keyof typeof configs] || configs.blue;
  };

  // 获取控制层级配置
  const getHierarchyConfig = (hierarchy: string) => {
    return HIERARCHY_LEVELS.find(h => h.value === hierarchy) || HIERARCHY_LEVELS[0];
  };

  // 获取管控层级配置
  const getControlLevelConfig = (level: string) => {
    return CONTROL_LEVELS.find(l => l.value === level) || CONTROL_LEVELS[0];
  };

  // 添加新管控措施
  const handleAddMeasure = async () => {
    if (!newMeasure.content.trim()) return;

    const measure: ControlMeasure = {
      riskItemId: selectedRiskItem.id,
      hierarchy: newMeasure.hierarchy as ControlMeasure['hierarchy'],
      controlLevel: newMeasure.controlLevel as ControlMeasure['controlLevel'],
      content: newMeasure.content.trim(),
      responsibleRole: getControlLevelConfig(newMeasure.controlLevel).responsible,
    };

    await mutation.run(() => addControlMeasure(measure), () => {
      toast(translate('管控措施已保存'), 'success');
      setNewMeasure(current => current === newMeasure ? emptyMeasure : current);
    });
  };

  const handleDeleteMeasure = () => {
    if (!deleteTarget?.isCurrent() || mutation.busy) return;
    const { id } = deleteTarget;
    setDeleteTarget(null);
    void mutation.run(() => deleteControlMeasure(id));
  };

  // 按控制层级分组管控措施
  const groupedMeasures = HIERARCHY_LEVELS.reduce((acc, hierarchy) => {
    acc[hierarchy.value] = controlMeasures.filter(m => m.hierarchy === hierarchy.value);
    return acc;
  }, {} as Record<string, ControlMeasure[]>);

  // 按管控层级分组管控措施
  const groupedByLevel = CONTROL_LEVELS.reduce((acc, level) => {
    acc[level.value] = controlMeasures.filter(m => m.controlLevel === level.value);
    return acc;
  }, {} as Record<string, ControlMeasure[]>);

  return (
    <>
      <RiskFollowupCandidatePanel
        kind="control"
        input={{ kind: 'control', riskId: selectedRiskItem.id }}
        refresh={refresh}
      />
      {loading && <p role="status" className="motion-feedback text-text-muted mb-3">{translate("正在加载管控措施…")}</p>}
      {error && (
        <p className="motion-feedback text-danger mb-3">
          <span role="alert">{error}</span>{' '}
          <button type="button" className="motion-control min-h-8 underline" onClick={() => void refresh()}>{translate("重试")}</button>
        </p>
      )}
      {mutation.error && <p role="alert" className="motion-feedback text-red-500 mb-3">{mutation.error}</p>}
      <ConfirmDialog open={!!deleteTarget} title={translate("删除管控措施")} message="确定要删除这条管控措施吗？" confirmText="删除"
        onCancel={() => setDeleteTarget(null)} onConfirm={handleDeleteMeasure} />

      <div className="mb-6 p-4 bg-bg-dark rounded-lg">
        <div className="flex items-center gap-3 mb-2">
          <span className={`px-2 py-0.5 rounded text-xs font-medium ${getRiskLevelConfig(selectedRiskItem.riskLevel).color} ${getRiskLevelConfig(selectedRiskItem.riskLevel).bg}`}>
            {getRiskLevelConfig(selectedRiskItem.riskLevel).label}风险
          </span>
          <span className="text-sm text-text-muted">
            {selectedRiskItem.hazardCategory === 'energy' ? '能量类' :
             selectedRiskItem.hazardCategory === 'material' ? '物质类' :
             selectedRiskItem.hazardCategory === 'behavior' ? '行为类' : '环境类'}
          </span>
        </div>
        <h3 className="text-lg font-medium text-text-heading">{selectedRiskItem.hazardSource}</h3>
        <p className="text-sm text-text-muted mt-1">{translate("事故类型：")}{selectedRiskItem.accidentType}</p>
        {selectedRiskItem.lecD && (
          <p className="text-sm text-text-muted">{translate("风险值 D =")} {selectedRiskItem.lecD.toFixed(1)}</p>
        )}
      </div>

      {/* 管控措施列表 */}
      <div className="space-y-6">
        {/* 按控制层级显示 */}
        <h3 className="text-lg font-semibold text-text-heading">{translate("按控制层级")}</h3>
        {HIERARCHY_LEVELS.map(hierarchy => {
          const measures = groupedMeasures[hierarchy.value] || [];
          if (measures.length === 0) return null;

          return (
            <div key={hierarchy.value} className="space-y-2">
              <div className="flex items-center gap-2 mb-2">
                <span className={`px-2 py-1 rounded text-xs font-medium ${hierarchy.color}`}>
                  {hierarchy.label}
                </span>
                <span className="text-xs text-text-muted">{hierarchy.description}</span>
                <span className="text-xs text-text-muted">({measures.length} {translate("项)")}</span>
              </div>

              <div className="space-y-2">
                {measures.map(measure => {
                  const controlConfig = getControlLevelConfig(measure.controlLevel);

                  return (
                    <div
                      key={measure.id}
                      className="p-3 bg-bg-dark rounded-lg border border-border"
                    >
                      <div className="flex items-start justify-between">
                        <div className="flex-1">
                          <div className="flex items-center gap-2 mb-1">
                            <span className={`text-xs font-medium ${controlConfig.color}`}>
                              {controlConfig.label}
                            </span>
                            <span className="text-xs text-text-muted">
                              {measure.responsibleRole || controlConfig.responsible}
                            </span>
                          </div>
                          <p className="text-sm text-text-primary">{measure.content}</p>
                          {measure.regulationScope && <RegulationScopeDetails scope={measure.regulationScope} label={translate('采纳时法规依据')} />}
                        </div>
                        <button
                          onClick={() => setDeleteTarget({ id: measure.id!, isCurrent: captureScope() })}
                          disabled={mutation.busy}
                          aria-label={translate("删除管控措施")}
                          className="ml-2 p-1 text-text-muted hover:text-red-500 transition-colors"
                        >
                          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                            <line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>
                          </svg>
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })}

        {/* 按管控层级显示 */}
        <h3 className="text-lg font-semibold text-text-heading mt-8">{translate("按管控层级")}</h3>
        {CONTROL_LEVELS.map(level => {
          const measures = groupedByLevel[level.value] || [];
          if (measures.length === 0) return null;

          return (
            <div key={level.value} className="space-y-2">
              <div className="flex items-center gap-2 mb-2">
                <span className={`text-sm font-medium ${level.color}`}>
                  {level.label}
                </span>
                <span className="text-xs text-text-muted">{translate("责任主体：")}{level.responsible}</span>
                <span className="text-xs text-text-muted">({measures.length} {translate("项)")}</span>
              </div>

              <div className="space-y-2">
                {measures.map(measure => {
                  const hierarchyConfig = getHierarchyConfig(measure.hierarchy);

                  return (
                    <div
                      key={measure.id}
                      className="p-3 bg-bg-dark rounded-lg border border-border"
                    >
                      <div className="flex items-start justify-between">
                        <div className="flex-1">
                          <div className="flex items-center gap-2 mb-1">
                            <span className={`px-2 py-0.5 rounded text-xs font-medium ${hierarchyConfig.color}`}>
                              {hierarchyConfig.label}
                            </span>
                          </div>
                          <p className="text-sm text-text-primary">{measure.content}</p>
                          {measure.regulationScope && <RegulationScopeDetails scope={measure.regulationScope} label={translate('采纳时法规依据')} />}
                        </div>
                        <button
                          onClick={() => setDeleteTarget({ id: measure.id!, isCurrent: captureScope() })}
                          disabled={mutation.busy}
                          aria-label={translate("删除管控措施")}
                          className="ml-2 p-1 text-text-muted hover:text-red-500 transition-colors"
                        >
                          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                            <line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>
                          </svg>
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })}

        {/* 添加新管控措施 */}
        <div className="mt-6 p-4 bg-bg-dark rounded-lg">
          <h4 className="text-sm font-medium text-text-heading mb-3">{translate("添加管控措施")}</h4>
          <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,10rem),1fr))] gap-3 mb-3">
            <select
              value={newMeasure.hierarchy}
              onChange={(e) => setNewMeasure(prev => ({ ...prev, hierarchy: e.target.value }))}
              className="px-3 py-2 bg-bg-darkest border border-border rounded text-text-primary focus:outline-none focus:border-accent-primary"
            >
              {HIERARCHY_LEVELS.map(h => (
                <option key={h.value} value={h.value}>{h.label}</option>
              ))}
            </select>
            <select
              value={newMeasure.controlLevel}
              onChange={(e) => setNewMeasure(prev => ({ ...prev, controlLevel: e.target.value }))}
              className="px-3 py-2 bg-bg-darkest border border-border rounded text-text-primary focus:outline-none focus:border-accent-primary"
            >
              {CONTROL_LEVELS.map(l => (
                <option key={l.value} value={l.value}>{l.label}</option>
              ))}
            </select>
          </div>
          <textarea
            value={newMeasure.content}
            onChange={(e) => setNewMeasure(prev => ({ ...prev, content: e.target.value }))}
            className="w-full px-3 py-2 bg-bg-darkest border border-border rounded text-text-primary focus:outline-none focus:border-accent-primary mb-3"
            rows={3}
            placeholder={translate("输入管控措施内容")}
          />
          <div className="flex justify-end">
            <button
              onClick={handleAddMeasure}
              disabled={mutation.busy || !newMeasure.content.trim()}
              className="px-4 py-2 bg-accent-primary text-white rounded-lg hover:bg-accent-primary/80 motion-control disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {translate("添加")}
            </button>
          </div>
        </div>
      </div>
      <MeasureNavigation onNext={onNext} onPrev={onPrev} canContinue={controlMeasures.length > 0} />
    </>
  );
}

function MeasureNavigation({ onNext, onPrev, canContinue = false }: ControlMeasuresProps & { canContinue?: boolean }) {
  return (
    <div className="flex justify-between mt-8 pt-6 border-t border-border">
      <button
        onClick={onPrev}
        className="px-6 py-2 text-sm border border-border rounded-lg text-text-secondary hover:text-text-primary hover:border-accent-primary/50 motion-control"
      >
        {translate("上一步")}
      </button>
      <button
        onClick={onNext}
        disabled={!canContinue}
        className="px-8 py-3 bg-accent-primary text-white rounded-lg font-medium hover:bg-accent-primary/80 motion-control disabled:opacity-50 disabled:cursor-not-allowed"
      >
        {translate("确认并进入下一步")}
      </button>
    </div>
  );
}

export default ControlMeasures;
