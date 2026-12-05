import { translate } from '@/i18n/translate';
import { Presence } from '../ui/Presence';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { toast } from '../ui/Toast';
import { useBusinessOperation } from '../ui/useBusinessOperation';
import { captureCompanySession, getCompanyScopedAPI, getSessionEpoch, isCompanySessionCurrent, subscribeCompanySession } from '../../renderer/api/companySession';
import type { SessionToken } from '../../renderer/api/companySession';
import React, { useState, useEffect, useSyncExternalStore } from 'react';
import { useWorkPermitStore } from '../../store/workPermitStore';
import { EquipmentAsset } from '../../types';

interface EquipmentManagerProps {
  onSelectEquipment?: (equipment: EquipmentAsset) => void;
  selectedEquipmentId?: string;
}

const EquipmentManager: React.FC<EquipmentManagerProps> = props => {
  const epoch = useSyncExternalStore(subscribeCompanySession, getSessionEpoch);
  return <EquipmentEditor key={epoch} {...props} />;
};

function EquipmentEditor({ onSelectEquipment, selectedEquipmentId }: EquipmentManagerProps) {
  const {
    equipmentAssets,
    factoryZones,
    loadEquipmentAssets,
    loadFactoryZones,
    createEquipmentAsset,
    updateEquipmentAsset,
    deleteEquipmentAsset,
  } = useWorkPermitStore();

  const operation = useBusinessOperation();
  const [deleteTarget, setDeleteTarget] = useState<{ id: string; session: SessionToken } | null>(null);
  const [showAddForm, setShowAddForm] = useState(false);
  const [showImportDialog, setShowImportDialog] = useState(false);
  const [showExternalSync, setShowExternalSync] = useState(false);
  const [editingEquipment, setEditingEquipment] = useState<EquipmentAsset | null>(null);
  const [filterZone, setFilterZone] = useState<string>('');
  const [filterStatus, setFilterStatus] = useState<string>('');

  // 新设备表单
  const [newEquipment, setNewEquipment] = useState({
    equipmentName: '',
    equipmentCode: '',
    equipmentType: '',
    locationZoneId: '',
    status: 'normal' as EquipmentAsset['status'],
    lastMaintenanceDate: '',
    nextMaintenanceDate: '',
    description: '',
  });

  // 外部系统配置
  const [externalConfig, setExternalConfig] = useState({
    type: 'api' as 'api' | 'database' | 'file',
    endpoint: '',
    apiKey: '',
    connectionString: '',
    filePath: '',
    name: '',
  });

  const [syncResult, setSyncResult] = useState<any>(null);

  useEffect(() => {
    loadEquipmentAssets();
    loadFactoryZones();
  }, []);

  const handleAddEquipment = () => operation.run(async isCurrent => {
    if (!newEquipment.equipmentName) return;

    useWorkPermitStore.getState().clearError();
    await createEquipmentAsset({
      equipmentName: newEquipment.equipmentName,
      equipmentCode: newEquipment.equipmentCode || undefined,
      equipmentType: newEquipment.equipmentType || undefined,
      locationZoneId: newEquipment.locationZoneId || undefined,
      status: newEquipment.status,
      lastMaintenanceDate: newEquipment.lastMaintenanceDate ? new Date(newEquipment.lastMaintenanceDate).getTime() : undefined,
      nextMaintenanceDate: newEquipment.nextMaintenanceDate ? new Date(newEquipment.nextMaintenanceDate).getTime() : undefined,
      description: newEquipment.description || undefined,
    });
    if (!isCurrent()) return;
    const error = useWorkPermitStore.getState().error;
    if (error) throw new Error(error);
    toast(translate('设备已保存'), 'success');

    setNewEquipment({
      equipmentName: '',
      equipmentCode: '',
      equipmentType: '',
      locationZoneId: '',
      status: 'normal',
      lastMaintenanceDate: '',
      nextMaintenanceDate: '',
      description: '',
    });
    setShowAddForm(false);
  }, '保存失败');

  const handleUpdateEquipment = () => operation.run(async isCurrent => {
    if (!editingEquipment) return;

    useWorkPermitStore.getState().clearError();
    await updateEquipmentAsset(editingEquipment.id, {
      equipmentName: newEquipment.equipmentName,
      equipmentCode: newEquipment.equipmentCode || undefined,
      equipmentType: newEquipment.equipmentType || undefined,
      locationZoneId: newEquipment.locationZoneId || undefined,
      status: newEquipment.status,
      lastMaintenanceDate: newEquipment.lastMaintenanceDate ? new Date(newEquipment.lastMaintenanceDate).getTime() : undefined,
      nextMaintenanceDate: newEquipment.nextMaintenanceDate ? new Date(newEquipment.nextMaintenanceDate).getTime() : undefined,
      description: newEquipment.description || undefined,
    });
    if (!isCurrent()) return;
    const error = useWorkPermitStore.getState().error;
    if (error) throw new Error(error);
    toast(translate('设备已保存'), 'success');

    setEditingEquipment(null);
    setNewEquipment({
      equipmentName: '',
      equipmentCode: '',
      equipmentType: '',
      locationZoneId: '',
      status: 'normal',
      lastMaintenanceDate: '',
      nextMaintenanceDate: '',
      description: '',
    });
  }, '保存失败');

  const handleDeleteEquipment = () => {
    if (!deleteTarget || !isCompanySessionCurrent(deleteTarget.session) || operation.busy) return;
    const { id } = deleteTarget;
    setDeleteTarget(null);
    void operation.run(async isCurrent => {
      useWorkPermitStore.getState().clearError();
      await deleteEquipmentAsset(id);
      if (!isCurrent()) return;
      const error = useWorkPermitStore.getState().error;
      if (error) throw new Error(error);
    }, translate('删除失败'));
  };

  const handleImportFile = () => operation.run(async (isCurrent, token) => {
    const api = getCompanyScopedAPI(window.electronAPI, token, { allowUserCanceled: true });
    const result = await api.showOpenDialog({
      title: translate('选择设备数据文件'),
      filters: [
        { name: translate('支持的格式'), extensions: ['json', 'csv', 'xlsx'] },
        { name: translate('JSON 文件'), extensions: ['json'] },
        { name: translate('CSV 文件'), extensions: ['csv'] },
        { name: translate('Excel 文件'), extensions: ['xlsx'] },
      ],
      properties: ['openFile'],
    });
    if (!result.success || result.data.canceled || !result.data.filePaths.length || !isCurrent()) return;
    const imported = await api.importEquipmentData(result.data.filePaths[0]);
    if (!imported.success || !isCurrent()) return;
    const count = Array.isArray(imported.data) ? imported.data.length : 0;
    await loadEquipmentAssets();
    if (!isCurrent()) return;
    toast(translate('成功导入 ') + count + translate(' 个设备'), 'success');
    setShowImportDialog(false);
  }, '导入失败');

  const handleExport = (format: 'json' | 'csv' | 'xlsx') => operation.run(async (isCurrent, token) => {
    const api = getCompanyScopedAPI(window.electronAPI, token, { allowUserCanceled: true });
    const result = await api.showSaveDialog({
      title: translate('导出设备数据'),
      defaultPath: 'equipment-data.' + format,
      filters: [{ name: format.toUpperCase() + translate(' 文件'), extensions: [format] }],
    });
    if (!result.success || result.data.canceled || !result.data.filePath || !isCurrent()) return;
    await api.exportEquipmentData(result.data.filePath, format);
    if (isCurrent()) toast(translate('已导出：') + result.data.filePath, 'success');
  }, '导出失败');

  const handleSyncExternal = () => operation.run(async (isCurrent, token) => {
    setSyncResult(null);
    const api = getCompanyScopedAPI(window.electronAPI, token);
    const result = await api.syncEquipmentExternal({
      ...externalConfig,
      id: 'external-' + Date.now(),
      enabled: true,
    });
    if (!isCurrent()) return;
    if (!result.data) throw new Error(translate('未收到同步结果'));
    setSyncResult(result.data);
    await loadEquipmentAssets();
    if (isCurrent() && result.data.success) {
      toast(translate('同步成功：导入 ') + result.data.imported + translate(' 个，更新 ') + result.data.updated + translate(' 个'), 'success');
    }
  }, '同步失败');

  const handleSelectFile = () => operation.run(async (isCurrent, token) => {
    const api = getCompanyScopedAPI(window.electronAPI, token, { allowUserCanceled: true });
    const result = await api.showOpenDialog({
      title: translate('选择数据文件'),
      filters: [{ name: translate('数据文件'), extensions: ['json', 'csv', 'xlsx'] }],
      properties: ['openFile'],
    });
    if (!result.success || result.data.canceled || !result.data.filePaths.length || !isCurrent()) return;
    setExternalConfig(prev => ({ ...prev, filePath: result.data.filePaths[0] }));
  }, '选择文件失败');

  const getStatusColor = (status: EquipmentAsset['status']) => {
    switch (status) {
      case 'normal': return 'bg-green-500/10 text-green-400';
      case 'maintenance': return 'bg-yellow-500/10 text-yellow-400';
      case 'out_of_service': return 'bg-red-500/10 text-red-400';
      default: return 'bg-gray-500/10 text-gray-400';
    }
  };

  const getStatusLabel = (status: EquipmentAsset['status']) => {
    switch (status) {
      case 'normal': return translate('正常');
      case 'maintenance': return translate('维护中');
      case 'out_of_service': return translate('停用');
      default: return translate('未知');
    }
  };

  const getZoneName = (zoneId: string) => {
    const zone = factoryZones.find(z => z.id === zoneId);
    return zone?.zoneName || '-';
  };

  // 过滤设备列表
  const filteredEquipment = equipmentAssets.filter(e => {
    if (filterZone && e.locationZoneId !== filterZone) return false;
    if (filterStatus && e.status !== filterStatus) return false;
    return true;
  });

  return (
    <fieldset disabled={operation.busy} className="space-y-4">
      {operation.error && <p role="alert" className="motion-feedback text-sm text-danger">{operation.error}</p>}
      <ConfirmDialog open={!!deleteTarget} title={translate("删除设备")} message="确定要删除此设备吗？" confirmText="删除"
        onCancel={() => setDeleteTarget(null)} onConfirm={handleDeleteEquipment} />
      {/* 标题和操作栏 */}
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-medium text-text-heading">
          设备台账 ({filteredEquipment.length})
        </h3>
        <div className="flex items-center gap-2">
          <button
            aria-expanded={showImportDialog} onClick={() => setShowImportDialog(true)}
            className="px-3 py-1.5 text-xs bg-bg-card text-text-secondary hover:text-text-primary hover:bg-bg-hover rounded-lg transition-colors"
          >
            {translate("导入")}
          </button>
          <button
            aria-expanded={showExternalSync} onClick={() => setShowExternalSync(true)}
            className="px-3 py-1.5 text-xs bg-bg-card text-text-secondary hover:text-text-primary hover:bg-bg-hover rounded-lg transition-colors"
          >
            {translate("外部同步")}
          </button>
          <button
            aria-expanded={showAddForm} onClick={() => setShowAddForm(true)}
            className="px-3 py-1.5 text-xs bg-accent-primary text-white hover:bg-accent-primary/90 rounded-lg transition-colors"
          >
            {translate("+ 添加设备")}
          </button>
        </div>
      </div>

      {/* 筛选器 */}
      <div className="flex gap-2">
        <select
          value={filterZone}
          onChange={e => setFilterZone(e.target.value)}
          className="flex-1 px-3 py-1.5 bg-bg-dark border border-border rounded-lg text-text-primary text-xs"
        >
          <option value="">{translate("所有区域")}</option>
          {factoryZones.map(zone => (
            <option key={zone.id} value={zone.id}>{zone.zoneName}</option>
          ))}
        </select>
        <select
          value={filterStatus}
          onChange={e => setFilterStatus(e.target.value)}
          className="flex-1 px-3 py-1.5 bg-bg-dark border border-border rounded-lg text-text-primary text-xs"
        >
          <option value="">{translate("所有状态")}</option>
          <option value="normal">{translate("正常")}</option>
          <option value="maintenance">{translate("维护中")}</option>
          <option value="out_of_service">{translate("停用")}</option>
        </select>
      </div>

      {/* 导入对话框 */}
      <Presence show={showImportDialog} className="p-4 bg-bg-card rounded-xl border border-border">
        <h4 className="text-sm font-medium text-text-heading mb-3">{translate("导入设备数据")}</h4>
        <p className="text-xs text-text-muted mb-3">
          {translate("支持 JSON、CSV、Excel 格式的设备数据文件")}
        </p>
        <div className="flex gap-2">
          <button
            onClick={handleImportFile}
            className="flex-1 py-3 bg-accent-primary text-white rounded-lg text-sm font-medium"
          >
            {translate("选择文件导入")}
          </button>
          <button
            onClick={() => setShowImportDialog(false)}
            className="px-4 py-3 bg-bg-dark text-text-secondary rounded-lg text-sm"
          >
            {translate("取消")}
          </button>
        </div>
      </Presence>

      {/* 外部系统同步对话框 */}
      <Presence show={showExternalSync} className="p-4 bg-bg-card rounded-xl border border-border">
        <h4 className="text-sm font-medium text-text-heading mb-3">{translate("外部系统同步")}</h4>

        <div className="space-y-3">
          <div>
            <label className="block text-xs text-text-muted mb-1">{translate("系统名称")}</label>
            <input
              type="text"
              value={externalConfig.name}
              onChange={e => setExternalConfig(prev => ({ ...prev, name: e.target.value }))}
              placeholder={translate("设备管理系统")}
              className="w-full px-3 py-2 bg-bg-darkest border border-border rounded-lg text-text-primary text-sm"
            />
          </div>

          <div>
            <label className="block text-xs text-text-muted mb-1">{translate("连接类型")}</label>
            <select
              value={externalConfig.type}
              onChange={e => setExternalConfig(prev => ({ ...prev, type: e.target.value as any }))}
              className="w-full px-3 py-2 bg-bg-darkest border border-border rounded-lg text-text-primary text-sm"
            >
              <option value="api">{translate("API 接口")}</option>
              <option value="file">{translate("数据文件")}</option>
              <option value="database">{translate("数据库")}</option>
            </select>
          </div>

          {externalConfig.type === 'api' && (
            <>
              <div>
                <label className="block text-xs text-text-muted mb-1">{translate("API 端点")}</label>
                <input
                  type="text"
                  value={externalConfig.endpoint}
                  onChange={e => setExternalConfig(prev => ({ ...prev, endpoint: e.target.value }))}
                  placeholder="https://api.example.com/equipment"
                  className="w-full px-3 py-2 bg-bg-darkest border border-border rounded-lg text-text-primary text-sm"
                />
              </div>
              <div>
                <label className="block text-xs text-text-muted mb-1">API Key</label>
                <input
                  type="password"
                  value={externalConfig.apiKey}
                  onChange={e => setExternalConfig(prev => ({ ...prev, apiKey: e.target.value }))}
                  placeholder={translate("可选")}
                  className="w-full px-3 py-2 bg-bg-darkest border border-border rounded-lg text-text-primary text-sm"
                />
              </div>
            </>
          )}

          {externalConfig.type === 'file' && (
            <div>
              <label className="block text-xs text-text-muted mb-1">{translate("文件路径")}</label>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={externalConfig.filePath}
                  readOnly
                  className="flex-1 px-3 py-2 bg-bg-darkest border border-border rounded-lg text-text-primary text-sm"
                  placeholder={translate("选择文件...")}
                />
                <button
                  onClick={handleSelectFile}
                  className="px-3 py-2 bg-bg-dark border border-border text-text-secondary rounded-lg text-sm"
                >
                  {translate("浏览")}
                </button>
              </div>
            </div>
          )}

          {externalConfig.type === 'database' && (
            <div>
              <label className="block text-xs text-text-muted mb-1">{translate("连接字符串")}</label>
              <input
                type="text"
                value={externalConfig.connectionString}
                onChange={e => setExternalConfig(prev => ({ ...prev, connectionString: e.target.value }))}
                placeholder="mysql://user:pass@host:port/database"
                className="w-full px-3 py-2 bg-bg-darkest border border-border rounded-lg text-text-primary text-sm"
              />
            </div>
          )}

          {syncResult && (
            <div role={syncResult.success ? undefined : 'alert'} className={`p-3 rounded-lg text-xs ${syncResult.success ? 'bg-green-500/10 text-green-400' : 'bg-yellow-500/10 text-yellow-400'}`}>
              <p>{translate("导入:")} {syncResult.imported} {translate("| 更新:")} {syncResult.updated} {translate("| 失败:")} {syncResult.failed}</p>
              {syncResult.errors.length > 0 && (
                <ul className="mt-1 list-disc list-inside">
                  {syncResult.errors.slice(0, 3).map((err: string, i: number) => (
                    <li key={i}>{err}</li>
                  ))}
                </ul>
              )}
            </div>
          )}

          <div className="flex gap-2">
            <button
              onClick={handleSyncExternal}
              className="flex-1 py-2 bg-accent-primary text-white rounded-lg text-sm font-medium"
            >
              {translate("开始同步")}
            </button>
            <button
              onClick={() => {
                setShowExternalSync(false);
                setSyncResult(null);
              }}
              className="px-4 py-2 bg-bg-dark text-text-secondary rounded-lg text-sm"
            >
              {translate("关闭")}
            </button>
          </div>
        </div>
      </Presence>

      {/* 添加/编辑设备表单 */}
      <Presence show={Boolean(showAddForm || editingEquipment)} className="p-4 bg-bg-card rounded-xl border border-border">
        <h4 className="text-sm font-medium text-text-heading mb-3">
          {editingEquipment ? '编辑设备' : '添加设备'}
        </h4>
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <input
              type="text"
              placeholder={translate("设备名称 *")}
              value={newEquipment.equipmentName}
              onChange={e => setNewEquipment(prev => ({ ...prev, equipmentName: e.target.value }))}
              className="px-3 py-2 bg-bg-darkest border border-border rounded-lg text-text-primary text-sm"
            />
            <input
              type="text"
              placeholder={translate("设备编号")}
              value={newEquipment.equipmentCode}
              onChange={e => setNewEquipment(prev => ({ ...prev, equipmentCode: e.target.value }))}
              className="px-3 py-2 bg-bg-darkest border border-border rounded-lg text-text-primary text-sm"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <input
              type="text"
              placeholder={translate("设备类型")}
              value={newEquipment.equipmentType}
              onChange={e => setNewEquipment(prev => ({ ...prev, equipmentType: e.target.value }))}
              className="px-3 py-2 bg-bg-darkest border border-border rounded-lg text-text-primary text-sm"
            />
            <select
              value={newEquipment.locationZoneId}
              onChange={e => setNewEquipment(prev => ({ ...prev, locationZoneId: e.target.value }))}
              className="px-3 py-2 bg-bg-darkest border border-border rounded-lg text-text-primary text-sm"
            >
              <option value="">{translate("选择区域")}</option>
              {factoryZones.map(zone => (
                <option key={zone.id} value={zone.id}>{zone.zoneName}</option>
              ))}
            </select>
          </div>

          <select
            value={newEquipment.status}
            onChange={e => setNewEquipment(prev => ({ ...prev, status: e.target.value as EquipmentAsset['status'] }))}
            className="w-full px-3 py-2 bg-bg-darkest border border-border rounded-lg text-text-primary text-sm"
          >
            <option value="normal">{translate("正常")}</option>
            <option value="maintenance">{translate("维护中")}</option>
            <option value="out_of_service">{translate("停用")}</option>
          </select>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs text-text-muted mb-1">{translate("上次维护日期")}</label>
              <input
                type="date"
                value={newEquipment.lastMaintenanceDate}
                onChange={e => setNewEquipment(prev => ({ ...prev, lastMaintenanceDate: e.target.value }))}
                className="w-full px-3 py-2 bg-bg-darkest border border-border rounded-lg text-text-primary text-sm"
              />
            </div>
            <div>
              <label className="block text-xs text-text-muted mb-1">{translate("下次维护日期")}</label>
              <input
                type="date"
                value={newEquipment.nextMaintenanceDate}
                onChange={e => setNewEquipment(prev => ({ ...prev, nextMaintenanceDate: e.target.value }))}
                className="w-full px-3 py-2 bg-bg-darkest border border-border rounded-lg text-text-primary text-sm"
              />
            </div>
          </div>

          <textarea
            placeholder={translate("描述")}
            value={newEquipment.description}
            onChange={e => setNewEquipment(prev => ({ ...prev, description: e.target.value }))}
            rows={2}
            className="w-full px-3 py-2 bg-bg-darkest border border-border rounded-lg text-text-primary text-sm"
          />

          <div className="flex justify-end gap-2">
            <button
              onClick={() => {
                setShowAddForm(false);
                setEditingEquipment(null);
                setNewEquipment({
                  equipmentName: '',
                  equipmentCode: '',
                  equipmentType: '',
                  locationZoneId: '',
                  status: 'normal',
                  lastMaintenanceDate: '',
                  nextMaintenanceDate: '',
                  description: '',
                });
              }}
              className="px-3 py-1.5 text-sm text-text-secondary hover:text-text-primary"
            >
              {translate("取消")}
            </button>
            <button
              onClick={editingEquipment ? handleUpdateEquipment : handleAddEquipment}
              disabled={!newEquipment.equipmentName}
              className="px-3 py-1.5 text-sm bg-accent-primary text-white rounded-lg disabled:opacity-50"
            >
              {editingEquipment ? '更新' : '添加'}
            </button>
          </div>
        </div>
      </Presence>

      {/* 设备列表 */}
      {filteredEquipment.length === 0 ? (
        <div className="text-center py-8 text-text-muted text-sm">
          {translate("暂无设备数据，点击上方按钮添加或导入")}
        </div>
      ) : (
        <div className="space-y-2">
          {filteredEquipment.map(equipment => (
            <div
              key={equipment.id}
              className={`p-3 bg-bg-card rounded-xl cursor-pointer transition-colors ${
                selectedEquipmentId === equipment.id
                  ? 'border border-accent-primary'
                  : 'border border-transparent hover:border-border'
              }`}
              onClick={() => onSelectEquipment?.(equipment)}
            >
              <div className="flex items-center justify-between mb-2">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-medium text-text-primary">{equipment.equipmentName}</span>
                  {equipment.equipmentCode && (
                    <span className="text-xs text-text-muted">({equipment.equipmentCode})</span>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <span className={`text-xs px-2 py-0.5 rounded-full ${getStatusColor(equipment.status)}`}>
                    {getStatusLabel(equipment.status)}
                  </span>
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      setEditingEquipment(equipment);
                      setNewEquipment({
                        equipmentName: equipment.equipmentName,
                        equipmentCode: equipment.equipmentCode || '',
                        equipmentType: equipment.equipmentType || '',
                        locationZoneId: equipment.locationZoneId || '',
                        status: equipment.status,
                        lastMaintenanceDate: equipment.lastMaintenanceDate ? new Date(equipment.lastMaintenanceDate).toISOString().split('T')[0] : '',
                        nextMaintenanceDate: equipment.nextMaintenanceDate ? new Date(equipment.nextMaintenanceDate).toISOString().split('T')[0] : '',
                        description: equipment.description || '',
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
                      setDeleteTarget({ id: equipment.id, session: captureCompanySession() });
                    }}
                    className="p-1 text-text-muted hover:text-red-400"
                  >
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                      <path d="M3 6h18M19 6v14a2 2 0 01-2 2H7a2 2 0 01-2-2V6m3 0V4a2 2 0 012-2h4a2 2 0 012 2v2"/>
                    </svg>
                  </button>
                </div>
              </div>

              <div className="flex items-center gap-4 text-xs text-text-muted">
                {equipment.equipmentType && <span>{translate("类型:")} {equipment.equipmentType}</span>}
                {equipment.locationZoneId && <span>{translate("区域:")} {getZoneName(equipment.locationZoneId)}</span>}
              </div>

              {(equipment.lastMaintenanceDate || equipment.nextMaintenanceDate) && (
                <div className="flex items-center gap-4 text-xs text-text-muted mt-1">
                  {equipment.lastMaintenanceDate && (
                    <span>{translate("上次维护:")} {new Date(equipment.lastMaintenanceDate).toLocaleDateString()}</span>
                  )}
                  {equipment.nextMaintenanceDate && (
                    <span>{translate("下次维护:")} {new Date(equipment.nextMaintenanceDate).toLocaleDateString()}</span>
                  )}
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {/* 导出按钮 */}
      <div className="flex gap-2">
        <button
          onClick={() => handleExport('json')}
          className="flex-1 py-2 bg-bg-card text-text-secondary hover:text-text-primary hover:bg-bg-hover rounded-lg text-sm transition-colors"
        >
          {translate("导出 JSON")}
        </button>
        <button
          onClick={() => handleExport('csv')}
          className="flex-1 py-2 bg-bg-card text-text-secondary hover:text-text-primary hover:bg-bg-hover rounded-lg text-sm transition-colors"
        >
          {translate("导出 CSV")}
        </button>
        <button
          onClick={() => handleExport('xlsx')}
          className="flex-1 py-2 bg-bg-card text-text-secondary hover:text-text-primary hover:bg-bg-hover rounded-lg text-sm transition-colors"
        >
          {translate("导出 Excel")}
        </button>
      </div>
    </fieldset>
  );
}

export default EquipmentManager;
