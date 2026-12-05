import { translate } from '@/i18n/translate';
import React, { useState, useEffect, useCallback, useId, useRef } from 'react';
import { useSettingsStore } from '../store/settingsStore';
import { useRegulationStore } from '../store/regulationStore';
import { useUIStore } from '../store/uiStore';
import { useCompanyStore, type CompanyInfo } from '../store/companyStore';
import { useThemeStore } from '../store/themeStore';
import { useLocaleStore } from '../store/localeStore';
import { ConfirmDialog, toast } from './ui';
import type { ApiTestResult, AppSettings } from '../ipc/ipcTypes';
import { PROVIDER_LIST, getProviderConfig, getActiveMode, requiresUserBaseUrl } from '../reasoning/apiProviders';
import { getCompanyScopedAPI, getCurrentCompanySession, isCompanySessionCurrent, refreshCompanySession, type SessionToken } from '../renderer/api/companySession';
import { ModalSurface } from './ui/ModalSurface';
import { useBusinessOperation } from './ui/useBusinessOperation';

interface ToggleProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  description?: string;
}

function Toggle({ checked, onChange, label, description }: ToggleProps) {
  const descriptionId = useId();
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      aria-describedby={description ? descriptionId : undefined}
      onClick={() => onChange(!checked)}
      className="motion-control flex items-start gap-3 rounded-lg text-left"
    >
      <span aria-hidden="true" className={`relative mt-0.5 h-5 w-9 shrink-0 rounded-full ${checked ? 'bg-accent-primary' : 'bg-bg-hover'}`}>
        <span className={`motion-switch-thumb absolute left-0.5 top-0.5 h-4 w-4 rounded-full bg-white shadow-sm ${checked ? 'translate-x-4' : ''}`} />
      </span>
      <span>
        <span className="block text-sm text-text-primary">{label}</span>
        {description && <span id={descriptionId} className="mt-0.5 block text-xs text-text-muted">{description}</span>}
      </span>
    </button>
  );
}

interface DataPathRequest {
  company: CompanyInfo;
  token: SessionToken;
  basePath: string;
  destination: string;
}

type DataAction = 'export' | 'import' | 'restore' | 'sync';

function SettingsForm({ titleId, onClose, saving }: {
  titleId: string;
  onClose: () => void;
  saving: React.MutableRefObject<boolean>;
}) {
  const settings = useSettingsStore(s => s.settings);
  const saveSettings = useSettingsStore(s => s.saveSettings);
  const loadSettings = useSettingsStore(s => s.loadSettings);
  const modelStatus = useRegulationStore(s => s.modelStatus);
  const refreshModelStatus = useRegulationStore(s => s.refreshModelStatus);
  const activeCompany = useCompanyStore(s => s.activeCompany);
  const updateCompanyDataPath = useCompanyStore(s => s.updateCompanyDataPath);
  const isDarkMode = useThemeStore(s => s.isDarkMode);
  const setTheme = useThemeStore(s => s.setTheme);
  const language = useLocaleStore(s => s.language);
  const [draft, setDraft] = useState<Partial<AppSettings>>({});
  const localSettings = { ...settings, ...draft };
  const [activeTab, setActiveTab] = useState<'general' | 'api' | 'model' | 'data'>('general');
  const [dataPathRequest, setDataPathRequest] = useState<DataPathRequest | null>(null);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<ApiTestResult | null>(null);
  const [showCredential, setShowCredential] = useState(false);
  const browseDataPath = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    loadSettings();
    refreshModelStatus();
  }, []);

  const saveOperation = useBusinessOperation(() => useUIStore.getState().showSettings);
  const dataPathOperation = useBusinessOperation(() => useUIStore.getState().showSettings);
  const dataOperation = useBusinessOperation(() => useUIStore.getState().showSettings);
  const [dataAction, setDataAction] = useState<DataAction>();
  const activeMode = getActiveMode(getProviderConfig(localSettings.apiProvider), localSettings.apiAuthMethod);

  const handleSave = () => {
    if (dataPathOperation.busy || dataPathRequest || dataOperation.busy) return;
    void saveOperation.run(async isCurrent => {
      saving.current = true;
      let committed: boolean;
      try {
        committed = await saveSettings(draft);
      } finally {
        saving.current = false;
      }
      if (committed && isCurrent()) onClose();
    }, translate('保存设置失败'));
  };

  const handleSelectDataPath = () => {
    if (!activeCompany || saving.current || dataPathRequest || dataOperation.busy) return;
    void dataPathOperation.run(async (isCurrent, token) => {
      if (token.companyId !== activeCompany.id) return;
      const api = getCompanyScopedAPI(window.electronAPI, token, { allowUserCanceled: true });
      const result = await api.showOpenDialog({
        title: translate('选择新的数据存储路径'),
        properties: ['openDirectory', 'createDirectory'],
      });
      if (!isCurrent() || !result.success || result.data.canceled || !result.data.filePaths[0]) return;

      const basePath = result.data.filePaths[0];
      const folderName = activeCompany.dataPath.split(/[\\/]/).filter(Boolean).at(-1);
      if (!folderName) throw new Error(translate('无法识别当前企业的数据目录'));
      const separator = /^[A-Za-z]:|^[\\/]{2}/.test(basePath) ? '\\' : '/';
      const destination = [basePath.replace(/[\\/]+$/, ''), folderName].join(separator);
      setDataPathRequest({ company: activeCompany, token, basePath, destination });
    }, translate('选择数据路径失败'));
  };

  const closeDataPathConfirmation = () => {
    setDataPathRequest(null);
    browseDataPath.current?.focus({ preventScroll: true });
  };

  const confirmDataPath = () => {
    const request = dataPathRequest;
    closeDataPathConfirmation();
    if (!request || !isCompanySessionCurrent(request.token) ||
        useCompanyStore.getState().activeCompany?.dataPath !== request.company.dataPath) return;

    void dataPathOperation.run(async () => {
      const updated = await updateCompanyDataPath(request.company.id, request.basePath);
      // 本次迁移会更新会话版本并重建工作区，成功通知需归属迁移后的会话。
      const session = getCurrentCompanySession();
      if (session.companyId === updated.id && session.revision === request.token.revision + 1) {
        toast(language === 'en'
          ? `Data for ${updated.name} has been moved to ${updated.dataPath}`
          : `${updated.name}的数据已迁移到 ${updated.dataPath}`, 'success');
      }
    }, translate('数据路径修改失败'));
  };

  const handleSelectModelPath = useCallback(async () => {
    if (!window.electronAPI) return;
    const result = await window.electronAPI.showOpenDialog({
      title: translate('选择 ONNX 模型文件'),
      filters: [{ name: translate('ONNX 模型'), extensions: ['onnx'] }],
      properties: ['openFile'],
    });
    if (!result.success) {
      if (result.code !== 'USER_CANCELED') toast(result.error || translate('选择模型文件失败'), 'error');
      return;
    }
    if (!result.data.canceled && result.data.filePaths.length > 0) {
      setDraft(prev => ({ ...prev, modelPath: result.data.filePaths[0] }));
    }
  }, []);

  const runDataAction = (
    action: DataAction,
    failureLabel: string,
    run: (isCurrent: () => boolean, token: SessionToken, wasClosed: () => boolean) => Promise<void>,
  ) => {
    if (saving.current || dataPathOperation.busy || dataPathRequest) return;
    void dataOperation.run(async (isCurrent, token) => {
      setDataAction(action);
      let closed = false;
      const unsubscribe = useUIStore.subscribe((state, previous) => {
        // 恢复成功会重置设置面板。只记录发生在原会话中的主动关闭。
        if (previous.showSettings && !state.showSettings && isCompanySessionCurrent(token)) closed = true;
      });
      const canContinue = () => !closed && isCurrent();
      try {
        await run(canContinue, token, () => closed);
      } catch (error) {
        if (canContinue()) throw error;
      } finally {
        unsubscribe();
        if (canContinue()) setDataAction(undefined);
      }
    }, failureLabel);
  };

  const handleExportData = () => runDataAction('export', translate('数据导出失败'), async (isCurrent, token) => {
    const api = getCompanyScopedAPI(window.electronAPI, token, { allowUserCanceled: true });
    const result = await api.exportData();
    if (isCurrent() && result.success) toast(translate(`数据已导出到: ${result.data}`), 'success');
  });

  const handleRestoreData = (asCompany: boolean) => runDataAction(
    asCompany ? 'restore' : 'import',
    asCompany ? translate('恢复企业备份失败') : translate('数据导入失败'),
    async (isCurrent, token, wasClosed) => {
      const bridge = window.electronAPI;
      const api = getCompanyScopedAPI(bridge, token, { allowUserCanceled: true });
      const selection = await api.showOpenDialog({
        title: asCompany ? translate('选择要恢复的企业备份') : translate('选择备份文件'),
        filters: [{ name: asCompany ? translate('ComplianceVault 备份') : translate('ZIP 文件'), extensions: ['zip'] }],
        properties: ['openFile'],
      });
      if (!isCurrent() || !selection.success || selection.data.canceled || !selection.data.filePaths[0]) return;

      const filePath = selection.data.filePaths[0];
      // 主进程校验备份和目标并确认覆盖。成功会主动切换会话版本。
      const result = await (asCompany ? bridge.restoreBackupAsCompany(filePath) : bridge.importData(filePath));
      if (!result.success) {
        if (result.code !== 'USER_CANCELED') throw new Error(result.error || translate('请重试'));
        return;
      }
      if (wasClosed()) return;

      await refreshCompanySession();
      const session = getCurrentCompanySession();
      const restoredCompanyId = asCompany ? (result.data as CompanyInfo | undefined)?.id : token.companyId;
      if (!wasClosed() && session.companyId === restoredCompanyId && session.revision === token.revision + 1) {
        toast(asCompany ? translate('企业备份已恢复并已切换到该企业。') : translate('当前企业数据已恢复。'), 'success');
      }
    },
  );

  const handleSyncData = () => runDataAction('sync', translate('数据同步失败'), async (isCurrent, token) => {
    const api = getCompanyScopedAPI(window.electronAPI, token, { allowUserCanceled: true });
    const fileIds = useRegulationStore.getState().regulationFiles.map(file => file.id);
    for (const id of fileIds) {
      if (!isCurrent()) return;
      const result = await api.syncToVault(id);
      if (!result.success) return;
    }
    if (isCurrent()) toast(translate('同步完成'), 'success');
  });

  return (
    <>
        <div className="shrink-0 px-4 py-3 sm:p-5 border-b border-border flex items-center justify-between">
          <h3 id={titleId} className="text-base font-semibold text-text-heading">{translate("设置")}</h3>
          <button type="button" data-dialog-autofocus aria-label={translate("关闭设置")} onClick={onClose} aria-disabled={saveOperation.busy} className="w-7 h-7 flex items-center justify-center rounded-lg text-text-muted hover:text-text-primary hover:bg-bg-hover motion-control aria-disabled:opacity-50">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
          </button>
        </div>

        {/* Tab switcher */}
        <div className="shrink-0 flex flex-wrap px-3 sm:px-5 pt-3 gap-1">
          {[
            { key: 'general', label: translate('通用') },
            { key: 'api', label: translate('API 配置') },
            { key: 'model', label: translate('语义模型') },
            { key: 'data', label: translate('数据管理') },
          ].map(tab => (
            <button
              key={tab.key}
              onClick={() => setActiveTab(tab.key as any)}
              className={`min-w-0 whitespace-normal px-3 py-1.5 rounded-lg text-xs font-medium leading-snug motion-control ${
                activeTab === tab.key
                  ? 'bg-bg-card text-text-heading'
                  : 'text-text-muted hover:text-text-secondary hover:bg-bg-hover'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <fieldset disabled={saveOperation.busy} className="min-w-0 min-h-0 flex-1 overflow-y-auto p-4 sm:p-5">
          {activeTab === 'general' && (
            <div className="motion-content space-y-5">
              {/* 主题切换 */}
              <div>
                <label className="block text-sm text-text-secondary mb-3 font-medium">{translate("外观模式")}</label>
                <div className="flex gap-2">
                  {[
                    { key: 'dark', label: translate('深色'), icon: '🌙' },
                    { key: 'light', label: translate('浅色'), icon: '☀️' },
                  ].map(mode => (
                    <button
                      key={mode.key}
                      onClick={() => setTheme(mode.key === 'dark')}
                      className={`flex-1 flex items-center justify-center gap-2 px-4 py-3 rounded-xl text-sm font-medium border motion-control ${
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
                <label className="block text-sm text-text-secondary mb-3 font-medium">{translate('界面语言')}</label>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {([
                    ['zh-CN', '简体中文'],
                    ['en', 'English'],
                  ] as const).map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      onClick={() => useLocaleStore.getState().setLanguage(key)}
                      className={`min-w-0 rounded-xl border px-4 py-3 text-sm font-medium leading-snug motion-control ${
                        language === key
                          ? 'bg-accent-primary/15 border-accent-primary text-accent-primary'
                          : 'bg-bg-dark border-border text-text-muted hover:bg-bg-hover hover:text-text-secondary'
                      }`}
                    >
                      <span className="block break-words">{label}</span>
                    </button>
                  ))}
                </div>
                <p className="mt-2 break-words text-xs leading-relaxed text-text-muted">{translate('选择应用界面使用的语言。更改会立即生效，并保存在这台电脑上。')}</p>
              </div>

              <div>
                <label className="block text-sm text-text-secondary mb-2 font-medium">{translate("数据存储路径")}</label>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={activeCompany?.dataPath || ''}
                    readOnly
                    className="min-w-0 flex-1 px-4 py-2.5 bg-bg-dark border border-border rounded-xl text-sm text-text-primary cursor-not-allowed opacity-75"
                    placeholder={translate("未设置数据路径")}
                  />
                  <button ref={browseDataPath} onClick={handleSelectDataPath} aria-disabled={!activeCompany || dataPathOperation.busy} className="px-4 py-2.5 bg-bg-card border border-border text-text-secondary rounded-xl text-sm hover:bg-bg-hover hover:text-text-primary motion-control aria-disabled:opacity-50">
                    {dataPathOperation.busy ? translate('处理中…') : translate('浏览')}
                  </button>
                </div>
                <p className="text-xs text-text-muted mt-2">{translate("此路径在创建公司时设定，可通过\"浏览\"按钮修改")}</p>
                {dataPathOperation.error && (
                  <p role="alert" className="motion-feedback break-words text-xs text-danger mt-2">{dataPathOperation.error}</p>
                )}
              </div>

              <Toggle
                checked={localSettings.autoReasoning}
                onChange={(checked) => setDraft(prev => ({ ...prev, autoReasoning: checked }))}
                label={translate('上传文件后自动执行推理')}
              />

              <div>
                <label className="block text-sm text-text-secondary mb-2 font-medium">{translate("置信度阈值")}</label>
                <div className="flex items-center gap-3">
                  <input
                    type="range"
                    min="0"
                    max="100"
                    value={localSettings.confidenceThreshold}
                    onChange={e => setDraft(prev => ({ ...prev, confidenceThreshold: parseInt(e.target.value) }))}
                    className="flex-1 accent-accent-primary"
                  />
                  <span className="motion-number text-sm text-text-primary w-12 text-right font-medium">{localSettings.confidenceThreshold}%</span>
                </div>
                <p className="break-words text-xs leading-relaxed text-text-muted mt-2">{translate('低于此置信度的推理结果将标记为「建议人工复核」')}</p>
              </div>
            </div>
          )}

          {activeTab === 'api' && (
            <div className="motion-content space-y-5">
              <Toggle
                checked={localSettings.apiEnabled}
                onChange={(checked) => setDraft(prev => ({ ...prev, apiEnabled: checked }))}
                label={translate('启用 API 模式')}
                description={translate('启用后将使用外部 API 进行推理')}
              />

              <div>
                <label className="block text-sm text-text-secondary mb-2 font-medium">{translate("API 提供商")}</label>
                <select
                  value={localSettings.apiProvider}
                  onChange={e => setDraft(prev => ({ ...prev, apiProvider: e.target.value as any, apiModel: '', apiBaseUrl: '' }))}
                  className="w-full px-4 py-2.5 bg-bg-dark border border-border rounded-xl text-sm text-text-primary motion-field focus:border-accent-primary"
                >
                  {PROVIDER_LIST.map(item => (
                    <option key={item.id} value={item.id}>{item.label}</option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-sm text-text-secondary mb-2 font-medium">{translate("鉴权方式")}</label>
                <div className="flex gap-2">
                  {[
                    { key: 'api_key', label: 'API Key' },
                    { key: 'token_plan', label: translate('Token Plan（套餐令牌）') },
                  ].map(method => (
                    <button
                      key={method.key}
                      onClick={() => setDraft(prev => ({ ...prev, apiAuthMethod: method.key as any, apiModel: '', apiBaseUrl: '' }))}
                      className={`flex-1 px-4 py-2.5 rounded-xl text-sm font-medium border motion-control ${
                        localSettings.apiAuthMethod === method.key
                          ? 'bg-accent-primary/15 border-accent-primary text-accent-primary'
                          : 'bg-bg-dark border-border text-text-muted hover:bg-bg-hover hover:text-text-secondary'
                      }`}
                    >
                      {method.label}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label className="block text-sm text-text-secondary mb-2 font-medium">{translate("模型名")}</label>
                <input
                  type="text"
                  value={localSettings.apiModel}
                  onChange={e => setDraft(prev => ({ ...prev, apiModel: e.target.value }))}
                  className="w-full px-4 py-2.5 bg-bg-dark border border-border rounded-xl text-sm text-text-primary motion-field focus:border-accent-primary"
                  placeholder={activeMode.defaultModel || translate('请输入模型名')}
                />
                <p className="text-xs text-text-muted mt-1">{translate("留空则使用上方占位符所示的官方默认模型")}</p>
              </div>

              <div>
                <label className="block text-sm text-text-secondary mb-2 font-medium">Base URL</label>
                <input
                  type="text"
                  value={localSettings.apiBaseUrl}
                  onChange={e => setDraft(prev => ({ ...prev, apiBaseUrl: e.target.value }))}
                  className="w-full px-4 py-2.5 bg-bg-dark border border-border rounded-xl text-sm text-text-primary motion-field focus:border-accent-primary"
                  placeholder={activeMode.baseUrl || translate('请填写端点 URL')}
                />
                {requiresUserBaseUrl(localSettings.apiProvider, localSettings.apiAuthMethod) && !localSettings.apiBaseUrl && (
                  <p className="text-xs mt-1" style={{ color: '#f59e0b' }}>{translate("该厂商无官方套餐端点，请在 Base URL 填写代理网关地址")}</p>
                )}
                {!requiresUserBaseUrl(localSettings.apiProvider, localSettings.apiAuthMethod) && !localSettings.apiBaseUrl && (
                  <p className="text-xs mt-1" style={{ color: 'var(--success, #10b981)' }}>{translate("已使用官方端点，留空即可")}</p>
                )}
                {localSettings.apiAuthMethod === 'token_plan' && localSettings.apiBaseUrl && !localSettings.apiBaseUrl.includes('/anthropic') && !localSettings.apiBaseUrl.includes('/messages') && (
                  <p className="text-xs mt-1" style={{ color: '#f59e0b' }}>
                    ⚠️ Token Plan 模式使用 Anthropic 兼容协议，端点必须以 <code style={{ backgroundColor: 'var(--bg-hover)', padding: '1px 4px', borderRadius: 3 }}>/anthropic</code> {translate("结尾。若填写")} <code style={{ backgroundColor: 'var(--bg-hover)', padding: '1px 4px', borderRadius: 3 }}>/v1</code>（OpenAI 协议路径）将无法连接。建议清空此字段使用官方默认端点。
                  </p>
                )}
                <p className="text-xs text-text-muted mt-1">{translate("留空则使用上方占位符所示的官方默认端点")}</p>
              </div>

              <div>
                <label className="block text-sm text-text-secondary mb-2 font-medium">
                  {localSettings.apiAuthMethod === 'token_plan' ? translate('Token Plan 令牌') : 'API Key'}
                </label>
                <div className="relative">
                  <input
                    type={showCredential ? 'text' : 'password'}
                    value={localSettings.apiAuthMethod === 'token_plan' ? localSettings.apiTokenPlan : localSettings.apiKey}
                    onChange={e => {
                      const v = e.target.value;
                      if (localSettings.apiAuthMethod === 'token_plan') {
                        setDraft(prev => ({ ...prev, apiTokenPlan: v }));
                      } else {
                        setDraft(prev => ({ ...prev, apiKey: v }));
                      }
                    }}
                    className="w-full px-4 py-2.5 pr-11 bg-bg-dark border border-border rounded-xl text-sm text-text-primary motion-field focus:border-accent-primary"
                    placeholder={localSettings.apiAuthMethod === 'token_plan' ? translate('套餐令牌...') : 'sk-...'}
                    autoComplete="off"
                    spellCheck={false}
                  />
                  <button
                    type="button"
                    onClick={() => setShowCredential(prev => !prev)}
                    className="absolute right-2 top-1/2 -translate-y-1/2 w-8 h-8 flex items-center justify-center rounded-lg text-text-muted hover:text-text-primary hover:bg-bg-hover motion-control"
                    title={showCredential ? translate('隐藏令牌') : translate('显示令牌')}
                    aria-label={showCredential ? translate('隐藏 API 凭证') : translate('显示 API 凭证')}
                  >
                    {showCredential ? (
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M9.88 9.88a3 3 0 1 0 4.24 4.24"/>
                        <path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68"/>
                        <path d="M6.61 6.61A13.526 13.526 0 0 0 2 12s3 7 10 7a9.74 9.74 0 0 0 5.39-1.61"/>
                        <line x1="2" y1="2" x2="22" y2="22"/>
                      </svg>
                    ) : (
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/>
                        <circle cx="12" cy="12" r="3"/>
                      </svg>
                    )}
                  </button>
                </div>
                <p className="text-xs text-text-muted mt-2">{translate("凭证仅存储在本地，不会上传到任何服务器（经 safeStorage 加密）；可点击右侧\"小眼睛\"切换显示以校对输入")}</p>
              </div>

              <div>
                <button
                  onClick={async () => {
                    setTesting(true);
                    setTestResult(null);
                    try {
                      const res = await (window.electronAPI as any).testApiConnection(localSettings);
                      setTestResult(res.success ? res.data ?? null : { success: false, latencyMs: 0, httpStatus: 0, statusText: translate('调用失败'), error: res.error });
                    } catch (err: any) {
                      setTestResult({ success: false, latencyMs: 0, httpStatus: 0, statusText: translate('调用失败'), error: err?.message || String(err) });
                    } finally {
                      setTesting(false);
                    }
                  }}
                  disabled={testing}
                  className="px-4 py-2 bg-bg-card border border-border text-text-secondary rounded-xl text-sm hover:bg-bg-hover hover:text-text-primary motion-control disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {testing ? translate('测试中…') : translate('测试连接')}
                </button>
                {testResult && (
                  <div role="status" className="motion-feedback text-xs mt-2">
                    {testResult.success ? (
                      <span style={{ color: 'var(--success, #10b981)' }}>{translate("✓ 连接成功 ·")} {testResult.latencyMs}ms</span>
                    ) : (
                      <span style={{ color: 'var(--danger, #ef4444)' }}>
                        ✗ 连接失败 · HTTP {testResult.httpStatus || 'N/A'} · {testResult.error || testResult.statusText}
                        {testResult.httpStatus === 404 && translate('（端点路径可能不正确，请检查 Base URL 或留空使用官方端点）')}
                      </span>
                    )}
                  </div>
                )}
              </div>

              {/* OpenWeatherMap API 配置 */}
              <div className="border-t border-border pt-5 mt-5">
                <h3 className="text-sm font-medium text-text-heading mb-4">{translate("天气服务配置（OpenWeatherMap）")}</h3>
                <div>
                  <label className="block text-sm text-text-secondary mb-2 font-medium">OpenWeatherMap API Key</label>
                  <div className="relative">
                    <input
                      type={showCredential ? 'text' : 'password'}
                      value={localSettings.openWeatherMapApiKey || ''}
                      onChange={e => setDraft(prev => ({ ...prev, openWeatherMapApiKey: e.target.value }))}
                      className="w-full px-4 py-2.5 pr-11 bg-bg-dark border border-border rounded-xl text-sm text-text-primary motion-field focus:border-accent-primary"
                      placeholder={translate("输入 OpenWeatherMap API Key...")}
                      autoComplete="off"
                      spellCheck={false}
                    />
                    <button
                      type="button"
                      onClick={() => setShowCredential(prev => !prev)}
                      className="absolute right-2 top-1/2 -translate-y-1/2 w-8 h-8 flex items-center justify-center rounded-lg text-text-muted hover:text-text-primary hover:bg-bg-hover motion-control"
                      title={showCredential ? translate('隐藏') : translate('显示')}
                      aria-label={showCredential ? translate('隐藏天气服务凭证') : translate('显示天气服务凭证')}
                    >
                      {showCredential ? (
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                          <path d="M9.88 9.88a3 3 0 1 0 4.24 4.24"/>
                          <path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68"/>
                          <path d="M6.61 6.61A13.526 13.526 0 0 0 2 12s3 7 10 7a9.74 9.74 0 0 0 5.39-1.61"/>
                          <line x1="2" y1="2" x2="22" y2="22"/>
                        </svg>
                      ) : (
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                          <path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/>
                          <circle cx="12" cy="12" r="3"/>
                        </svg>
                      )}
                    </button>
                  </div>
                  <p className="text-xs text-text-muted mt-2">
                    {translate("用于危险作业许可管理模块的天气数据获取。")}
                    <a href="https://openweathermap.org/api" target="_blank" rel="noopener noreferrer" className="text-accent-primary hover:underline ml-1">
                      {translate("获取 API Key")}
                    </a>
                  </p>
                </div>
              </div>
            </div>
          )}

          {activeTab === 'model' && (
            <div className="motion-content space-y-5">
              <div className="bg-bg-dark rounded-xl p-4 border border-border">
                <h4 className="text-sm font-medium text-text-primary mb-3">{translate("模型状态")}</h4>
                <div className="space-y-2 text-sm">
                  <div className="flex items-center gap-2">
                    <div className={`w-2 h-2 rounded-full ${modelStatus.ready ? 'bg-success' : 'bg-danger'}`} />
                    <span className="text-text-secondary">{modelStatus.ready ? translate('模型已加载') : translate('模型未加载')}</span>
                  </div>
                  {modelStatus.error && (
                    <p className="break-words text-xs leading-relaxed text-danger">{translate(modelStatus.error)}</p>
                  )}
                  {modelStatus.path && (
                    <p className="text-xs text-text-muted break-all">{translate("路径:")} {modelStatus.path}</p>
                  )}
                </div>
              </div>

              <div>
                <label className="block text-sm text-text-secondary mb-2 font-medium">{translate("模型文件路径")}</label>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={localSettings.modelPath}
                    onChange={e => setDraft(prev => ({ ...prev, modelPath: e.target.value }))}
                    className="min-w-0 flex-1 px-4 py-2.5 bg-bg-dark border border-border rounded-xl text-sm text-text-primary motion-field focus:border-accent-primary"
                    placeholder="all-MiniLM-L6-v2/model.onnx"
                  />
                  <button onClick={handleSelectModelPath} className="px-4 py-2.5 bg-bg-card border border-border text-text-secondary rounded-xl text-sm hover:bg-bg-hover hover:text-text-primary motion-control">
                    {translate("浏览")}
                  </button>
                </div>
                <p className="text-xs text-text-muted mt-2">{translate("使用 all-MiniLM-L6-v2 ONNX 格式模型，约 80MB")}</p>
              </div>
            </div>
          )}

          {activeTab === 'data' && (
            <div className="motion-content space-y-4">
              <div className="bg-bg-dark rounded-xl p-4 border border-border">
                <h4 className="text-sm font-medium text-text-primary mb-2">{translate("数据导出")}</h4>
                <p className="text-xs text-text-muted mb-3">{translate("导出所有法规数据为 ZIP 压缩包")}</p>
                <button type="button" onClick={handleExportData} disabled={dataOperation.busy} className="px-4 py-2 rounded-xl text-sm font-medium text-white motion-control hover:opacity-90 disabled:opacity-50" style={{ background: 'var(--brand-gradient)' }}>
                  {dataOperation.busy && dataAction === 'export' ? translate('正在导出…') : translate('导出数据')}
                </button>
              </div>

              <div className="bg-bg-dark rounded-xl p-4 border border-border">
                <h4 className="text-sm font-medium text-text-primary mb-2">{translate("数据导入")}</h4>
                <p className="text-xs text-text-muted mb-3">{translate("从 ZIP 备份文件恢复数据（将覆盖当前数据）")}</p>
                <button type="button" onClick={() => handleRestoreData(false)} disabled={dataOperation.busy} className="px-4 py-2 bg-bg-card border border-border text-text-secondary rounded-xl text-sm hover:bg-bg-hover hover:text-text-primary motion-control disabled:opacity-50">
                  {dataOperation.busy && dataAction === 'import' ? translate('正在导入…') : translate('导入数据')}
                </button>
              </div>

              <div className="bg-bg-dark rounded-xl p-4 border border-border">
                <h4 className="text-sm font-medium text-text-primary mb-2">{translate("恢复为新企业")}</h4>
                <p className="text-xs text-text-muted mb-3">{translate("将备份恢复到独立企业，不覆盖当前企业数据。")}</p>
                <button type="button" onClick={() => handleRestoreData(true)} disabled={dataOperation.busy} className="px-4 py-2 bg-bg-card border border-border text-text-secondary rounded-xl text-sm hover:bg-bg-hover hover:text-text-primary motion-control disabled:opacity-50">
                  {dataOperation.busy && dataAction === 'restore' ? translate('正在恢复…') : translate('从 ZIP 备份恢复企业')}
                </button>
              </div>

              <div className="bg-bg-dark rounded-xl p-4 border border-border">
                <h4 className="text-sm font-medium text-text-primary mb-2">{translate("数据同步")}</h4>
                <p className="text-xs text-text-muted mb-3">{translate("手动同步所有法规数据到存储目录")}</p>
                <button type="button" onClick={handleSyncData} disabled={dataOperation.busy} aria-busy={dataOperation.busy && dataAction === 'sync'}
                  className="px-4 py-2 bg-bg-card border border-border text-text-secondary rounded-xl text-sm hover:bg-bg-hover hover:text-text-primary motion-control disabled:opacity-50">
                  {dataOperation.busy && dataAction === 'sync' ? translate('正在同步…') : translate('立即同步')}
                </button>
              </div>
              {dataOperation.busy && <p role="status" className="motion-feedback text-sm text-text-secondary">{dataAction === 'sync' ? translate('正在同步当前企业法规…') : dataAction === 'export' ? translate('正在导出当前企业数据…') : dataAction === 'import' ? translate('正在恢复当前企业数据…') : translate('正在处理当前企业数据…')}</p>}
              {dataOperation.error && <p role="alert" className="motion-feedback text-sm text-danger">{dataOperation.error}</p>}
            </div>
          )}
        </fieldset>

        <div className="shrink-0 px-4 py-3 sm:p-5 border-t border-border">
          {saveOperation.error && <p role="alert" className="motion-feedback mb-3 break-words text-sm text-danger">{saveOperation.error}</p>}
          <div className="flex justify-end gap-2">
            <button onClick={onClose} aria-disabled={saveOperation.busy} className="px-4 py-2 bg-bg-card border border-border text-text-secondary rounded-xl text-sm hover:bg-bg-hover hover:text-text-primary motion-control aria-disabled:opacity-50">
              {translate("取消")}
            </button>
            <button onClick={handleSave} aria-disabled={saveOperation.busy || dataPathOperation.busy} className="px-5 py-2 rounded-xl text-sm font-medium text-white motion-control hover:opacity-90 aria-disabled:opacity-50" style={{ background: 'var(--brand-gradient)' }}>
              {saveOperation.busy ? translate('保存中…') : translate('保存设置')}
            </button>
          </div>
        </div>
        <ConfirmDialog
          open={!!dataPathRequest && isCompanySessionCurrent(dataPathRequest.token)}
          title={translate("确认迁移企业数据")}
          message={dataPathRequest ? [
            translate(`企业：${dataPathRequest.company.name}`),
            translate(`当前目录：${dataPathRequest.company.dataPath}`),
            translate(`迁移目标：${dataPathRequest.destination}`),
            translate('数据库和文件将移动到目标目录。'),
          ].join('\n') : ''}
          variant="warning"
          confirmText={translate('确认迁移')}
          onCancel={closeDataPathConfirmation}
          onConfirm={confirmDataPath}
        />
    </>
  );
}

export default function SettingsDialog() {
  const showSettings = useUIStore(s => s.showSettings);
  const setShowSettings = useUIStore(s => s.setShowSettings);
  const saving = useRef(false);
  const close = useCallback(() => {
    if (!saving.current) setShowSettings(false);
  }, [setShowSettings]);
  const titleId = useId();

  return (
    <ModalSurface
      show={showSettings}
      onCancel={close}
      labelledBy={titleId}
      className="bg-bg-darkest border border-border rounded-2xl w-full max-w-xl max-h-full flex flex-col overflow-hidden shadow-claude-lg"
    >
      <SettingsForm titleId={titleId} onClose={close} saving={saving} />
    </ModalSurface>
  );
}
