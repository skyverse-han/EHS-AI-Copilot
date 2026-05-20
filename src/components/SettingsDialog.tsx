import React, { useState, useEffect, useCallback } from 'react';
import { useSettingsStore } from '../store/settingsStore';
import { useRegulationStore } from '../store/regulationStore';
import { useUIStore } from '../store/uiStore';
import { useCompanyStore } from '../store/companyStore';
import { useThemeStore } from '../store/themeStore';
import { toast } from './ui';

const SettingsDialog: React.FC = () => {
  const settings = useSettingsStore(s => s.settings);
  const saveSettings = useSettingsStore(s => s.saveSettings);
  const loadSettings = useSettingsStore(s => s.loadSettings);
  const modelStatus = useRegulationStore(s => s.modelStatus);
  const refreshModelStatus = useRegulationStore(s => s.refreshModelStatus);
  const showSettings = useUIStore(s => s.showSettings);
  const setShowSettings = useUIStore(s => s.setShowSettings);
  const activeCompany = useCompanyStore(s => s.activeCompany);
  const updateCompanyDataPath = useCompanyStore(s => s.updateCompanyDataPath);
  const isDarkMode = useThemeStore(s => s.isDarkMode);
  const setTheme = useThemeStore(s => s.setTheme);
  const [localSettings, setLocalSettings] = useState(settings);
  const [activeTab, setActiveTab] = useState<'general' | 'api' | 'model' | 'data'>('general');
  const [dataPathSuccess, setDataPathSuccess] = useState<string | null>(null);

  useEffect(() => {
    loadSettings();
    refreshModelStatus();
  }, []);

  useEffect(() => {
    setLocalSettings(settings);
  }, [settings]);

  if (!showSettings) return null;

  const handleSave = useCallback(async () => {
    await saveSettings(localSettings);
    setShowSettings(false);
  }, [saveSettings, localSettings, setShowSettings]);

  const handleSelectDataPath = useCallback(async () => {
    if (!activeCompany || !window.electronAPI) return;

    const result = await window.electronAPI.showOpenDialog({
      title: '选择新的数据存储路径',
      properties: ['openDirectory', 'createDirectory'],
    });

    if (result.canceled || result.filePaths.length === 0) return;

    const newPath = result.filePaths[0];

    const confirmResult = await window.electronAPI.showMessageBox({
      type: 'warning',
      title: '确认修改数据路径',
      message: '确定要更改数据存储路径吗？',
      detail: `新路径: ${newPath}\n\n此操作将移动所有公司数据到新位置，包括数据库和文件。操作完成后可能需要重启应用。`,
      buttons: ['取消', '确认修改'],
      defaultId: 0,
      cancelId: 0,
    });

    if (confirmResult.response !== 1) return;

    try {
      await updateCompanyDataPath(activeCompany.id, newPath);
      setDataPathSuccess('数据路径修改成功！数据已自动迁移到新位置。');
      setTimeout(() => setDataPathSuccess(null), 5000);
    } catch (error: any) {
      await window.electronAPI.showMessageBox({
        type: 'error',
        title: '修改失败',
        message: '数据路径修改失败',
        detail: error.message || '请检查路径权限或文件是否被占用。',
        buttons: ['确定'],
      });
    }
  }, [activeCompany, updateCompanyDataPath]);

  const handleSelectModelPath = useCallback(async () => {
    if (!window.electronAPI) return;
    const result = await window.electronAPI.showOpenDialog({
      title: '选择 ONNX 模型文件',
      filters: [{ name: 'ONNX 模型', extensions: ['onnx'] }],
      properties: ['openFile'],
    });
    if (!result.canceled && result.filePaths.length > 0) {
      setLocalSettings(prev => ({ ...prev, modelPath: result.filePaths[0] }));
    }
  }, []);

  const handleExportData = useCallback(async () => {
    if (!window.electronAPI) return;
    const result = await window.electronAPI.exportData();
    if (result.success) {
      toast(`数据已导出到: ${result.data}`, 'success');
    }
  }, []);

  const handleImportData = useCallback(async () => {
    if (!window.electronAPI) return;
    const result = await window.electronAPI.showOpenDialog({
      title: '选择备份文件',
      filters: [{ name: 'ZIP 文件', extensions: ['zip'] }],
      properties: ['openFile'],
    });
    if (!result.canceled && result.filePaths.length > 0) {
      const importResult = await window.electronAPI.importData(result.filePaths[0]);
      if (importResult.success) {
        toast('数据导入成功，应用将重新加载', 'success');
        window.location.reload();
      } else {
        toast(`导入失败: ${importResult.error}`, 'error');
      }
    }
  }, []);

  // Safe toggle component using inline styles (avoids peer/sr-only issues)
  const Toggle: React.FC<{ checked: boolean; onChange: (checked: boolean) => void; label: string; description?: string }> = ({ checked, onChange, label, description }) => (
    <div className="flex items-start gap-3 cursor-pointer" onClick={() => onChange(!checked)}>
      <div
        className="relative flex-shrink-0 mt-0.5"
        style={{
          width: 36,
          height: 20,
          borderRadius: 10,
          backgroundColor: checked ? 'var(--accent-primary)' : 'var(--bg-hover)',
          transition: 'background-color 0.2s ease',
        }}
      >
        <div
          style={{
            position: 'absolute',
            left: checked ? 18 : 2,
            top: 2,
            width: 16,
            height: 16,
            borderRadius: '50%',
            backgroundColor: '#ffffff',
            boxShadow: '0 1px 3px rgba(0,0,0,0.2)',
            transition: 'left 0.2s ease',
          }}
        />
      </div>
      <div>
        <span className="text-sm text-text-primary">{label}</span>
        {description && <p className="text-xs text-text-muted mt-0.5">{description}</p>}
      </div>
    </div>
  );

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center" style={{ backgroundColor: 'rgba(0,0,0,0.6)' }} onClick={() => setShowSettings(false)}>
      <div className="bg-bg-darkest border border-border rounded-2xl w-full max-w-xl mx-4 max-h-[80vh] flex flex-col" style={{ boxShadow: '0 8px 32px rgba(0,0,0,0.3)' }} onClick={e => e.stopPropagation()}>
        <div className="p-5 border-b border-border flex items-center justify-between">
          <h3 className="text-base font-semibold text-text-heading">设置</h3>
          <button onClick={() => setShowSettings(false)} className="w-7 h-7 flex items-center justify-center rounded-lg text-text-muted hover:text-text-primary hover:bg-bg-hover transition-colors">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
          </button>
        </div>

        {/* Tab switcher */}
        <div className="flex px-5 pt-3 gap-1">
          {[
            { key: 'general', label: '通用' },
            { key: 'api', label: 'API 配置' },
            { key: 'model', label: '语义模型' },
            { key: 'data', label: '数据管理' },
          ].map(tab => (
            <button
              key={tab.key}
              onClick={() => setActiveTab(tab.key as any)}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-all ${
                activeTab === tab.key
                  ? 'bg-bg-card text-text-heading'
                  : 'text-text-muted hover:text-text-secondary hover:bg-bg-hover'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="flex-1 overflow-y-auto p-5">
          {activeTab === 'general' && (
            <div className="space-y-5">
              {/* 主题切换 */}
              <div>
                <label className="block text-sm text-text-secondary mb-3 font-medium">外观模式</label>
                <div className="flex gap-2">
                  {[
                    { key: 'dark', label: '深色', icon: '🌙' },
                    { key: 'light', label: '浅色', icon: '☀️' },
                  ].map(mode => (
                    <button
                      key={mode.key}
                      onClick={() => setTheme(mode.key === 'dark')}
                      className={`flex-1 flex items-center justify-center gap-2 px-4 py-3 rounded-xl text-sm font-medium border transition-all ${
                        (mode.key === 'dark') === isDarkMode
                          ? 'bg-accent-primary/15 border-accent-primary text-accent-primary'
                          : 'bg-bg-dark border-border text-text-muted hover:bg-bg-hover hover:text-text-secondary'
                      }`}
                    >
                      <span>{mode.icon}</span>
                      <span>{mode.label}</span>
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label className="block text-sm text-text-secondary mb-2 font-medium">数据存储路径</label>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={activeCompany?.dataPath || ''}
                    readOnly
                    className="flex-1 px-4 py-2.5 bg-bg-dark border border-border rounded-xl text-sm text-text-primary cursor-not-allowed opacity-75"
                    placeholder="未设置数据路径"
                  />
                  <button onClick={handleSelectDataPath} className="px-4 py-2.5 bg-bg-card border border-border text-text-secondary rounded-xl text-sm hover:bg-bg-hover hover:text-text-primary transition-colors">
                    浏览
                  </button>
                </div>
                <p className="text-xs text-text-muted mt-2">此路径在创建公司时设定，可通过"浏览"按钮修改</p>
                {dataPathSuccess && (
                  <p className="text-xs text-success mt-2">{dataPathSuccess}</p>
                )}
              </div>

              <Toggle
                checked={localSettings.autoReasoning}
                onChange={(checked) => setLocalSettings(prev => ({ ...prev, autoReasoning: checked }))}
                label="上传文件后自动执行推理"
              />

              <div>
                <label className="block text-sm text-text-secondary mb-2 font-medium">置信度阈值</label>
                <div className="flex items-center gap-3">
                  <input
                    type="range"
                    min="0"
                    max="100"
                    value={localSettings.confidenceThreshold}
                    onChange={e => setLocalSettings(prev => ({ ...prev, confidenceThreshold: parseInt(e.target.value) }))}
                    className="flex-1 accent-accent-primary"
                  />
                  <span className="text-sm text-text-primary w-12 text-right font-medium">{localSettings.confidenceThreshold}%</span>
                </div>
                <p className="text-xs text-text-muted mt-2">低于此置信度的推理结果将标记为"建议人工复核"</p>
              </div>
            </div>
          )}

          {activeTab === 'api' && (
            <div className="space-y-5">
              <Toggle
                checked={localSettings.apiEnabled}
                onChange={(checked) => setLocalSettings(prev => ({ ...prev, apiEnabled: checked }))}
                label="启用 API 模式"
                description="启用后将使用外部 API 进行推理"
              />

              <div>
                <label className="block text-sm text-text-secondary mb-2 font-medium">API 提供商</label>
                <select
                  value={localSettings.apiProvider}
                  onChange={e => setLocalSettings(prev => ({ ...prev, apiProvider: e.target.value as 'anthropic' | 'openai' }))}
                  className="w-full px-4 py-2.5 bg-bg-dark border border-border rounded-xl text-sm text-text-primary focus:outline-none focus:border-accent-primary transition-colors"
                >
                  <option value="anthropic">Anthropic Claude</option>
                  <option value="openai">OpenAI GPT</option>
                </select>
              </div>

              <div>
                <label className="block text-sm text-text-secondary mb-2 font-medium">API Key</label>
                <input
                  type="password"
                  value={localSettings.apiKey}
                  onChange={e => setLocalSettings(prev => ({ ...prev, apiKey: e.target.value }))}
                  className="w-full px-4 py-2.5 bg-bg-dark border border-border rounded-xl text-sm text-text-primary focus:outline-none focus:border-accent-primary transition-colors"
                  placeholder="sk-..."
                />
                <p className="text-xs text-text-muted mt-2">API Key 仅存储在本地，不会上传到任何服务器</p>
              </div>
            </div>
          )}

          {activeTab === 'model' && (
            <div className="space-y-5">
              <div className="bg-bg-dark rounded-xl p-4 border border-border">
                <h4 className="text-sm font-medium text-text-primary mb-3">模型状态</h4>
                <div className="space-y-2 text-sm">
                  <div className="flex items-center gap-2">
                    <div className={`w-2 h-2 rounded-full ${modelStatus.ready ? 'bg-success' : 'bg-danger'}`} />
                    <span className="text-text-secondary">{modelStatus.ready ? '模型已加载' : '模型未加载'}</span>
                  </div>
                  {modelStatus.error && (
                    <p className="text-xs text-danger">{modelStatus.error}</p>
                  )}
                  {modelStatus.path && (
                    <p className="text-xs text-text-muted break-all">路径: {modelStatus.path}</p>
                  )}
                </div>
              </div>

              <div>
                <label className="block text-sm text-text-secondary mb-2 font-medium">模型文件路径</label>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={localSettings.modelPath}
                    onChange={e => setLocalSettings(prev => ({ ...prev, modelPath: e.target.value }))}
                    className="flex-1 px-4 py-2.5 bg-bg-dark border border-border rounded-xl text-sm text-text-primary focus:outline-none focus:border-accent-primary transition-colors"
                    placeholder="all-MiniLM-L6-v2/model.onnx"
                  />
                  <button onClick={handleSelectModelPath} className="px-4 py-2.5 bg-bg-card border border-border text-text-secondary rounded-xl text-sm hover:bg-bg-hover hover:text-text-primary transition-colors">
                    浏览
                  </button>
                </div>
                <p className="text-xs text-text-muted mt-2">使用 all-MiniLM-L6-v2 ONNX 格式模型，约 80MB</p>
              </div>
            </div>
          )}

          {activeTab === 'data' && (
            <div className="space-y-4">
              <div className="bg-bg-dark rounded-xl p-4 border border-border">
                <h4 className="text-sm font-medium text-text-primary mb-2">数据导出</h4>
                <p className="text-xs text-text-muted mb-3">导出所有法规数据为 ZIP 压缩包</p>
                <button onClick={handleExportData} className="px-4 py-2 rounded-xl text-sm font-medium text-white transition-all hover:opacity-90" style={{ background: 'var(--brand-gradient)' }}>
                  导出数据
                </button>
              </div>

              <div className="bg-bg-dark rounded-xl p-4 border border-border">
                <h4 className="text-sm font-medium text-text-primary mb-2">数据导入</h4>
                <p className="text-xs text-text-muted mb-3">从 ZIP 备份文件恢复数据（将覆盖当前数据）</p>
                <button onClick={handleImportData} className="px-4 py-2 bg-bg-card border border-border text-text-secondary rounded-xl text-sm hover:bg-bg-hover hover:text-text-primary transition-colors">
                  导入数据
                </button>
              </div>

              <div className="bg-bg-dark rounded-xl p-4 border border-border">
                <h4 className="text-sm font-medium text-text-primary mb-2">数据同步</h4>
                <p className="text-xs text-text-muted mb-3">手动同步所有法规数据到存储目录</p>
                <button
                  onClick={async () => {
                    if (!window.electronAPI) return;
                    const files = useRegulationStore.getState().regulationFiles;
                    for (const file of files) {
                      await window.electronAPI.syncToVault(file.id);
                    }
                    toast('同步完成', 'success');
                  }}
                  className="px-4 py-2 bg-bg-card border border-border text-text-secondary rounded-xl text-sm hover:bg-bg-hover hover:text-text-primary transition-colors"
                >
                  立即同步
                </button>
              </div>
            </div>
          )}
        </div>

        <div className="p-5 border-t border-border flex justify-end gap-2">
          <button onClick={() => { setLocalSettings(settings); setShowSettings(false); }} className="px-4 py-2 bg-bg-card border border-border text-text-secondary rounded-xl text-sm hover:bg-bg-hover hover:text-text-primary transition-colors">
            取消
          </button>
          <button onClick={handleSave} className="px-5 py-2 rounded-xl text-sm font-medium text-white transition-all hover:opacity-90" style={{ background: 'var(--brand-gradient)' }}>
            保存设置
          </button>
        </div>
      </div>
    </div>
  );
};

export default SettingsDialog;
