import { captureCompanySession, createCompanySessionSetter, getCompanyScopedAPI, isCompanySessionCurrent } from '../renderer/api/companySession';
import { create } from 'zustand';
import { AppSettings } from '../ipc/ipcTypes';

function getAPI() {
  return typeof window !== 'undefined' && window.electronAPI ? window.electronAPI : null;
}

interface SettingsState {
  settings: AppSettings;
  isLoading: boolean;

  loadSettings: () => Promise<void>;
  saveSettings: (partial: Partial<AppSettings>) => Promise<void>;
}

const DEFAULT_SETTINGS: AppSettings = {
  vaultPath: '',
  apiKey: '',
  apiTokenPlan: '',
  apiProvider: 'anthropic',
  apiAuthMethod: 'api_key',
  apiModel: '',
  apiBaseUrl: '',
  apiEnabled: false,
  autoReasoning: false,
  confidenceThreshold: 50,
  modelPath: '',
};

export const useSettingsStore = create<SettingsState>((set, get) => ({
  settings: DEFAULT_SETTINGS,
  isLoading: false,

  loadSettings: async () => {
    const __companySessionToken = captureCompanySession();
    const __setForCompanySession = createCompanySessionSetter(set, __companySessionToken);
    __setForCompanySession({ isLoading: true });
    try {
      const result = await getCompanyScopedAPI(getAPI(), __companySessionToken)?.getSettings();
      if (result?.success) {
        const loaded = { ...DEFAULT_SETTINGS, ...result.data };

        // 错误端点自动校正：检测已知的错误 Base URL 并清空，回退到官方默认端点
        // 场景：用户在 token_plan 模式下误填了 OpenAI 兼容路径（/v1、/v1/chat/completions、/compatible-mode）
        //      但所选厂商的 token_plan 实际应走 anthropic 兼容端点（/anthropic）
        // 注意：必须在校正完成后再 set 状态，否则 UI 仍显示旧 URL
        if (loaded.apiAuthMethod === 'token_plan' && loaded.apiBaseUrl) {
          const url = loaded.apiBaseUrl.toLowerCase();
          const isOpenAiCompatiblePath =
            url.includes('/v1/chat/completions') ||
            url.includes('/compatible-mode') ||
            /\/v1(\/|$|\?)/.test(url); // 末尾 /v1 或 /v1/ 或 /v1? 但不匹配 /v1beta (gemini)
          // 仅当厂商有官方 token plan 端点时才校正（custom / openai / gemini 的 token_plan 不校正）
          const hasOfficialTokenPlanEndpoint =
            loaded.apiProvider === 'anthropic' ||
            loaded.apiProvider === 'deepseek' ||
            loaded.apiProvider === 'qwen' ||
            loaded.apiProvider === 'glm' ||
            loaded.apiProvider === 'kimi' ||
            loaded.apiProvider === 'minimax' ||
            loaded.apiProvider === 'mimo';
          if (isOpenAiCompatiblePath && hasOfficialTokenPlanEndpoint) {
            console.warn('[settingsStore] 检测到 token_plan 模式下误填的 OpenAI 兼容路径，自动清空 apiBaseUrl:', loaded.apiBaseUrl);
            loaded.apiBaseUrl = '';
            // 持久化校正后的设置（异步，不阻塞加载）
            try {
              await getCompanyScopedAPI(getAPI(), __companySessionToken)?.saveSettings({ apiBaseUrl: '' });
            } catch (e) {
      if (!isCompanySessionCurrent(__companySessionToken)) return undefined as never;
              console.warn('[settingsStore] 持久化 apiBaseUrl 校正失败:', e);
            }
          }
        }

        __setForCompanySession({ settings: loaded, isLoading: false });

        // Auto-create default vault path if not set
        if (!loaded.vaultPath) {
          try {
            const pathResult = await getCompanyScopedAPI(getAPI(), __companySessionToken)?.getVaultPath?.() || { success: false };
            // Use documents folder as default vault
            const defaultPath = 'vault'; // relative to app working directory
            await getCompanyScopedAPI(getAPI(), __companySessionToken)?.setVaultPath?.(defaultPath);
            // Reload to get the updated path
            const reloaded = await getCompanyScopedAPI(getAPI(), __companySessionToken)?.getSettings();
            if (reloaded?.success && reloaded.data?.vaultPath) {
              __setForCompanySession({ settings: { ...DEFAULT_SETTINGS, ...reloaded.data } });
            }
          } catch (e) {
      if (!isCompanySessionCurrent(__companySessionToken)) return undefined as never;
            console.warn('自动创建 Vault 路径失败:', e);
          }
        }
      }
    } catch (error) {
      if (!isCompanySessionCurrent(__companySessionToken)) return undefined as never;
      console.error('加载设置失败:', error);
      __setForCompanySession({ isLoading: false });
    }
  },

  saveSettings: async (partial) => {
    const __companySessionToken = captureCompanySession();
    const __setForCompanySession = createCompanySessionSetter(set, __companySessionToken);
    const current = get().settings;
    const updated = { ...current, ...partial };
    try {
      await getCompanyScopedAPI(getAPI(), __companySessionToken)?.saveSettings(partial);
      __setForCompanySession({ settings: updated });
    } catch (error) {
      if (!isCompanySessionCurrent(__companySessionToken)) return undefined as never;
      console.error('保存设置失败:', error);
    }
  },
}));

export const resetSettingsStore = () => useSettingsStore.setState({
  settings: DEFAULT_SETTINGS,
  isLoading: false,
});
