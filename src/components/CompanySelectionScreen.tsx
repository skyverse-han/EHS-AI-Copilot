import React, { useState, useCallback } from 'react';
import { useCompanyStore, CompanyInfo } from '../store/companyStore';
import { LoadingSpinner } from './ui';
import { restoreCompanyFromBackup } from '../renderer/api/restoreCompanyBackup';

interface CompanySelectionScreenProps {
  mode?: 'selection' | 'recovery';
}

const CompanySelectionScreen: React.FC<CompanySelectionScreenProps> = ({ mode = 'selection' }) => {
  const startupState = useCompanyStore(s => s.startupState);
  const recoverCompany = useCompanyStore(s => s.recoverCompany);
  const validateCompanyData = useCompanyStore(s => s.validateCompanyData);
  const scanCompanyData = useCompanyStore(s => s.scanCompanyData);
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const [scannedResults, setScannedResults] = useState<any[]>([]);

  const companies = (startupState && 'companies' in startupState ? startupState.companies : []) as any[];

  const handleSelectCompany = useCallback(async (dataPath: string) => {
    setImporting(true);
    setImportError(null);
    try {
      await recoverCompany(dataPath);
    } catch (err: any) {
      setImportError(err.message || '进入公司失败');
    } finally {
      setImporting(false);
    }
  }, [recoverCompany]);

  const handleBrowseImport = useCallback(async () => {
    if (!window.electronAPI) {
      setImportError('当前环境不支持浏览导入功能');
      return;
    }
    try {
      const result = await window.electronAPI.showOpenDialog({
        title: '选择公司数据目录',
        properties: ['openDirectory'],
      });
      if (!result.success) {
        if (result.code !== 'USER_CANCELED') setImportError(result.error || '浏览导入失败');
        return;
      }
      if (result.data.canceled || result.data.filePaths.length === 0) return;

      const selectedPath = result.data.filePaths[0];
      setImporting(true);
      setImportError(null);

      const validation = await validateCompanyData(selectedPath);

      if (validation.valid && !validation.hasMultipleCompanies) {
        await recoverCompany(selectedPath);
      } else if (validation.valid && validation.hasMultipleCompanies) {
        const results = await scanCompanyData(selectedPath);
        setScannedResults(results);
      } else {
        setImportError(validation.error || '未找到有效的 EHS management system 数据');
      }
    } catch (err: any) {
      setImportError(err.message || '浏览导入失败');
    } finally {
      setImporting(false);
    }
  }, [recoverCompany, validateCompanyData, scanCompanyData]);

  const formatDate = (ts: number) => {
    if (!ts) return '未知';
    return new Date(ts).toLocaleDateString('zh-CN');
  };

  if (showCreateForm) {
    return <CompanySetupWizardEmbedded onClose={() => setShowCreateForm(false)} />;
  }

  return (
    <div className="h-screen w-screen flex items-center justify-center" style={{ backgroundColor: 'var(--bg-dark)' }}>
      <div className="w-full max-w-lg mx-4" style={{ backgroundColor: 'var(--bg-card)', borderRadius: '1rem', border: '1px solid var(--border)', padding: '2rem' }}>
        <div className="text-center mb-6">
          <div className="w-16 h-16 mx-auto mb-4 rounded-2xl flex items-center justify-center" style={{ background: 'var(--brand-gradient)' }}>
            <svg className="w-8 h-8 text-white" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M3 21h18M3 7l9-4 9 4M4 7v10M20 7v10M8 11h8M8 15h5" />
            </svg>
          </div>
          <h1 className="text-xl font-bold" style={{ color: 'var(--text-heading)' }}>
            {mode === 'recovery' ? '发现已有企业数据' : '选择企业工作区'}
          </h1>
          <p className="text-sm mt-2" style={{ color: 'var(--text-secondary)' }}>
            {mode === 'recovery'
              ? '检测到本地存在企业数据，请选择要进入的企业'
              : '请选择要进入的企业工作区'}
          </p>
        </div>

        {importing && (
          <div className="flex items-center justify-center py-4">
            <LoadingSpinner size="md" text="正在加载..." />
          </div>
        )}

        {importError && (
          <div className="rounded-xl p-3 mb-4" style={{ backgroundColor: 'rgba(248,113,113,0.1)', border: '1px solid rgba(248,113,113,0.2)' }}>
            <p className="text-xs" style={{ color: 'var(--danger)' }}>{importError}</p>
          </div>
        )}

        <div className="space-y-2 max-h-[300px] overflow-y-auto mb-4">
          {companies.map((company: any) => (
            <button
              key={company.companyId || company.dataPath}
              onClick={() => handleSelectCompany(company.dataPath)}
              disabled={importing}
              className="w-full text-left p-4 rounded-xl transition-colors"
              style={{
                backgroundColor: 'var(--bg-dark)',
                border: '1px solid var(--border)',
                cursor: importing ? 'not-allowed' : 'pointer',
              }}
            >
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-lg flex items-center justify-center flex-shrink-0" style={{ background: 'var(--brand-gradient)', opacity: 0.8 }}>
                  <svg className="w-5 h-5 text-white" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <path d="M19 21V5a2 2 0 00-2-2H7a2 2 0 00-2 2v16m14 0h2m-2 0h-5m-9 0H3m2 0h5M9 7h1m-1 4h1m4-4h1m-1 4h1m-5 10v-5a1 1 0 011-1h2a1 1 0 011 1v5m-4 0h4" />
                  </svg>
                </div>
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-medium truncate" style={{ color: 'var(--text-primary)' }}>
                    {company.companyName}
                  </p>
                  <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
                    {company.industry || '未设置行业'} · 创建于 {formatDate(company.createdAt)}
                  </p>
                  <p className="text-xs truncate" style={{ color: 'var(--text-muted)', opacity: 0.7 }}>
                    {company.dataPath}
                  </p>
                </div>
              </div>
            </button>
          ))}

          {scannedResults.map((company: any) => (
            <button
              key={company.dataPath}
              onClick={() => handleSelectCompany(company.dataPath)}
              disabled={importing}
              className="w-full text-left p-4 rounded-xl transition-colors"
              style={{
                backgroundColor: 'var(--bg-dark)',
                border: '1px solid var(--border)',
                cursor: importing ? 'not-allowed' : 'pointer',
              }}
            >
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-lg flex items-center justify-center flex-shrink-0" style={{ background: 'var(--brand-gradient)', opacity: 0.6 }}>
                  <svg className="w-5 h-5 text-white" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <path d="M3 7v10a2 2 0 002 2h14a2 2 0 002-2V9a2 2 0 00-2-2h-6l-2-2H5a2 2 0 00-2 2z" />
                  </svg>
                </div>
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-medium truncate" style={{ color: 'var(--text-primary)' }}>
                    {company.companyName}
                  </p>
                  <p className="text-xs mt-0.5 truncate" style={{ color: 'var(--text-muted)' }}>
                    {company.dataPath}
                  </p>
                </div>
              </div>
            </button>
          ))}
        </div>

        <div className="border-t pt-4" style={{ borderColor: 'var(--border)' }}>
          <div className="flex gap-2">
            <button
              onClick={handleBrowseImport}
              disabled={importing}
              className="flex-1 py-2.5 rounded-xl text-sm font-medium transition-colors flex items-center justify-center gap-2"
              style={{
                backgroundColor: 'var(--bg-dark)',
                border: '1px solid var(--border)',
                color: 'var(--text-secondary)',
                cursor: importing ? 'not-allowed' : 'pointer',
              }}
            >
              <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M3 7v10a2 2 0 002 2h14a2 2 0 002-2V9a2 2 0 00-2-2h-6l-2-2H5a2 2 0 00-2 2z" />
              </svg>
              浏览导入
            </button>
            <button
              onClick={async () => {
                setImportError(null);
                setImporting(true);
                const restored = await restoreCompanyFromBackup(message => setImportError(message));
                if (!restored) setImporting(false);
              }}
              disabled={importing}
              className="flex-1 py-2.5 rounded-xl text-sm font-medium transition-colors"
              style={{ backgroundColor: 'var(--bg-dark)', border: '1px solid var(--border)', color: 'var(--text-secondary)', opacity: importing ? 0.6 : 1 }}
            >
              从 ZIP 恢复企业
            </button>
            <button
              onClick={() => setShowCreateForm(true)}
              disabled={importing}
              className="flex-1 py-2.5 rounded-xl text-sm font-medium text-white transition-colors flex items-center justify-center gap-2"
              style={{
                background: 'var(--brand-gradient)',
                cursor: importing ? 'not-allowed' : 'pointer',
              }}
            >
              <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M12 5v14M5 12h14" />
              </svg>
              创建新公司
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

const CompanySetupWizardEmbedded: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const createCompany = useCompanyStore(s => s.createCompany);
  const [name, setName] = useState('');
  const [industry, setIndustry] = useState('');
  const [contactPerson, setContactPerson] = useState('');
  const [contactEmail, setContactEmail] = useState('');
  const [basePath, setBasePath] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const isValid = name.trim().length >= 2;

  const handleSelectPath = async () => {
    if (!window.electronAPI) {
      setError('当前环境不支持路径选择，请手动输入路径');
      return;
    }
    try {
      const result = await window.electronAPI.showOpenDialog({
        title: '选择数据存储根目录',
        properties: ['openDirectory', 'createDirectory'],
      });
      if (!result.success) {
        if (result.code !== 'USER_CANCELED') setError(result.error || '选择目录失败');
        return;
      }
      if (!result.data.canceled && result.data.filePaths.length > 0) {
        setBasePath(result.data.filePaths[0]);
        setError(null);
      }
    } catch (e) {
      console.error('选择路径失败:', e);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isValid || loading) return;
    setLoading(true);
    setError(null);
    try {
      await createCompany({
        name: name.trim(),
        industry: industry.trim(),
        contactPerson: contactPerson.trim(),
        contactEmail: contactEmail.trim(),
        basePath: basePath || undefined,
      });
    } catch (err: any) {
      setError(err.message || '创建公司失败');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="h-screen w-screen flex items-center justify-center" style={{ backgroundColor: 'var(--bg-dark)' }}>
      <div className="w-full max-w-lg mx-4" style={{ backgroundColor: 'var(--bg-card)', borderRadius: '1rem', border: '1px solid var(--border)', padding: '2rem' }}>
        <div className="flex items-center gap-3 mb-6">
          <button onClick={onClose} className="p-1 rounded-lg transition-colors" style={{ color: 'var(--text-secondary)' }}>
            <svg className="w-5 h-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M19 12H5M12 19l-7-7 7-7" />
            </svg>
          </button>
          <h1 className="text-lg font-bold" style={{ color: 'var(--text-heading)' }}>新增公司</h1>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="block text-sm font-medium mb-1.5" style={{ color: 'var(--text-secondary)' }}>
              公司名称 <span style={{ color: 'var(--danger)' }}>*</span>
            </label>
            <input type="text" value={name} onChange={e => { setName(e.target.value); setError(null); }}
              placeholder="如：XX科技有限公司"
              className="w-full px-4 py-2.5 rounded-xl text-sm focus:outline-none"
              style={{ backgroundColor: 'var(--bg-dark)', border: `1px solid ${error ? 'var(--danger)' : 'var(--border)'}`, color: 'var(--text-primary)' }}
              autoFocus />
          </div>

          <div>
            <label htmlFor="embedded-industry" className="block text-sm font-medium mb-1.5" style={{ color: 'var(--text-secondary)' }}>所属行业</label>
            <select id="embedded-industry" aria-label="所属行业" value={industry} onChange={e => setIndustry(e.target.value)}
              className="w-full px-4 py-2.5 rounded-xl text-sm focus:outline-none"
              style={{ backgroundColor: 'var(--bg-dark)', border: '1px solid var(--border)', color: 'var(--text-primary)' }}>
              <option value="">请选择行业</option>
              <option value="信息技术">信息技术</option>
              <option value="金融">金融</option>
              <option value="制造业">制造业</option>
              <option value="医疗健康">医疗健康</option>
              <option value="教育">教育</option>
              <option value="零售">零售</option>
              <option value="能源">能源</option>
              <option value="建筑">建筑</option>
              <option value="交通运输">交通运输</option>
              <option value="其他">其他</option>
            </select>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-sm font-medium mb-1.5" style={{ color: 'var(--text-secondary)' }}>联系人</label>
              <input type="text" value={contactPerson} onChange={e => setContactPerson(e.target.value)} placeholder="姓名"
                className="w-full px-4 py-2.5 rounded-xl text-sm focus:outline-none"
                style={{ backgroundColor: 'var(--bg-dark)', border: '1px solid var(--border)', color: 'var(--text-primary)' }} />
            </div>
            <div>
              <label className="block text-sm font-medium mb-1.5" style={{ color: 'var(--text-secondary)' }}>联系邮箱</label>
              <input type="email" value={contactEmail} onChange={e => setContactEmail(e.target.value)} placeholder="email@example.com"
                className="w-full px-4 py-2.5 rounded-xl text-sm focus:outline-none"
                style={{ backgroundColor: 'var(--bg-dark)', border: '1px solid var(--border)', color: 'var(--text-primary)' }} />
            </div>
          </div>

          <div>
            <label className="block text-sm font-medium mb-1.5" style={{ color: 'var(--text-secondary)' }}>数据存储路径</label>
            <div className="flex gap-2">
              <input type="text" value={basePath} onChange={e => setBasePath(e.target.value)} placeholder="留空使用默认路径"
                className="flex-1 px-4 py-2.5 rounded-xl text-sm focus:outline-none"
                style={{ backgroundColor: 'var(--bg-dark)', border: '1px solid var(--border)', color: 'var(--text-primary)' }} />
              <button type="button" onClick={handleSelectPath} className="px-4 py-2.5 rounded-xl text-sm border transition-colors"
                style={{ backgroundColor: 'var(--bg-card)', borderColor: 'var(--border)', color: 'var(--text-secondary)' }}>浏览</button>
            </div>
          </div>

          {error && (
            <div className="rounded-xl p-3" style={{ backgroundColor: 'rgba(248,113,113,0.1)', border: '1px solid rgba(248,113,113,0.2)' }}>
              <p className="text-xs" style={{ color: 'var(--danger)' }}>{error}</p>
            </div>
          )}

          <button type="submit" disabled={!isValid || loading}
            className="w-full py-3 rounded-xl text-sm font-medium text-white transition-all"
            style={{ background: isValid ? 'var(--brand-gradient)' : 'var(--bg-hover)', cursor: isValid ? 'pointer' : 'not-allowed', opacity: loading ? 0.7 : 1 }}>
            {loading ? '创建中...' : '创建公司'}
          </button>
        </form>
      </div>
    </div>
  );
};

export default CompanySelectionScreen;
