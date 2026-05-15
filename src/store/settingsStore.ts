import { create } from 'zustand';

function getAPI() {
  return typeof window !== 'undefined' && window.electronAPI ? window.electronAPI : null;
}

interface AppSettings {
  vaultPath: string;
  apiKey: string;
  apiProvider: 'anthropic' | 'openai';
  apiEnabled: boolean;
  autoReasoning: boolean;
  confidenceThreshold: number;
  modelPath: string;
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
  apiProvider: 'anthropic',
  apiEnabled: false,
  autoReasoning: false,
  confidenceThreshold: 50,
  modelPath: '',
};

export const useSettingsStore = create<SettingsState>((set, get) => ({
  settings: DEFAULT_SETTINGS,
  isLoading: false,

  loadSettings: async () => {
    set({ isLoading: true });
    try {
      const result = await getAPI()?.getSettings();
      if (result?.success) {
        const loaded = { ...DEFAULT_SETTINGS, ...result.data };
        set({ settings: loaded, isLoading: false });

        // Auto-create default vault path if not set
        if (!loaded.vaultPath) {
          try {
            const pathResult = await getAPI()?.getVaultPath?.() || { success: false };
            // Use documents folder as default vault
            const defaultPath = 'vault'; // relative to app working directory
            await getAPI()?.setVaultPath?.(defaultPath);
            // Reload to get the updated path
            const reloaded = await getAPI()?.getSettings();
            if (reloaded?.success && reloaded.data?.vaultPath) {
              set({ settings: { ...DEFAULT_SETTINGS, ...reloaded.data } });
            }
          } catch (e) {
            console.warn('自动创建 Vault 路径失败:', e);
          }
        }
      }
    } catch (error) {
      console.error('加载设置失败:', error);
      set({ isLoading: false });
    }
  },

  saveSettings: async (partial) => {
    const current = get().settings;
    const updated = { ...current, ...partial };
    try {
      await getAPI()?.saveSettings(partial);
      set({ settings: updated });
    } catch (error) {
      console.error('保存设置失败:', error);
    }
  },
}));
