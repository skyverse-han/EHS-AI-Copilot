import { create } from 'zustand';
import { persist } from 'zustand/middleware';

export type AppLanguage = 'zh-CN' | 'en';

interface LocaleState {
  language: AppLanguage;
  setLanguage: (language: AppLanguage) => void;
}

export const useLocaleStore = create<LocaleState>()(
  persist(
    (set) => ({
      language: 'zh-CN',
      setLanguage: (language) => set({ language }),
    }),
    {
      name: 'compliance-vault-locale',
      partialize: (state) => ({ language: state.language }),
    },
  ),
);
