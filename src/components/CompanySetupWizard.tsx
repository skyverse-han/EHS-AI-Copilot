import { translate } from '@/i18n/translate';
import React, { useState, useCallback } from 'react';
import { useCompanyStore } from '../store/companyStore';
import { restoreCompanyFromBackup } from '../renderer/api/restoreCompanyBackup';

const CompanySetupWizard: React.FC = () => {
  const createCompany = useCompanyStore(s => s.createCompany);
  const needsSetup = useCompanyStore(s => s.needsSetup);
  const [name, setName] = useState('');
  const [industry, setIndustry] = useState('');
  const [contactPerson, setContactPerson] = useState('');
  const [contactEmail, setContactEmail] = useState('');
  const [basePath, setBasePath] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [restoringBackup, setRestoringBackup] = useState(false);

  const isValid = name.trim().length >= 2;

  const handleSelectPath = async () => {
    if (!window.electronAPI) {
      setError(translate('当前环境不支持路径选择，请手动输入路径'));
      return;
    }
    try {
      const result = await window.electronAPI.showOpenDialog({
        title: translate('选择数据存储根目录'),
        properties: ['openDirectory', 'createDirectory'],
      });
      if (!result.success) {
        if (result.code !== 'USER_CANCELED') setError(result.error || translate('选择目录失败'));
        return;
      }
      if (!result.data.canceled && result.data.filePaths.length > 0) {
        setBasePath(result.data.filePaths[0]);
        setError(null);
      }
    } catch (e) {
      console.error(translate('选择路径失败:'), e);
    }
  };

  const handleSubmit = useCallback(async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isValid || loading) return;

    setLoading(true);
    setError(null);

    try {
      const company = await createCompany({
        name: name.trim(),
        industry: industry.trim(),
        contactPerson: contactPerson.trim(),
        contactEmail: contactEmail.trim(),
        basePath: basePath || undefined, // undefined → use default
      });
      console.log(translate('[SetupWizard] 公司创建成功:'), company);
    } catch (err: any) {
      const msg = err.message || translate('创建公司失败，请检查路径权限');
      console.error(translate('[SetupWizard] 创建公司失败:'), msg, err);
      setError(msg);
    } finally {
      setLoading(false);
    }
  }, [name, industry, contactPerson, contactEmail, basePath, isValid, loading, createCompany]);

  return (
    <div className="min-h-dvh flex flex-col bg-bg-dark p-3 sm:p-6">
      <div className="motion-content m-auto w-full max-w-lg rounded-2xl border border-border bg-bg-card p-4 sm:p-8">
        {/* Header */}
        <div className="text-center mb-8">
          <div className="w-16 h-16 mx-auto mb-4 rounded-2xl flex items-center justify-center" style={{ background: 'var(--brand-gradient)' }}>
            <svg className="w-8 h-8 text-white" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M3 21h18M3 7l9-4 9 4M4 7v10M20 7v10M8 11h8M8 15h5" />
            </svg>
          </div>
          <h1 className="text-xl font-bold" style={{ color: 'var(--text-heading)' }}>
            {needsSetup ? translate('欢迎使用 EHS management system') : translate('新增公司')}
          </h1>
          <p className="text-sm mt-2" style={{ color: 'var(--text-secondary)' }}>
            {translate("请填写公司信息并选择数据存储路径")}
          </p>
        </div>

        {/* Form */}
        <form onSubmit={handleSubmit} className="space-y-4">
          {/* Company name */}
          <div>
            <label className="block text-sm font-medium mb-1.5" style={{ color: 'var(--text-secondary)' }}>
              {translate("公司名称")} <span style={{ color: 'var(--danger)' }}>*</span>
            </label>
            <input
              type="text"
              value={name}
              onChange={e => { setName(e.target.value); setError(null); }}
              placeholder={translate("如：XX科技有限公司")}
              className="w-full px-4 py-2.5 rounded-xl text-sm motion-field"
              style={{
                backgroundColor: 'var(--bg-dark)',
                border: `1px solid ${error ? 'var(--danger)' : 'var(--border)'}`,
                color: 'var(--text-primary)',
              }}
              autoFocus
            />
          </div>

          {/* Industry */}
          <div>
            <label htmlFor="wizard-industry" className="block text-sm font-medium mb-1.5" style={{ color: 'var(--text-secondary)' }}>
              {translate("所属行业")}
            </label>
            <select
              id="wizard-industry"
              aria-label={translate("所属行业")}
              value={industry}
              onChange={e => setIndustry(e.target.value)}
              className="w-full px-4 py-2.5 rounded-xl text-sm motion-field"
              style={{
                backgroundColor: 'var(--bg-dark)',
                border: '1px solid var(--border)',
                color: 'var(--text-primary)',
              }}
            >
              <option value="">{translate("请选择行业")}</option>
              <option value="信息技术">{translate("信息技术")}</option>
              <option value="金融">{translate("金融")}</option>
              <option value="制造业">{translate("制造业")}</option>
              <option value="医疗健康">{translate("医疗健康")}</option>
              <option value="教育">{translate("教育")}</option>
              <option value="零售">{translate("零售")}</option>
              <option value="能源">{translate("能源")}</option>
              <option value="建筑">{translate("建筑")}</option>
              <option value="交通运输">{translate("交通运输")}</option>
              <option value="其他">{translate("其他")}</option>
            </select>
          </div>

          {/* Contact info */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-sm font-medium mb-1.5" style={{ color: 'var(--text-secondary)' }}>{translate("联系人")}</label>
              <input type="text" value={contactPerson} onChange={e => setContactPerson(e.target.value)} placeholder={translate("姓名")}
                className="w-full px-4 py-2.5 rounded-xl text-sm motion-field"
                style={{ backgroundColor: 'var(--bg-dark)', border: '1px solid var(--border)', color: 'var(--text-primary)' }} />
            </div>
            <div>
              <label className="block text-sm font-medium mb-1.5" style={{ color: 'var(--text-secondary)' }}>{translate("联系邮箱")}</label>
              <input type="email" value={contactEmail} onChange={e => setContactEmail(e.target.value)} placeholder="email@example.com"
                className="w-full px-4 py-2.5 rounded-xl text-sm motion-field"
                style={{ backgroundColor: 'var(--bg-dark)', border: '1px solid var(--border)', color: 'var(--text-primary)' }} />
            </div>
          </div>

          {/* Data path picker */}
          <div>
            <label className="block text-sm font-medium mb-1.5" style={{ color: 'var(--text-secondary)' }}>
              {translate("数据存储路径")}
            </label>
            <div className="flex gap-2">
              <input
                type="text"
                value={basePath}
                onChange={e => setBasePath(e.target.value)}
                placeholder={translate("留空使用默认路径，或点击浏览选择")}
                className="min-w-0 flex-1 px-4 py-2.5 rounded-xl text-sm motion-field"
                style={{ backgroundColor: 'var(--bg-dark)', border: '1px solid var(--border)', color: 'var(--text-primary)' }}
              />
              <button type="button" onClick={handleSelectPath}
                className="px-4 py-2.5 rounded-xl text-sm border motion-control"
                style={{ backgroundColor: 'var(--bg-card)', borderColor: 'var(--border)', color: 'var(--text-secondary)' }}>
                {translate("浏览")}
              </button>
            </div>
            {basePath && (
              <p className="text-xs mt-1.5" style={{ color: 'var(--text-muted)' }}>
                公司数据将存储在: {basePath}/{name ? name.replace(/[^a-zA-Z0-9一-鿿]/g, '').substring(0, 10) || '...' : '...'}
              </p>
            )}
            {!basePath && (
              <p className="text-xs mt-1.5" style={{ color: 'var(--text-muted)' }}>
                {translate("使用应用默认数据目录（推荐）")}
              </p>
            )}
          </div>

          {/* Error message */}
          {error && (
            <div role="alert" className="motion-feedback rounded-xl p-3" style={{ backgroundColor: 'rgba(248,113,113,0.1)', border: '1px solid rgba(248,113,113,0.2)' }}>
              <p className="text-xs" style={{ color: 'var(--danger)' }}>{error}</p>
            </div>
          )}

          {/* Submit */}
          <button
            type="submit"
            disabled={!isValid || loading}
            className="w-full py-3 rounded-xl text-sm font-medium text-white motion-control"
            style={{
              background: isValid ? 'var(--brand-gradient)' : 'var(--bg-hover)',
              cursor: isValid ? 'pointer' : 'not-allowed',
              opacity: loading ? 0.7 : 1,
            }}
          >
            {loading ? translate('创建中...') : translate('开始使用')}
          </button>
        </form>

        <div className="mt-4 pt-4 border-t" style={{ borderColor: 'var(--border)' }}>
          <p className="text-center text-xs mb-2" style={{ color: 'var(--text-muted)' }}>{translate("已有数据？")}</p>
          <button
            type="button"
            onClick={async () => {
              if (!window.electronAPI) {
                setError(translate('当前环境不支持浏览导入功能'));
                return;
              }
              try {
                const result = await window.electronAPI.showOpenDialog({
                  title: translate('选择公司数据目录'),
                  properties: ['openDirectory'],
                });
                if (!result.success) {
                  if (result.code !== 'USER_CANCELED') setError(result.error || translate('浏览导入失败'));
                  return;
                }
                if (result.data.canceled || result.data.filePaths.length === 0) return;
                const selectedPath = result.data.filePaths[0];
                const validation = await window.electronAPI.validateCompanyData(selectedPath);
                if (validation.success && validation.data?.valid) {
                  await useCompanyStore.getState().recoverCompany(selectedPath);
                } else if (!validation.success) {
                  setError(validation.error || translate('验证公司数据失败'));
                } else {
                  setError(validation.data?.error || translate('未在此目录中找到有效的 EHS management system 数据'));
                }
              } catch (err: any) {
                setError(err.message || translate('浏览导入失败'));
              }
            }}
            className="w-full py-2.5 rounded-xl text-sm font-medium motion-control flex items-center justify-center gap-2"
            style={{
              backgroundColor: 'transparent',
              border: '1px dashed var(--border)',
              color: 'var(--text-secondary)',
              cursor: 'pointer',
            }}
          >
            <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M3 7v10a2 2 0 002 2h14a2 2 0 002-2V9a2 2 0 00-2-2h-6l-2-2H5a2 2 0 00-2 2z" />
            </svg>
            {translate("浏览并导入已有企业数据")}
          </button>
          <button
            type="button"
            disabled={restoringBackup || loading}
            onClick={async () => {
              setError(null);
              setRestoringBackup(true);
              const restored = await restoreCompanyFromBackup(message => setError(message));
              if (!restored) setRestoringBackup(false);
            }}
            className="w-full mt-2 py-2.5 rounded-xl text-sm font-medium motion-control"
            style={{ backgroundColor: 'transparent', border: '1px solid var(--border)', color: 'var(--text-secondary)', opacity: restoringBackup ? 0.6 : 1 }}
          >
            {restoringBackup ? translate('正在恢复企业…') : translate('从 ZIP 备份恢复企业')}
          </button>
        </div>

        <div className="mt-6 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
          {translate("所有数据将存储在本地，确保隐私安全")}
        </div>
      </div>
    </div>
  );
};

export default CompanySetupWizard;
