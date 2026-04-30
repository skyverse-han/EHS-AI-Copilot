import { create } from 'zustand';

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
      const result = await window.electronAPI.getSettings();
      if (result.success) {
        set({ settings: { ...DEFAULT_SETTINGS, ...result.data }, isLoading: false });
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
      await window.electronAPI.saveSettings(partial);
      set({ settings: updated });
    } catch (error) {
      console.error('保存设置失败:', error);
    }
  },
}));
