import React, { useState, useEffect } from 'react';
import { useSettingsStore } from '../store/settingsStore';
import { useRegulationStore } from '../store/regulationStore';
import { useUIStore } from '../store/uiStore';

const SettingsDialog: React.FC = () => {
  const { settings, saveSettings, loadSettings } = useSettingsStore();
  const { modelStatus, refreshModelStatus } = useRegulationStore();
  const { showSettings, setShowSettings } = useUIStore();
  const [localSettings, setLocalSettings] = useState(settings);
  const [activeTab, setActiveTab] = useState<'general' | 'api' | 'model' | 'data'>('general');

  useEffect(() => {
    loadSettings();
    refreshModelStatus();
  }, []);

  useEffect(() => {
    setLocalSettings(settings);
  }, [settings]);

  if (!showSettings) return null;

  const handleSave = async () => {
    await saveSettings(localSettings);
    setShowSettings(false);
  };

  const handleSelectVaultPath = async () => {
    const result = await window.electronAPI.showOpenDialog({
      title: '选择 Vault 存储路径',
      properties: ['openDirectory'],
    });
    if (!result.canceled && result.filePaths.length > 0) {
      setLocalSettings(prev => ({ ...prev, vaultPath: result.filePaths[0] }));
    }
  };

  const handleSelectModelPath = async () => {
    const result = await window.electronAPI.showOpenDialog({
      title: '选择 ONNX 模型文件',
      filters: [{ name: 'ONNX 模型', extensions: ['onnx'] }],
      properties: ['openFile'],
    });
    if (!result.canceled && result.filePaths.length > 0) {
      setLocalSettings(prev => ({ ...prev, modelPath: result.filePaths[0] }));
    }
  };

  const handleExportData = async () => {
    const result = await window.electronAPI.exportData();
    if (result.success) {
      alert(`数据已导出到: ${result.data}`);
    }
  };

  const handleImportData = async () => {
    const result = await window.electronAPI.showOpenDialog({
      title: '选择备份文件',
      filters: [{ name: 'ZIP 文件', extensions: ['zip'] }],
      properties: ['openFile'],
    });
    if (!result.canceled && result.filePaths.length > 0) {
      const importResult = await window.electronAPI.importData(result.filePaths[0]);
      if (importResult.success) {
        alert('数据导入成功，应用将重新加载');
        window.location.reload();
      } else {
        alert(`导入失败: ${importResult.error}`);
      }
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
      <div className="bg-bg-card border border-border rounded-lg w-full max-w-xl mx-4 shadow-xl max-h-[80vh] flex flex-col">
        <div className="p-4 border-b border-border flex items-center justify-between">
          <h3 className="text-lg font-medium text-text-heading">设置</h3>
          <button onClick={() => setShowSettings(false)} className="text-text-muted hover:text-text-primary">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
          </button>
        </div>

        {/* 标签页 */}
        <div className="flex border-b border-border">
          {[
            { key: 'general', label: '通用' },
            { key: 'api', label: 'API 配置' },
            { key: 'model', label: '语义模型' },
            { key: 'data', label: '数据管理' },
          ].map(tab => (
            <button
              key={tab.key}
              onClick={() => setActiveTab(tab.key as any)}
              className={`px-4 py-2 text-sm transition-colors border-b-2 ${
                activeTab === tab.key
                  ? 'border-accent-primary text-text-primary'
                  : 'border-transparent text-text-muted hover:text-text-secondary'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="flex-1 overflow-y-auto p-4">
          {activeTab === 'general' && (
            <div className="space-y-4">
              <div>
                <label className="block text-sm text-text-secondary mb-1">Vault 存储路径</label>
                <div className="flex space-x-2">
                  <input
                    type="text"
                    value={localSettings.vaultPath}
                    onChange={e => setLocalSettings(prev => ({ ...prev, vaultPath: e.target.value }))}
                    className="flex-1 px-3 py-2 bg-bg-darkest border border-border rounded-md text-sm text-text-primary"
                    placeholder="选择合规数据存储文件夹"
                  />
                  <button onClick={handleSelectVaultPath} className="px-3 py-2 bg-border text-text-secondary rounded-md text-sm hover:bg-bg-hover">
                    浏览
                  </button>
                </div>
              </div>

              <div>
                <label className="block text-sm text-text-secondary mb-1">自动推理</label>
                <label className="flex items-center space-x-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={localSettings.autoReasoning}
                    onChange={e => setLocalSettings(prev => ({ ...prev, autoReasoning: e.target.checked }))}
                    className="rounded"
                  />
                  <span className="text-sm text-text-primary">上传文件后自动执行推理</span>
                </label>
              </div>

              <div>
                <label className="block text-sm text-text-secondary mb-1">置信度阈值</label>
                <div className="flex items-center space-x-2">
                  <input
                    type="range"
                    min="0"
                    max="100"
                    value={localSettings.confidenceThreshold}
                    onChange={e => setLocalSettings(prev => ({ ...prev, confidenceThreshold: parseInt(e.target.value) }))}
                    className="flex-1"
                  />
                  <span className="text-sm text-text-primary w-12 text-right">{localSettings.confidenceThreshold}%</span>
                </div>
                <p className="text-xs text-text-muted mt-1">低于此置信度的推理结果将标记为"建议人工复核"</p>
              </div>
            </div>
          )}

          {activeTab === 'api' && (
            <div className="space-y-4">
              <div>
                <label className="flex items-center space-x-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={localSettings.apiEnabled}
                    onChange={e => setLocalSettings(prev => ({ ...prev, apiEnabled: e.target.checked }))}
                    className="rounded"
                  />
                  <span className="text-sm text-text-primary">启用 API 模式</span>
                </label>
                <p className="text-xs text-text-muted mt-1">启用后将使用外部 API 进行推理（需要网络连接）</p>
              </div>

              <div>
                <label className="block text-sm text-text-secondary mb-1">API 提供商</label>
                <select
                  value={localSettings.apiProvider}
                  onChange={e => setLocalSettings(prev => ({ ...prev, apiProvider: e.target.value as 'anthropic' | 'openai' }))}
                  className="w-full px-3 py-2 bg-bg-darkest border border-border rounded-md text-sm text-text-primary"
                >
                  <option value="anthropic">Anthropic Claude</option>
                  <option value="openai">OpenAI GPT</option>
                </select>
              </div>

              <div>
                <label className="block text-sm text-text-secondary mb-1">API Key</label>
                <input
                  type="password"
                  value={localSettings.apiKey}
                  onChange={e => setLocalSettings(prev => ({ ...prev, apiKey: e.target.value }))}
                  className="w-full px-3 py-2 bg-bg-darkest border border-border rounded-md text-sm text-text-primary"
                  placeholder="sk-..."
                />
                <p className="text-xs text-text-muted mt-1">API Key 仅存储在本地，不会上传到任何服务器</p>
              </div>
            </div>
          )}

          {activeTab === 'model' && (
            <div className="space-y-4">
              <div className="bg-bg-darkest rounded-lg p-4">
                <h4 className="text-sm font-medium text-text-primary mb-2">模型状态</h4>
                <div className="space-y-2 text-sm">
                  <div className="flex items-center space-x-2">
                    <div className={`w-2.5 h-2.5 rounded-full ${modelStatus.ready ? 'bg-success' : 'bg-danger'}`} />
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
                <label className="block text-sm text-text-secondary mb-1">模型文件路径</label>
                <div className="flex space-x-2">
                  <input
                    type="text"
                    value={localSettings.modelPath}
                    onChange={e => setLocalSettings(prev => ({ ...prev, modelPath: e.target.value }))}
                    className="flex-1 px-3 py-2 bg-bg-darkest border border-border rounded-md text-sm text-text-primary"
                    placeholder="all-MiniLM-L6-v2/model.onnx"
                  />
                  <button onClick={handleSelectModelPath} className="px-3 py-2 bg-border text-text-secondary rounded-md text-sm hover:bg-bg-hover">
                    浏览
                  </button>
                </div>
                <p className="text-xs text-text-muted mt-1">使用 all-MiniLM-L6-v2 ONNX 格式模型，约 80MB</p>
              </div>
            </div>
          )}

          {activeTab === 'data' && (
            <div className="space-y-4">
              <div className="bg-bg-darkest rounded-lg p-4">
                <h4 className="text-sm font-medium text-text-primary mb-2">数据导出</h4>
                <p className="text-xs text-text-muted mb-3">导出所有法规数据和 Vault 文件为 ZIP 压缩包</p>
                <button onClick={handleExportData} className="px-4 py-2 bg-accent-primary text-white rounded-md text-sm hover:bg-accent-primary/80">
                  导出数据
                </button>
              </div>

              <div className="bg-bg-darkest rounded-lg p-4">
                <h4 className="text-sm font-medium text-text-primary mb-2">数据导入</h4>
                <p className="text-xs text-text-muted mb-3">从 ZIP 备份文件恢复数据（将覆盖当前数据）</p>
                <button onClick={handleImportData} className="px-4 py-2 bg-border text-text-secondary rounded-md text-sm hover:bg-bg-hover">
                  导入数据
                </button>
              </div>

              <div className="bg-bg-darkest rounded-lg p-4">
                <h4 className="text-sm font-medium text-text-primary mb-2">Vault 同步</h4>
                <p className="text-xs text-text-muted mb-3">手动同步所有法规数据到 Vault 目录</p>
                <button
                  onClick={async () => {
                    const files = useRegulationStore.getState().regulationFiles;
                    for (const file of files) {
                      await window.electronAPI.syncToVault(file.id);
                    }
                    alert('同步完成');
                  }}
                  className="px-4 py-2 bg-border text-text-secondary rounded-md text-sm hover:bg-bg-hover"
                >
                  立即同步
                </button>
              </div>
            </div>
          )}
        </div>

        <div className="p-4 border-t border-border flex justify-end space-x-2">
          <button onClick={() => setShowSettings(false)} className="px-4 py-2 bg-border text-text-secondary rounded-md text-sm hover:bg-bg-hover">
            取消
          </button>
          <button onClick={handleSave} className="px-4 py-2 bg-accent-primary text-white rounded-md text-sm hover:bg-accent-primary/80">
            保存设置
          </button>
        </div>
      </div>
    </div>
  );
};

export default SettingsDialog;
