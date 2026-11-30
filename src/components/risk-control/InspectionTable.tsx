import { RegulationScopeDetails } from '../RegulationScopeDialog';
import RecordInspection from '../remediation/RecordInspection';
import React, { useState, useLayoutEffect, useRef } from 'react';
import { useDualPreventionStore, type InspectionItem, type RiskItem } from '../../store/dualPreventionStore';
import RiskFollowupCandidatePanel from './RiskFollowupCandidatePanel';
import { followupSelectClass, RiskFollowupSelection } from './RiskFollowupSelection';
import { useFollowupMutation, useFollowupRows } from './useFollowupRows';

// 排查频次配置
const FREQUENCY_LEVELS = [
  { value: 'daily', label: '每日排查', color: 'bg-red-500/10 text-red-500', description: '班前/班后' },
  { value: 'weekly', label: '每周排查', color: 'bg-orange-500/10 text-orange-500', description: '班组级' },
  { value: 'monthly', label: '每月排查', color: 'bg-yellow-500/10 text-yellow-500', description: '车间级' },
  { value: 'quarterly', label: '季度排查', color: 'bg-blue-500/10 text-blue-500', description: '公司级' },
  { value: 'yearly', label: '年度排查', color: 'bg-purple-500/10 text-purple-500', description: '公司级' },
];

// 管控层级配置
const CONTROL_LEVELS = [
  { value: 'post', label: '岗位级', color: 'text-blue-500' },
  { value: 'team', label: '班组级', color: 'text-yellow-500' },
  { value: 'workshop', label: '车间级', color: 'text-orange-500' },
  { value: 'company', label: '公司级', color: 'text-red-500' },
];

interface InspectionTableProps {
  onNext: () => void;
  onPrev: () => void;
}

const InspectionTable: React.FC<InspectionTableProps> = ({ onNext, onPrev }) => {
  const { exportInspectionExcel, exportPdfReport } = useDualPreventionStore();

  const [exportBusy, setExportBusy] = useState(false);
  const handleExportExcel = async () => {
    if (exportBusy) return;
    setExportBusy(true);
    try {
      const path = await exportInspectionExcel();
      if (path) alert(`已导出：${path}`);
    } catch (error) {
      alert(`导出失败：${error.message}`);
    } finally {
      setExportBusy(false);
    }
  };

  // 导出PDF报告
  const [pdfBusy, setPdfBusy] = useState(false);
  const pdfPending = useRef(false);
  const pdfMounted = useRef(false);
  useLayoutEffect(() => {
    pdfMounted.current = true;
    return () => { pdfMounted.current = false; };
  }, []);

  const handleExportPdf = async () => {
    if (pdfPending.current) return;
    pdfPending.current = true;
    setPdfBusy(true);
    try {
      const path = await exportPdfReport();
      if (pdfMounted.current && path) alert(`已导出：${path}`);
    } catch (error: any) {
      if (pdfMounted.current) alert(`导出失败：${error.message}`);
    } finally {
      pdfPending.current = false;
      if (pdfMounted.current) setPdfBusy(false);
    }
  };

  return (
    <div className="max-w-6xl mx-auto p-6">
      <h2 className="text-2xl font-bold text-text-heading mb-6">隐患排查表生成</h2>
      <div className="flex flex-wrap gap-2 mb-4">
        <button
          onClick={handleExportExcel}
          disabled={exportBusy}
          className="px-4 py-2 border border-border rounded-lg text-text-secondary hover:text-text-primary hover:border-accent-primary/50 motion-control disabled:opacity-50 disabled:cursor-not-allowed"
        >
          导出企业隐患排查表 XLSX
        </button>
        <button
          onClick={handleExportPdf}
          disabled={pdfBusy}
          className="px-4 py-2 border border-border rounded-lg text-text-secondary hover:text-text-primary hover:border-accent-primary/50 motion-control disabled:opacity-50 disabled:cursor-not-allowed"
        >
          导出PDF报告
        </button>
      </div>

      <RiskFollowupSelection>
        {risk => <RiskInspection selectedRiskItem={risk} />}
      </RiskFollowupSelection>

      {/* 底部按钮 */}
      <div className="flex justify-between mt-8 pt-6 border-t border-border">
        <button
          onClick={onPrev}
          className="px-6 py-2 text-sm border border-border rounded-lg text-text-secondary hover:text-text-primary hover:border-accent-primary/50 motion-control"
        >
          上一步
        </button>
        <button
          onClick={onNext}
          className="px-8 py-3 bg-accent-primary text-white rounded-lg font-medium hover:bg-accent-primary/80 motion-control"
        >
          完成
        </button>
      </div>
    </div>
  );
};

const emptyItem = {
  frequency: 'daily',
  controlLevel: 'post',
  content: '',
  standard: '',
  method: '',
};

function RiskInspection({ selectedRiskItem }: { selectedRiskItem: RiskItem & { id: number } }) {
  const { loadInspectionItems, loadControlMeasures, addInspectionItem, deleteInspectionItem } = useDualPreventionStore();
  const { rows: inspectionItems, loading, error, refresh } = useFollowupRows(selectedRiskItem.id, loadInspectionItems);
  const sourceMeasures = useFollowupRows(selectedRiskItem.id, loadControlMeasures);
  const mutation = useFollowupMutation(refresh);
  const [sourceMeasureId, setSourceMeasureId] = useState<number | null>(null);
  const sourceMeasure = sourceMeasures.rows.find(measure => measure.id === sourceMeasureId);
  const [activeFrequency, setActiveFrequency] = useState<string>('daily');
  const [newItem, setNewItem] = useState(emptyItem);

  const getFrequencyConfig = (frequency: string) => {
    return FREQUENCY_LEVELS.find(f => f.value === frequency) || FREQUENCY_LEVELS[0];
  };

  const getControlLevelConfig = (level: string) => {
    return CONTROL_LEVELS.find(l => l.value === level) || CONTROL_LEVELS[0];
  };

  const handleAddItem = async () => {
    if (!newItem.content.trim() || !newItem.standard.trim()) return;

    const item: Omit<InspectionItem, 'companyId'> = {
      riskItemId: selectedRiskItem.id,
      frequency: newItem.frequency as InspectionItem['frequency'],
      controlLevel: newItem.controlLevel as InspectionItem['controlLevel'],
      content: newItem.content.trim(),
      standard: newItem.standard.trim(),
      method: newItem.method.trim() || undefined,
      responsibleRole: getControlLevelConfig(newItem.controlLevel).label,
    };

    await mutation.run(() => addInspectionItem(item), () => {
      setNewItem(current => current === newItem ? emptyItem : current);
      setActiveFrequency(item.frequency);
    });
  };

  const handleDeleteItem = async (id: number) => {
    if (window.confirm('确定要删除这条排查项吗？')) {
      await mutation.run(() => deleteInspectionItem(id));
    }
  };

  // 按频次分组排查项
  const groupedItems = FREQUENCY_LEVELS.reduce((acc, freq) => {
    acc[freq.value] = inspectionItems.filter(item => item.frequency === freq.value);
    return acc;
  }, {} as Record<string, InspectionItem[]>);

  // 排查统计
  const inspectionStats = {
    total: inspectionItems.length,
    daily: groupedItems.daily?.length || 0,
    weekly: groupedItems.weekly?.length || 0,
    monthly: groupedItems.monthly?.length || 0,
    quarterly: groupedItems.quarterly?.length || 0,
    yearly: groupedItems.yearly?.length || 0,
  };

  return (
    <>
      <label className="block p-4 mb-3 bg-bg-dark rounded-lg text-sm text-text-secondary">
        来源管控措施
        <select
          className={followupSelectClass}
          value={sourceMeasure?.id ?? ''}
          onChange={event => setSourceMeasureId(event.target.value ? Number(event.target.value) : null)}
          disabled={sourceMeasures.loading || !sourceMeasures.rows.length}
        >
          <option value="">选择来源管控措施</option>
          {sourceMeasures.rows.map(measure => <option key={measure.id} value={measure.id}>{measure.content}</option>)}
        </select>
      </label>
      {sourceMeasures.loading && <p role="status" className="motion-feedback text-text-muted mb-3">正在加载来源管控措施…</p>}
      {sourceMeasures.error && (
        <p className="motion-feedback text-danger mb-3">
          <span role="alert">{sourceMeasures.error}</span>{' '}
          <button type="button" className="motion-control min-h-8 underline" onClick={() => void sourceMeasures.refresh()}>重试</button>
        </p>
      )}
      <RiskFollowupCandidatePanel
        key={sourceMeasure?.id ?? 'none'}
        kind="inspection"
        input={sourceMeasure?.id != null
          ? { kind: 'inspection', riskId: selectedRiskItem.id, controlMeasureId: sourceMeasure.id }
          : undefined}
        blockedReason={!sourceMeasures.loading && !sourceMeasures.error && !sourceMeasures.rows.length
          ? '此风险暂无已保存的管控措施。'
          : undefined}
        sourceContent={sourceMeasure?.content}
        refresh={refresh}
        onAdopt={candidate => { if (candidate.kind === 'inspection') setActiveFrequency(candidate.frequency); }}
      />
      {loading && <p role="status" className="motion-feedback text-text-muted mb-3">正在加载排查项…</p>}
      {error && (
        <p className="motion-feedback text-danger mb-3">
          <span role="alert">{error}</span>{' '}
          <button type="button" className="motion-control min-h-8 underline" onClick={() => void refresh()}>重试</button>
        </p>
      )}
      {mutation.error && <p role="alert" className="motion-feedback text-red-500 mb-3">{mutation.error}</p>}

      {/* 统计卡片 */}
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,5.5rem),1fr))] gap-3 mb-6">
        <div className="p-3 bg-bg-dark rounded-lg text-center">
          <div className="text-xl font-bold text-text-heading">{inspectionStats.total}</div>
          <div className="text-xs text-text-muted">总排查项</div>
        </div>
        {FREQUENCY_LEVELS.map(freq => (
          <div key={freq.value} className={`p-3 rounded-lg text-center ${freq.color}`}>
            <div className="text-xl font-bold">{inspectionStats[freq.value as keyof typeof inspectionStats]}</div>
            <div className="text-xs">{freq.label.replace('排查', '')}</div>
          </div>
        ))}
      </div>

      {/* 频次切换标签 */}
      <div className="flex flex-wrap gap-2 mb-4">
        {FREQUENCY_LEVELS.map(freq => (
          <button
            key={freq.value}
            aria-pressed={activeFrequency === freq.value}
            onClick={() => setActiveFrequency(freq.value)}
            className={`px-4 py-2 rounded-lg text-sm transition-colors ${
              activeFrequency === freq.value
                ? `${freq.color} font-medium`
                : 'text-text-muted hover:text-text-primary hover:bg-bg-hover'
            }`}
          >
            {freq.label}
            <span className="ml-1 text-xs">({groupedItems[freq.value]?.length || 0})</span>
          </button>
        ))}
      </div>

      {/* 排查项列表 */}
      <div className="space-y-4">
        {/* 风险条目信息 */}
        <div className="p-4 bg-bg-dark rounded-lg">
          <h3 className="text-sm font-medium text-text-heading mb-1">关联风险</h3>
          <p className="text-sm text-text-muted">{selectedRiskItem.hazardSource}</p>
          <p className="text-xs text-text-muted mt-1">事故类型：{selectedRiskItem.accidentType}</p>
        </div>

        {/* 当前频次的排查项 */}
        <div className="motion-content space-y-3" key={activeFrequency}>
          <h3 className="text-lg font-semibold text-text-heading">
            {getFrequencyConfig(activeFrequency).label}
            <span className="text-sm font-normal text-text-muted ml-2">
              {getFrequencyConfig(activeFrequency).description}
            </span>
          </h3>

          {(groupedItems[activeFrequency] || []).length === 0 ? (
            <div className="flex flex-col items-center justify-center py-8 text-center">
              <p className="text-sm text-text-muted mb-4">暂无{getFrequencyConfig(activeFrequency).label}项</p>
            </div>
          ) : (
            <div className="space-y-2">
              {(groupedItems[activeFrequency] || []).map(item => {
                const controlConfig = getControlLevelConfig(item.controlLevel);

                return (
                  <div
                    key={item.id}
                    className="p-4 bg-bg-dark rounded-lg border border-border"
                  >
                    <div className="flex items-start justify-between mb-2">
                      <div className="flex items-center gap-2">
                        <span className={`text-xs font-medium ${controlConfig.color}`}>
                          {controlConfig.label}
                        </span>
                        {item.responsibleRole && (
                          <span className="text-xs text-text-muted">{item.responsibleRole}</span>
                        )}
                      </div>
                      <button
                        onClick={() => handleDeleteItem(item.id!)}
                        disabled={mutation.busy}
                        aria-label="删除排查项"
                        className="p-1 text-text-muted hover:text-red-500 transition-colors"
                      >
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                          <line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>
                        </svg>
                      </button>
                    </div>

                    <div className="space-y-2">
                      <div>
                        <label className="block text-xs text-text-muted mb-1">排查内容</label>
                        <p className="text-sm text-text-primary">{item.content}</p>
                        {item.regulationScope && <RegulationScopeDetails scope={item.regulationScope} label="采纳时法规依据" />}
                        <RecordInspection key={item.id} id={item.id!} />
                      </div>
                      <div>
                        <label className="block text-xs text-text-muted mb-1">排查标准</label>
                        <p className="text-sm text-text-primary">{item.standard}</p>
                      </div>
                      {item.sourceControlMeasureContent && (
                        <div>
                          <span className="block text-xs text-text-muted mb-1">
                            来源管控措施{item.sourceControlMeasureId != null ? ` #${item.sourceControlMeasureId}` : ''}
                          </span>
                          <p className="text-sm text-text-primary">{item.sourceControlMeasureContent}</p>
                        </div>
                      )}
                      {item.method && (
                        <div>
                          <label className="block text-xs text-text-muted mb-1">排查方式</label>
                          <p className="text-sm text-text-primary">{item.method}</p>
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* 添加新排查项 */}
        <div className="mt-6 p-4 bg-bg-dark rounded-lg">
          <h4 className="text-sm font-medium text-text-heading mb-3">添加排查项</h4>
          <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,10rem),1fr))] gap-3 mb-3">
            <select
              value={newItem.frequency}
              onChange={(e) => setNewItem(prev => ({ ...prev, frequency: e.target.value }))}
              className="px-3 py-2 bg-bg-darkest border border-border rounded text-text-primary focus:outline-none focus:border-accent-primary"
            >
              {FREQUENCY_LEVELS.map(f => (
                <option key={f.value} value={f.value}>{f.label}</option>
              ))}
            </select>
            <select
              value={newItem.controlLevel}
              onChange={(e) => setNewItem(prev => ({ ...prev, controlLevel: e.target.value }))}
              className="px-3 py-2 bg-bg-darkest border border-border rounded text-text-primary focus:outline-none focus:border-accent-primary"
            >
              {CONTROL_LEVELS.map(l => (
                <option key={l.value} value={l.value}>{l.label}</option>
              ))}
            </select>
          </div>
          <div className="space-y-3 mb-3">
            <textarea
              value={newItem.content}
              onChange={(e) => setNewItem(prev => ({ ...prev, content: e.target.value }))}
              className="w-full px-3 py-2 bg-bg-darkest border border-border rounded text-text-primary focus:outline-none focus:border-accent-primary"
              rows={2}
              placeholder="排查内容"
            />
            <textarea
              value={newItem.standard}
              onChange={(e) => setNewItem(prev => ({ ...prev, standard: e.target.value }))}
              className="w-full px-3 py-2 bg-bg-darkest border border-border rounded text-text-primary focus:outline-none focus:border-accent-primary"
              rows={2}
              placeholder="排查标准"
            />
            <input
              type="text"
              value={newItem.method}
              onChange={(e) => setNewItem(prev => ({ ...prev, method: e.target.value }))}
              className="w-full px-3 py-2 bg-bg-darkest border border-border rounded text-text-primary focus:outline-none focus:border-accent-primary"
              placeholder="排查方式（选填）"
            />
          </div>
          <div className="flex justify-end">
            <button
              onClick={handleAddItem}
              disabled={mutation.busy || !newItem.content.trim() || !newItem.standard.trim()}
              className="px-4 py-2 bg-accent-primary text-white rounded-lg hover:bg-accent-primary/80 motion-control disabled:opacity-50 disabled:cursor-not-allowed"
            >
              添加
            </button>
          </div>
        </div>
      </div>
    </>
  );
}

export default InspectionTable;
