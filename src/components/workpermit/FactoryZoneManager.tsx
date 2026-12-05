import { translate } from '@/i18n/translate';
import { Presence } from '../ui/Presence';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { toast } from '../ui/Toast';
import { useBusinessOperation } from '../ui/useBusinessOperation';
import { captureCompanySession, getCompanyScopedAPI, getSessionEpoch, isCompanySessionCurrent, subscribeCompanySession } from '../../renderer/api/companySession';
import type { SessionToken } from '../../renderer/api/companySession';
import React, { useState, useEffect, useSyncExternalStore } from 'react';
import { useWorkPermitStore } from '../../store/workPermitStore';
import { FactoryZone } from '../../types';

interface FactoryZoneManagerProps {
  onSelectZone?: (zone: FactoryZone) => void;
  selectedZoneId?: string;
}

const FactoryZoneManager: React.FC<FactoryZoneManagerProps> = props => {
  const epoch = useSyncExternalStore(subscribeCompanySession, getSessionEpoch);
  return <ZoneEditor key={epoch} {...props} />;
};

function ZoneEditor({ onSelectZone, selectedZoneId }: FactoryZoneManagerProps) {
  const {
    factoryZones,
    loadFactoryZones,
    createFactoryZone,
    updateFactoryZone,
    deleteFactoryZone,
  } = useWorkPermitStore();

  const operation = useBusinessOperation();
  const [deleteTarget, setDeleteTarget] = useState<{ id: string; session: SessionToken } | null>(null);
  const [showAddForm, setShowAddForm] = useState(false);
  const [showImportDialog, setShowImportDialog] = useState(false);
  const [editingZone, setEditingZone] = useState<FactoryZone | null>(null);

  // 新区域表单
  const [newZone, setNewZone] = useState({
    zoneName: '',
    zoneType: '生产区',
    parentZoneId: '',
    description: '',
    riskLevel: 2,
  });

  const zoneTypes = ['生产区', '仓储区', '办公区', '储罐区', '公用工程区', '危险品区', '其他'];

  useEffect(() => {
    loadFactoryZones();
  }, []);

  const handleAddZone = () => operation.run(async isCurrent => {
    if (!newZone.zoneName) return;

    useWorkPermitStore.getState().clearError();
    await createFactoryZone({
      zoneName: newZone.zoneName,
      zoneType: newZone.zoneType,
      parentZoneId: newZone.parentZoneId || undefined,
      description: newZone.description,
      riskLevel: newZone.riskLevel,
    });
    if (!isCurrent()) return;
    const error = useWorkPermitStore.getState().error;
    if (error) throw new Error(error);
    toast(translate('区域已保存'), 'success');

    setNewZone({ zoneName: '', zoneType: translate('生产区'), parentZoneId: '', description: '', riskLevel: 2 });
    setShowAddForm(false);
  }, '保存失败');

  const handleUpdateZone = () => operation.run(async isCurrent => {
    if (!editingZone) return;

    useWorkPermitStore.getState().clearError();
    await updateFactoryZone(editingZone.id, {
      zoneName: newZone.zoneName,
      zoneType: newZone.zoneType,
      parentZoneId: newZone.parentZoneId || undefined,
      description: newZone.description,
      riskLevel: newZone.riskLevel,
    });
    if (!isCurrent()) return;
    const error = useWorkPermitStore.getState().error;
    if (error) throw new Error(error);
    toast(translate('区域已保存'), 'success');

    setEditingZone(null);
    setNewZone({ zoneName: '', zoneType: translate('生产区'), parentZoneId: '', description: '', riskLevel: 2 });
  }, '保存失败');

  const handleDeleteZone = () => {
    if (!deleteTarget || !isCompanySessionCurrent(deleteTarget.session) || operation.busy) return;
    const { id } = deleteTarget;
    setDeleteTarget(null);
    void operation.run(async isCurrent => {
      useWorkPermitStore.getState().clearError();
      await deleteFactoryZone(id);
      if (!isCurrent()) return;
      const error = useWorkPermitStore.getState().error;
      if (error) throw new Error(error);
    }, translate('删除失败'));
  };

  const handleImport = (kind: 'cad' | 'image' | 'json') => operation.run(async (isCurrent, token) => {
    const api = getCompanyScopedAPI(window.electronAPI, token, { allowUserCanceled: true });
    const titles = { cad: translate('选择 CAD 文件'), image: translate('选择标注数据文件'), json: translate('选择工厂地图文件') };
    const result = await api.showOpenDialog({
      title: titles[kind],
      filters: [
        kind === 'cad' ? { name: translate('CAD 文件'), extensions: ['dxf', 'json'] } : { name: translate('JSON 文件'), extensions: ['json'] },
        { name: translate('所有文件'), extensions: ['*'] },
      ],
      properties: ['openFile'],
    });
    if (!result.success || result.data.canceled || !result.data.filePaths.length || !isCurrent()) return;
    const path = result.data.filePaths[0];
    if (kind === 'cad') {
      await api.importFactoryMapCAD(path);
    } else if (kind === 'image') {
      const annotation = await api.readFile(path);
      if (!annotation.success || !isCurrent()) return;
      await api.importFactoryMapImage(annotation.data);
    } else {
      await api.importFactoryMapJson(path);
    }
    if (!isCurrent()) return;
    await loadFactoryZones();
    if (!isCurrent()) return;
    toast(translate('工厂地图已导入'), 'success');
    setShowImportDialog(false);
  }, '导入失败');

  const handleExport = () => operation.run(async (isCurrent, token) => {
    const api = getCompanyScopedAPI(window.electronAPI, token, { allowUserCanceled: true });
    const result = await api.showSaveDialog({
      title: translate('导出工厂地图'),
      defaultPath: 'factory-map.json',
      filters: [{ name: translate('JSON 文件'), extensions: ['json'] }],
    });
    if (!result.success || result.data.canceled || !result.data.filePath || !isCurrent()) return;
    await api.exportFactoryMap(result.data.filePath);
    if (isCurrent()) toast(translate('已导出：') + result.data.filePath, 'success');
  }, '导出失败');

  const getRiskLevelColor = (level: number) => {
    if (level <= 1) return 'bg-green-500';
    if (level <= 2) return 'bg-green-400';
    if (level <= 3) return 'bg-yellow-500';
    if (level <= 4) return 'bg-orange-500';
    return 'bg-red-500';
  };

  const getRiskLevelLabel = (level: number) => {
    if (level <= 1) return translate('低风险');
    if (level <= 2) return translate('较低风险');
    if (level <= 3) return translate('中等风险');
    if (level <= 4) return translate('较高风险');
    return translate('高风险');
  };

  // 构建区域树
  const buildZoneTree = (zones: FactoryZone[], parentId: string | null = null): FactoryZone[] => {
    return zones
      .filter(z => (z.parentZoneId || null) === parentId)
      .sort((a, b) => a.zoneName.localeCompare(b.zoneName));
  };

  const renderZoneTree = (zones: FactoryZone[], level: number = 0) => {
    return zones.map(zone => {
      const children = buildZoneTree(factoryZones, zone.id);
      const isSelected = selectedZoneId === zone.id;

      return (
        <div key={zone.id}>
          <div
            className={`flex items-center justify-between p-2 rounded-lg cursor-pointer transition-colors ${
              isSelected ? 'bg-accent-primary/10 border border-accent-primary' : 'hover:bg-bg-hover'
            }`}
            style={{ paddingLeft: `${level * 16 + 8}px` }}
            onClick={() => onSelectZone?.(zone)}
          >
            <div className="flex items-center gap-2">
              <div className={`w-2 h-2 rounded-full ${getRiskLevelColor(zone.riskLevel)}`} />
              <span className="text-sm text-text-primary">{zone.zoneName}</span>
              <span className="text-xs text-text-muted">({zone.zoneType})</span>
            </div>
            <div className="flex items-center gap-1">
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  setEditingZone(zone);
                  setNewZone({
                    zoneName: zone.zoneName,
                    zoneType: zone.zoneType || translate('其他'),
                    parentZoneId: zone.parentZoneId || '',
                    description: zone.description || '',
                    riskLevel: zone.riskLevel,
                  });
                }}
                className="p-1 text-text-muted hover:text-text-primary"
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M11 4H4a2 2 0 00-2 2v14a2 2 0 002 2h14a2 2 0 002-2v-7"/>
                  <path d="M18.5 2.5a2.121 2.121 0 013 3L12 15l-4 1 1-4 9.5-9.5z"/>
                </svg>
              </button>
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  setDeleteTarget({ id: zone.id, session: captureCompanySession() });
                }}
                className="p-1 text-text-muted hover:text-red-400"
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M3 6h18M19 6v14a2 2 0 01-2 2H7a2 2 0 01-2-2V6m3 0V4a2 2 0 012-2h4a2 2 0 012 2v2"/>
                </svg>
              </button>
            </div>
          </div>
          {children.length > 0 && renderZoneTree(children, level + 1)}
        </div>
      );
    });
  };

  const rootZones = buildZoneTree(factoryZones);

  return (
    <fieldset disabled={operation.busy} className="space-y-4">
      {operation.error && <p role="alert" className="motion-feedback text-sm text-danger">{operation.error}</p>}
      <ConfirmDialog open={!!deleteTarget} title={translate("删除区域")} message="确定要删除此区域吗？" confirmText="删除"
        onCancel={() => setDeleteTarget(null)} onConfirm={handleDeleteZone} />
      {/* 标题和操作栏 */}
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-medium text-text-heading">
          工厂区域 ({factoryZones.length})
        </h3>
        <div className="flex items-center gap-2">
          <button
            aria-expanded={showImportDialog} onClick={() => setShowImportDialog(true)}
            className="px-3 py-1.5 text-xs bg-bg-card text-text-secondary hover:text-text-primary hover:bg-bg-hover rounded-lg transition-colors"
          >
            {translate("导入")}
          </button>
          <button
            onClick={handleExport}
            className="px-3 py-1.5 text-xs bg-bg-card text-text-secondary hover:text-text-primary hover:bg-bg-hover rounded-lg motion-control"
          >
            {translate("导出")}
          </button>
          <button
            aria-expanded={showAddForm} onClick={() => setShowAddForm(true)}
            className="px-3 py-1.5 text-xs bg-accent-primary text-white hover:bg-accent-primary/90 rounded-lg transition-colors"
          >
            {translate("+ 添加区域")}
          </button>
        </div>
      </div>

      {/* 导入对话框 */}
      <Presence show={showImportDialog} className="p-4 bg-bg-card rounded-xl border border-border">
        <h4 className="text-sm font-medium text-text-heading mb-3">{translate("选择导入方式")}</h4>
        <div className="grid grid-cols-3 gap-3">
          <button
            onClick={() => handleImport('cad')}
            className="p-4 bg-bg-darkest rounded-xl text-center hover:bg-bg-hover motion-control"
          >
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="mx-auto mb-2 text-accent-primary">
              <path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z"/>
              <polyline points="14,2 14,8 20,8"/>
            </svg>
            <p className="text-xs font-medium text-text-primary">CAD/DWG</p>
            <p className="text-xs text-text-muted mt-1">{translate("导入 DXF 格式文件")}</p>
          </button>

          <button
            onClick={() => handleImport('image')}
            className="p-4 bg-bg-darkest rounded-xl text-center hover:bg-bg-hover motion-control"
          >
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="mx-auto mb-2 text-accent-primary">
              <rect x="3" y="3" width="18" height="18" rx="2" ry="2"/>
              <circle cx="8.5" cy="8.5" r="1.5"/>
              <polyline points="21,15 16,10 5,21"/>
            </svg>
            <p className="text-xs font-medium text-text-primary">{translate("图片标注")}</p>
            <p className="text-xs text-text-muted mt-1">{translate("导入标注数据")}</p>
          </button>

          <button
            onClick={() => handleImport('json')}
            className="p-4 bg-bg-darkest rounded-xl text-center hover:bg-bg-hover motion-control"
          >
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="mx-auto mb-2 text-accent-primary">
              <path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z"/>
              <polyline points="14,2 14,8 20,8"/>
              <line x1="16" y1="13" x2="8" y2="13"/>
              <line x1="16" y1="17" x2="8" y2="17"/>
            </svg>
            <p className="text-xs font-medium text-text-primary">{translate("JSON 导入")}</p>
            <p className="text-xs text-text-muted mt-1">{translate("导入地图数据文件")}</p>
          </button>
        </div>
        <button
          onClick={() => setShowImportDialog(false)}
          className="mt-3 w-full py-2 text-sm text-text-muted hover:text-text-primary"
        >
          {translate("取消")}
        </button>
      </Presence>

      {/* 添加/编辑区域表单 */}
      <Presence show={Boolean(showAddForm || editingZone)} className="p-4 bg-bg-card rounded-xl border border-border">
        <h4 className="text-sm font-medium text-text-heading mb-3">
          {editingZone ? '编辑区域' : '添加区域'}
        </h4>
        <div className="space-y-3">
          <input
            type="text"
            placeholder={translate("区域名称 *")}
            value={newZone.zoneName}
            onChange={e => setNewZone(prev => ({ ...prev, zoneName: e.target.value }))}
            className="w-full px-3 py-2 bg-bg-darkest border border-border rounded-lg text-text-primary text-sm"
          />

          <select
            value={newZone.zoneType}
            onChange={e => setNewZone(prev => ({ ...prev, zoneType: e.target.value }))}
            className="w-full px-3 py-2 bg-bg-darkest border border-border rounded-lg text-text-primary text-sm"
          >
            {zoneTypes.map(type => (
              <option key={type} value={type}>{type}</option>
            ))}
          </select>

          <select
            value={newZone.parentZoneId}
            onChange={e => setNewZone(prev => ({ ...prev, parentZoneId: e.target.value }))}
            className="w-full px-3 py-2 bg-bg-darkest border border-border rounded-lg text-text-primary text-sm"
          >
            <option value="">{translate("无父级区域")}</option>
            {factoryZones.map(zone => (
              <option key={zone.id} value={zone.id}>{zone.zoneName}</option>
            ))}
          </select>

          <div>
            <label className="block text-xs text-text-muted mb-1">{translate("风险等级:")} {newZone.riskLevel} - {getRiskLevelLabel(newZone.riskLevel)}</label>
            <input
              type="range"
              min="1"
              max="5"
              value={newZone.riskLevel}
              onChange={e => setNewZone(prev => ({ ...prev, riskLevel: parseInt(e.target.value) }))}
              className="w-full accent-accent-primary"
            />
          </div>

          <textarea
            placeholder={translate("描述")}
            value={newZone.description}
            onChange={e => setNewZone(prev => ({ ...prev, description: e.target.value }))}
            rows={2}
            className="w-full px-3 py-2 bg-bg-darkest border border-border rounded-lg text-text-primary text-sm"
          />

          <div className="flex justify-end gap-2">
            <button
              onClick={() => {
                setShowAddForm(false);
                setEditingZone(null);
                setNewZone({ zoneName: '', zoneType: translate('生产区'), parentZoneId: '', description: '', riskLevel: 2 });
              }}
              className="px-3 py-1.5 text-sm text-text-secondary hover:text-text-primary"
            >
              {translate("取消")}
            </button>
            <button
              onClick={editingZone ? handleUpdateZone : handleAddZone}
              disabled={!newZone.zoneName}
              className="px-3 py-1.5 text-sm bg-accent-primary text-white rounded-lg disabled:opacity-50"
            >
              {editingZone ? '更新' : '添加'}
            </button>
          </div>
        </div>
      </Presence>

      {/* 区域树 */}
      {factoryZones.length === 0 ? (
        <div className="text-center py-8 text-text-muted text-sm">
          {translate("暂无工厂区域，点击上方按钮添加或导入")}
        </div>
      ) : (
        <div className="space-y-1">
          {renderZoneTree(rootZones)}
        </div>
      )}
    </fieldset>
  );
}

export default FactoryZoneManager;
