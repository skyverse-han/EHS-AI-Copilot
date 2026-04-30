import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';

const VaultSetup: React.FC = () => {
  const [vaultPath, setVaultPath] = useState<string>('');
  const navigate = useNavigate();

  const handleSelectVault = async () => {
    // 模拟选择Vault路径
    setVaultPath('D:\\ComplianceVault');
  };

  const handleContinue = () => {
    // 保存Vault路径并跳转到主页面
    navigate('/');
  };

  return (
    <div className="h-screen w-screen bg-bg-dark flex items-center justify-center p-4">
      <div className="max-w-md w-full bg-bg-card rounded-lg p-6 border border-border">
        <div className="text-center mb-8">
          <div className="text-4xl mb-4">🔒</div>
          <h1 className="text-2xl font-bold text-text-heading">Welcome to ComplianceVault</h1>
          <p className="text-text-secondary mt-2">AI 法规合规智能体检系统</p>
        </div>

        <div className="space-y-4">
          <div>
            <label className="block text-text-primary mb-2">Vault 存储路径</label>
            <div className="flex space-x-2">
              <input 
                type="text" 
                value={vaultPath} 
                onChange={(e) => setVaultPath(e.target.value)}
                className="flex-1 bg-bg-darkest border border-border rounded-md px-3 py-2 text-text-primary"
                placeholder="选择存储合规数据的文件夹"
              />
              <button 
                onClick={handleSelectVault}
                className="px-4 py-2 bg-accent-primary text-white rounded-md"
              >
                浏览
              </button>
            </div>
          </div>

          <div className="pt-4">
            <button 
              onClick={handleContinue}
              disabled={!vaultPath}
              className={`w-full py-3 rounded-md transition-colors ${vaultPath ? 'bg-accent-primary text-white hover:bg-accent-primary/80' : 'bg-border text-text-muted cursor-not-allowed'}`}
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
