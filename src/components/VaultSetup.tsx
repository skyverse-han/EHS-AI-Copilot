import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useSettingsStore } from '../store/settingsStore';

const VaultSetup: React.FC = () => {
  const [vaultPath, setVaultPath] = useState<string>('');
  const { saveSettings } = useSettingsStore();
  const navigate = useNavigate();

  const handleSelectVault = async () => {
    try {
      const result = await window.electronAPI.showOpenDialog({
        title: '选择 Vault 存储路径',
        properties: ['openDirectory'],
      });
      if (!result.canceled && result.filePaths.length > 0) {
        setVaultPath(result.filePaths[0]);
      }
    } catch (error) {
      console.error('选择路径失败:', error);
    }
  };

  const handleContinue = async () => {
    if (!vaultPath) return;
    await saveSettings({ vaultPath });
    navigate('/');
  };

  return (
    <div className="h-screen w-screen bg-bg-dark flex items-center justify-center p-4">
      <div className="max-w-md w-full bg-bg-card rounded-lg p-6 border border-border">
        <div className="text-center mb-8">
          <div className="w-16 h-16 mx-auto mb-4 bg-accent-primary/20 rounded-full flex items-center justify-center">
            <svg className="w-8 h-8 text-accent-primary" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0110 0v4"/>
            </svg>
          </div>
          <h1 className="text-2xl font-bold text-text-heading">Welcome to ComplianceVault</h1>
          <p className="text-text-secondary mt-2">AI 法规合规智能体检系统</p>
        </div>

        <div className="space-y-4">
          <div>
            <label className="block text-text-primary mb-2 text-sm font-medium">Vault 存储路径</label>
            <div className="flex space-x-2">
              <input
                type="text"
                value={vaultPath}
                onChange={(e) => setVaultPath(e.target.value)}
                className="flex-1 bg-bg-darkest border border-border rounded-md px-3 py-2 text-text-primary text-sm"
                placeholder="选择存储合规数据的文件夹"
              />
              <button
                onClick={handleSelectVault}
                className="px-4 py-2 bg-accent-primary text-white rounded-md text-sm hover:bg-accent-primary/80 transition-colors"
              >
                浏览
              </button>
            </div>
          </div>

          <div className="pt-4">
            <button
              onClick={handleContinue}
              disabled={!vaultPath}
              className={`w-full py-3 rounded-md transition-colors font-medium ${
                vaultPath
                  ? 'bg-accent-primary text-white hover:bg-accent-primary/80'
                  : 'bg-border text-text-muted cursor-not-allowed'
              }`}
            >
              开始使用
            </button>
          </div>
        </div>

        <div className="mt-6 text-center text-xs text-text-muted">
          <p>ComplianceVault 将在本地存储所有数据，确保隐私安全</p>
        </div>
      </div>
    </div>
  );
};

export default VaultSetup;
