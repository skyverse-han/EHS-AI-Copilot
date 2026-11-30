import React, { useState, useEffect, useCallback, useId } from 'react';
import { useSettingsStore } from '../store/settingsStore';
import { useRegulationStore } from '../store/regulationStore';
import { useUIStore } from '../store/uiStore';
import { useCompanyStore } from '../store/companyStore';
import { useThemeStore } from '../store/themeStore';
import { toast } from './ui';
import { ApiTestResult } from '../ipc/ipcTypes';
import { PROVIDER_LIST, getProviderConfig, getActiveMode, requiresUserBaseUrl } from '../reasoning/apiProviders';
import { restoreCompanyFromBackup } from '../renderer/api/restoreCompanyBackup';
import { captureCompanySession, isCompanySessionCurrent } from '../renderer/api/companySession';
import { ModalSurface } from './ui/ModalSurface';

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

function SettingsForm({ titleId, onClose }: { titleId: string; onClose: () => void }) {
  const settings = useSettingsStore(s => s.settings);
  const saveSettings = useSettingsStore(s => s.saveSettings);
  const loadSettings = useSettingsStore(s => s.loadSettings);
  const modelStatus = useRegulationStore(s => s.modelStatus);
  const refreshModelStatus = useRegulationStore(s => s.refreshModelStatus);
  const activeCompany = useCompanyStore(s => s.activeCompany);
  const updateCompanyDataPath = useCompanyStore(s => s.updateCompanyDataPath);
  const isDarkMode = useThemeStore(s => s.isDarkMode);
  const setTheme = useThemeStore(s => s.setTheme);
  const [localSettings, setLocalSettings] = useState(settings);
  const [activeTab, setActiveTab] = useState<'general' | 'api' | 'model' | 'data'>('general');
  const [dataPathSuccess, setDataPathSuccess] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<ApiTestResult | null>(null);
  const [showCredential, setShowCredential] = useState(false);

  useEffect(() => {
    loadSettings();
    refreshModelStatus();
  }, []);

  useEffect(() => {
    setLocalSettings(settings);
  }, [settings]);

  const activeMode = getActiveMode(getProviderConfig(localSettings.apiProvider), localSettings.apiAuthMethod);

  const handleSave = useCallback(async () => {
    const session = captureCompanySession();
    await saveSettings(localSettings);
    if (isCompanySessionCurrent(session)) onClose();
  }, [saveSettings, localSettings, onClose]);

  const handleSelectDataPath = useCallback(async () => {
    if (!activeCompany || !window.electronAPI) return;

    const result = await window.electronAPI.showOpenDialog({
      title: '选择新的数据存储路径',
      properties: ['openDirectory', 'createDirectory'],
    });

    if (!result.success) {
      if (result.code !== 'USER_CANCELED') toast(result.error || '选择数据路径失败', 'error');
      return;
    }
    if (result.data.canceled || result.data.filePaths.length === 0) return;

    const newPath = result.data.filePaths[0];

    const confirmResult = await window.electronAPI.showMessageBox({
      type: 'warning',
      title: '确认修改数据路径',
      message: '确定要更改数据存储路径吗？',
      detail: `新路径: ${newPath}\n\n此操作将移动所有公司数据到新位置，包括数据库和文件。操作完成后可能需要重启应用。`,
      buttons: ['取消', '确认修改'],
      defaultId: 0,
      cancelId: 0,
    });

    if (!confirmResult.success) {
      if (confirmResult.code !== 'USER_CANCELED') toast(confirmResult.error || '无法确认数据路径修改', 'error');
      return;
    }
    if (confirmResult.data.response !== 1) return;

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
    if (!result.success) {
      if (result.code !== 'USER_CANCELED') toast(result.error || '选择模型文件失败', 'error');
      return;
    }
    if (!result.data.canceled && result.data.filePaths.length > 0) {
      setLocalSettings(prev => ({ ...prev, modelPath: result.data.filePaths[0] }));
    }
  }, []);

  const handleExportData = useCallback(async () => {
    if (!window.electronAPI) return;
    const result = await window.electronAPI.exportData();
    if (result.success) {
      toast(`数据已导出到: ${result.data}`, 'success');
    } else if (result.code !== 'USER_CANCELED') {
      toast(result.error || '数据导出失败', 'error');
    }
  }, []);

  const handleImportData = useCallback(async () => {
    if (!window.electronAPI) return;
    const result = await window.electronAPI.showOpenDialog({
      title: '选择备份文件',
      filters: [{ name: 'ZIP 文件', extensions: ['zip'] }],
      properties: ['openFile'],
    });
    if (!result.success) {
      if (result.code !== 'USER_CANCELED') toast(result.error || '选择备份文件失败', 'error');
      return;
    }
    if (!result.data.canceled && result.data.filePaths.length > 0) {
      const importResult = await window.electronAPI.importData(result.data.filePaths[0]);
      if (importResult.success) {
        toast('数据导入成功，应用将重新加载', 'success');
        window.location.reload();
      } else {
        if (importResult.code !== 'USER_CANCELED') toast(`导入失败: ${importResult.error}`, 'error');
      }
    }
  }, []);

  const handleRestoreAsCompany = useCallback(async () => {
    const restored = await restoreCompanyFromBackup(message => toast(message, 'error'));
    if (restored) toast('企业备份已恢复并已切换到该企业。', 'success');
  }, []);

  return (
    <>
        <div className="shrink-0 px-4 py-3 sm:p-5 border-b border-border flex items-center justify-between">
          <h3 id={titleId} className="text-base font-semibold text-text-heading">设置</h3>
          <button type="button" data-dialog-autofocus aria-label="关闭设置" onClick={onClose} className="w-7 h-7 flex items-center justify-center rounded-lg text-text-muted hover:text-text-primary hover:bg-bg-hover motion-control">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
          </button>
        </div>

        {/* Tab switcher */}
        <div className="shrink-0 flex flex-wrap px-3 sm:px-5 pt-3 gap-1">
          {[
            { key: 'general', label: '通用' },
            { key: 'api', label: 'API 配置' },
            { key: 'model', label: '语义模型' },
            { key: 'data', label: '数据管理' },
          ].map(tab => (
            <button
              key={tab.key}
              onClick={() => setActiveTab(tab.key as any)}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium motion-control ${
                activeTab === tab.key
                  ? 'bg-bg-card text-text-heading'
                  : 'text-text-muted hover:text-text-secondary hover:bg-bg-hover'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-5">
          {activeTab === 'general' && (
            <div className="motion-content space-y-5">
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
                <label className="block text-sm text-text-secondary mb-2 font-medium">数据存储路径</label>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={activeCompany?.dataPath || ''}
                    readOnly
                    className="min-w-0 flex-1 px-4 py-2.5 bg-bg-dark border border-border rounded-xl text-sm text-text-primary cursor-not-allowed opacity-75"
                    placeholder="未设置数据路径"
                  />
                  <button onClick={handleSelectDataPath} className="px-4 py-2.5 bg-bg-card border border-border text-text-secondary rounded-xl text-sm hover:bg-bg-hover hover:text-text-primary motion-control">
                    浏览
                  </button>
                </div>
                <p className="text-xs text-text-muted mt-2">此路径在创建公司时设定，可通过"浏览"按钮修改</p>
                {dataPathSuccess && (
                  <p role="status" className="motion-feedback text-xs text-success mt-2">{dataPathSuccess}</p>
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
                  <span className="motion-number text-sm text-text-primary w-12 text-right font-medium">{localSettings.confidenceThreshold}%</span>
                </div>
                <p className="text-xs text-text-muted mt-2">低于此置信度的推理结果将标记为"建议人工复核"</p>
              </div>
            </div>
          )}

          {activeTab === 'api' && (
            <div className="motion-content space-y-5">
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
                  onChange={e => setLocalSettings(prev => ({ ...prev, apiProvider: e.target.value as any, apiModel: '', apiBaseUrl: '' }))}
                  className="w-full px-4 py-2.5 bg-bg-dark border border-border rounded-xl text-sm text-text-primary motion-field focus:border-accent-primary"
                >
                  {PROVIDER_LIST.map(item => (
                    <option key={item.id} value={item.id}>{item.label}</option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-sm text-text-secondary mb-2 font-medium">鉴权方式</label>
                <div className="flex gap-2">
                  {[
                    { key: 'api_key', label: 'API Key' },
                    { key: 'token_plan', label: 'Token Plan（套餐令牌）' },
                  ].map(method => (
                    <button
                      key={method.key}
                      onClick={() => setLocalSettings(prev => ({ ...prev, apiAuthMethod: method.key as any, apiModel: '', apiBaseUrl: '' }))}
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
                <label className="block text-sm text-text-secondary mb-2 font-medium">模型名</label>
                <input
                  type="text"
                  value={localSettings.apiModel}
                  onChange={e => setLocalSettings(prev => ({ ...prev, apiModel: e.target.value }))}
                  className="w-full px-4 py-2.5 bg-bg-dark border border-border rounded-xl text-sm text-text-primary motion-field focus:border-accent-primary"
                  placeholder={activeMode.defaultModel || '请输入模型名'}
                />
                <p className="text-xs text-text-muted mt-1">留空则使用上方占位符所示的官方默认模型</p>
              </div>

              <div>
                <label className="block text-sm text-text-secondary mb-2 font-medium">Base URL</label>
                <input
                  type="text"
                  value={localSettings.apiBaseUrl}
                  onChange={e => setLocalSettings(prev => ({ ...prev, apiBaseUrl: e.target.value }))}
                  className="w-full px-4 py-2.5 bg-bg-dark border border-border rounded-xl text-sm text-text-primary motion-field focus:border-accent-primary"
                  placeholder={activeMode.baseUrl || '请填写端点 URL'}
                />
                {requiresUserBaseUrl(localSettings.apiProvider, localSettings.apiAuthMethod) && !localSettings.apiBaseUrl && (
                  <p className="text-xs mt-1" style={{ color: '#f59e0b' }}>该厂商无官方套餐端点，请在 Base URL 填写代理网关地址</p>
                )}
                {!requiresUserBaseUrl(localSettings.apiProvider, localSettings.apiAuthMethod) && !localSettings.apiBaseUrl && (
                  <p className="text-xs mt-1" style={{ color: 'var(--success, #10b981)' }}>已使用官方端点，留空即可</p>
                )}
                {localSettings.apiAuthMethod === 'token_plan' && localSettings.apiBaseUrl && !localSettings.apiBaseUrl.includes('/anthropic') && !localSettings.apiBaseUrl.includes('/messages') && (
                  <p className="text-xs mt-1" style={{ color: '#f59e0b' }}>
                    ⚠️ Token Plan 模式使用 Anthropic 兼容协议，端点必须以 <code style={{ backgroundColor: 'var(--bg-hover)', padding: '1px 4px', borderRadius: 3 }}>/anthropic</code> 结尾。若填写 <code style={{ backgroundColor: 'var(--bg-hover)', padding: '1px 4px', borderRadius: 3 }}>/v1</code>（OpenAI 协议路径）将无法连接。建议清空此字段使用官方默认端点。
                  </p>
                )}
                <p className="text-xs text-text-muted mt-1">留空则使用上方占位符所示的官方默认端点</p>
              </div>

              <div>
                <label className="block text-sm text-text-secondary mb-2 font-medium">
                  {localSettings.apiAuthMethod === 'token_plan' ? 'Token Plan 令牌' : 'API Key'}
                </label>
                <div className="relative">
                  <input
                    type={showCredential ? 'text' : 'password'}
                    value={localSettings.apiAuthMethod === 'token_plan' ? localSettings.apiTokenPlan : localSettings.apiKey}
                    onChange={e => {
                      const v = e.target.value;
                      if (localSettings.apiAuthMethod === 'token_plan') {
                        setLocalSettings(prev => ({ ...prev, apiTokenPlan: v }));
                      } else {
                        setLocalSettings(prev => ({ ...prev, apiKey: v }));
                      }
                    }}
                    className="w-full px-4 py-2.5 pr-11 bg-bg-dark border border-border rounded-xl text-sm text-text-primary motion-field focus:border-accent-primary"
                    placeholder={localSettings.apiAuthMethod === 'token_plan' ? '套餐令牌...' : 'sk-...'}
                    autoComplete="off"
                    spellCheck={false}
                  />
                  <button
                    type="button"
                    onClick={() => setShowCredential(prev => !prev)}
                    className="absolute right-2 top-1/2 -translate-y-1/2 w-8 h-8 flex items-center justify-center rounded-lg text-text-muted hover:text-text-primary hover:bg-bg-hover motion-control"
                    title={showCredential ? '隐藏令牌' : '显示令牌'}
                    tabIndex={-1}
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
                <p className="text-xs text-text-muted mt-2">凭证仅存储在本地，不会上传到任何服务器（经 safeStorage 加密）；可点击右侧"小眼睛"切换显示以校对输入</p>
              </div>

              <div>
                <button
                  onClick={async () => {
                    setTesting(true);
                    setTestResult(null);
                    try {
                      const res = await (window.electronAPI as any).testApiConnection(localSettings);
                      setTestResult(res.success ? res.data ?? null : { success: false, latencyMs: 0, httpStatus: 0, statusText: '调用失败', error: res.error });
                    } catch (err: any) {
                      setTestResult({ success: false, latencyMs: 0, httpStatus: 0, statusText: '调用失败', error: err?.message || String(err) });
                    } finally {
                      setTesting(false);
                    }
                  }}
                  disabled={testing}
                  className="px-4 py-2 bg-bg-card border border-border text-text-secondary rounded-xl text-sm hover:bg-bg-hover hover:text-text-primary motion-control disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {testing ? '测试中…' : '测试连接'}
                </button>
                {testResult && (
                  <div role="status" className="motion-feedback text-xs mt-2">
                    {testResult.success ? (
                      <span style={{ color: 'var(--success, #10b981)' }}>✓ 连接成功 · {testResult.latencyMs}ms</span>
                    ) : (
                      <span style={{ color: 'var(--danger, #ef4444)' }}>
                        ✗ 连接失败 · HTTP {testResult.httpStatus || 'N/A'} · {testResult.error || testResult.statusText}
                        {testResult.httpStatus === 404 && '（端点路径可能不正确，请检查 Base URL 或留空使用官方端点）'}
                      </span>
                    )}
                  </div>
                )}
              </div>

              {/* OpenWeatherMap API 配置 */}
              <div className="border-t border-border pt-5 mt-5">
                <h3 className="text-sm font-medium text-text-heading mb-4">天气服务配置（OpenWeatherMap）</h3>
                <div>
                  <label className="block text-sm text-text-secondary mb-2 font-medium">OpenWeatherMap API Key</label>
                  <div className="relative">
                    <input
                      type={showCredential ? 'text' : 'password'}
                      value={localSettings.openWeatherMapApiKey || ''}
                      onChange={e => setLocalSettings(prev => ({ ...prev, openWeatherMapApiKey: e.target.value }))}
                      className="w-full px-4 py-2.5 pr-11 bg-bg-dark border border-border rounded-xl text-sm text-text-primary motion-field focus:border-accent-primary"
                      placeholder="输入 OpenWeatherMap API Key..."
                      autoComplete="off"
                      spellCheck={false}
                    />
                    <button
                      type="button"
                      onClick={() => setShowCredential(prev => !prev)}
                      className="absolute right-2 top-1/2 -translate-y-1/2 w-8 h-8 flex items-center justify-center rounded-lg text-text-muted hover:text-text-primary hover:bg-bg-hover motion-control"
                      title={showCredential ? '隐藏' : '显示'}
                      tabIndex={-1}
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
                    用于危险作业许可管理模块的天气数据获取。
                    <a href="https://openweathermap.org/api" target="_blank" rel="noopener noreferrer" className="text-accent-primary hover:underline ml-1">
                      获取 API Key
                    </a>
                  </p>
                </div>
              </div>
            </div>
          )}

          {activeTab === 'model' && (
            <div className="motion-content space-y-5">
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
                    className="min-w-0 flex-1 px-4 py-2.5 bg-bg-dark border border-border rounded-xl text-sm text-text-primary motion-field focus:border-accent-primary"
                    placeholder="all-MiniLM-L6-v2/model.onnx"
                  />
                  <button onClick={handleSelectModelPath} className="px-4 py-2.5 bg-bg-card border border-border text-text-secondary rounded-xl text-sm hover:bg-bg-hover hover:text-text-primary motion-control">
                    浏览
                  </button>
                </div>
                <p className="text-xs text-text-muted mt-2">使用 all-MiniLM-L6-v2 ONNX 格式模型，约 80MB</p>
              </div>
            </div>
          )}

          {activeTab === 'data' && (
            <div className="motion-content space-y-4">
              <div className="bg-bg-dark rounded-xl p-4 border border-border">
                <h4 className="text-sm font-medium text-text-primary mb-2">数据导出</h4>
                <p className="text-xs text-text-muted mb-3">导出所有法规数据为 ZIP 压缩包</p>
                <button onClick={handleExportData} className="px-4 py-2 rounded-xl text-sm font-medium text-white motion-control hover:opacity-90" style={{ background: 'var(--brand-gradient)' }}>
                  导出数据
                </button>
              </div>

              <div className="bg-bg-dark rounded-xl p-4 border border-border">
                <h4 className="text-sm font-medium text-text-primary mb-2">数据导入</h4>
                <p className="text-xs text-text-muted mb-3">从 ZIP 备份文件恢复数据（将覆盖当前数据）</p>
                <button onClick={handleImportData} className="px-4 py-2 bg-bg-card border border-border text-text-secondary rounded-xl text-sm hover:bg-bg-hover hover:text-text-primary motion-control">
                  导入数据
                </button>
              </div>

              <div className="bg-bg-dark rounded-xl p-4 border border-border">
                <h4 className="text-sm font-medium text-text-primary mb-2">恢复为新企业</h4>
                <p className="text-xs text-text-muted mb-3">将备份恢复到独立企业，不覆盖当前企业数据。</p>
                <button onClick={handleRestoreAsCompany} className="px-4 py-2 bg-bg-card border border-border text-text-secondary rounded-xl text-sm hover:bg-bg-hover hover:text-text-primary motion-control">
                  从 ZIP 备份恢复企业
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
                  className="px-4 py-2 bg-bg-card border border-border text-text-secondary rounded-xl text-sm hover:bg-bg-hover hover:text-text-primary motion-control"
                >
                  立即同步
                </button>
              </div>
            </div>
          )}
        </div>

        <div className="shrink-0 px-4 py-3 sm:p-5 border-t border-border flex justify-end gap-2">
          <button onClick={() => { setLocalSettings(settings); onClose(); }} className="px-4 py-2 bg-bg-card border border-border text-text-secondary rounded-xl text-sm hover:bg-bg-hover hover:text-text-primary motion-control">
            取消
          </button>
          <button onClick={handleSave} className="px-5 py-2 rounded-xl text-sm font-medium text-white motion-control hover:opacity-90" style={{ background: 'var(--brand-gradient)' }}>
            保存设置
          </button>
        </div>
    </>
  );
}

export default function SettingsDialog() {
  const showSettings = useUIStore(s => s.showSettings);
  const setShowSettings = useUIStore(s => s.setShowSettings);
  const close = useCallback(() => setShowSettings(false), [setShowSettings]);
  const titleId = useId();

  return (
    <ModalSurface
      show={showSettings}
      onCancel={close}
      labelledBy={titleId}
      className="bg-bg-darkest border border-border rounded-2xl w-full max-w-xl max-h-full flex flex-col overflow-hidden shadow-claude-lg"
    >
      <SettingsForm titleId={titleId} onClose={close} />
    </ModalSurface>
  );
}
