import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useSettingsStore } from '../store/settingsStore';

const VaultSetup: React.FC = () => {
  const [vaultPath, setVaultPath] = useState<string>('');
  const saveSettings = useSettingsStore(s => s.saveSettings);
  const navigate = useNavigate();

  const handleSelectVault = async () => {
    if (!window.electronAPI) return;
    try {
      const result = await window.electronAPI.showOpenDialog({
        title: '选择数据存储路径',
        properties: ['openDirectory'],
      });
      if (!result.success) {
        if (result.code !== 'USER_CANCELED') console.error('选择路径失败:', result.error);
        return;
      }
      if (!result.data.canceled && result.data.filePaths.length > 0) {
        setVaultPath(result.data.filePaths[0]);
      }
    } catch (error) {
      console.error('选择路径失败:', error);
    }
  };

  const handleContinue = async () => {
    if (!vaultPath) return;
    try {
      if (await saveSettings({ vaultPath })) navigate('/');
    } catch (error) {
      console.error('保存存储路径失败:', error);
    }
  };

  return (
    <div className="h-screen w-screen bg-bg-dark flex items-center justify-center p-4">
      <div className="max-w-md w-full bg-bg-card rounded-2xl p-8 border border-border shadow-claude-lg">
        <div className="text-center mb-8">
          <div className="w-16 h-16 mx-auto mb-5 rounded-2xl flex items-center justify-center" style={{ background: 'var(--brand-gradient)' }}>
            <svg className="w-8 h-8 text-white" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0110 0v4"/>
            </svg>
          </div>
          <h1 className="text-xl font-bold text-text-heading tracking-tight">Welcome to EHS management system</h1>
          <p className="text-text-secondary mt-2 text-sm">AI EHS智能管理系统</p>
        </div>

        <div className="space-y-5">
          <div>
            <label className="block text-text-primary mb-2 text-sm font-medium">数据存储路径</label>
            <div className="flex gap-2">
              <input
                type="text"
                value={vaultPath}
                onChange={(e) => setVaultPath(e.target.value)}
                className="flex-1 bg-bg-dark border border-border rounded-xl px-4 py-2.5 text-text-primary text-sm focus:outline-none focus:border-accent-primary/50 transition-colors"
                placeholder="选择数据存储文件夹"
              />
              <button
                onClick={handleSelectVault}
                className="px-4 py-2.5 bg-bg-hover border border-border text-text-secondary rounded-xl text-sm hover:text-text-primary hover:bg-bg-active transition-colors"
              >
                浏览
              </button>
            </div>
          </div>

          <div className="pt-2">
            <button
              onClick={handleContinue}
              disabled={!vaultPath}
              className={`w-full py-3 rounded-xl transition-all font-medium text-sm ${
                vaultPath
                  ? 'text-white hover:opacity-90 active:opacity-80 shadow-sm'
                  : 'bg-bg-hover text-text-muted cursor-not-allowed'
              }`}
              style={vaultPath ? { background: 'var(--brand-gradient)' } : undefined}
            >
              开始使用
            </button>
          </div>
        </div>

        <div className="mt-8 text-center text-xs text-text-muted">
          <p>所有数据将存储在本地，确保隐私安全</p>
        </div>
      </div>
    </div>
  );
};

export default VaultSetup;
