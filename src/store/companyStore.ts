import { create } from 'zustand';

function getAPI() {
  return typeof window !== 'undefined' && window.electronAPI ? window.electronAPI : null;
}

export interface CompanyInfo {
  id: string;
  name: string;
  industry: string;
  contactPerson: string;
  contactEmail: string;
  dataPath: string;
  createdAt: number;
}

interface CompanyState {
  companies: CompanyInfo[];
  activeCompany: CompanyInfo | null;
  needsSetup: boolean;
  isLoading: boolean;

  loadCompanyConfig: () => Promise<void>;
  createCompany: (info: { name: string; industry?: string; contactPerson?: string; contactEmail?: string; basePath?: string }) => Promise<CompanyInfo | null>;
  switchCompany: (id: string) => Promise<void>;
  deleteCompany: (id: string) => Promise<void>;
}

export const useCompanyStore = create<CompanyState>((set, get) => ({
  companies: [],
  activeCompany: null,
  needsSetup: false,
  isLoading: false,

  loadCompanyConfig: async () => {
    set({ isLoading: true });
    try {
      const api = getAPI();
      // Check if setup is needed
      const setupResult = await api?.needsSetup();
      if (setupResult?.success && setupResult.data === true) {
        set({ needsSetup: true, isLoading: false });
        return;
      }

      // Load full config
      const result = await api?.getCompanyConfig();
      if (result?.success && result.data) {
        const config = result.data;
        const activeCompany = config.companies.find((c: CompanyInfo) => c.id === config.activeCompanyId) || null;
        set({
          companies: config.companies || [],
          activeCompany,
          needsSetup: !activeCompany,
          isLoading: false,
        });
      } else {
        set({ needsSetup: true, isLoading: false });
      }
    } catch (error) {
      console.error('加载公司配置失败:', error);
      set({ needsSetup: true, isLoading: false });
    }
  },

  createCompany: async (info) => {
    try {
      const api = getAPI();
      if (!api) {
        throw new Error('Electron API 未加载，请确保应用在 Electron 环境中运行');
      }
      console.log('[companyStore] 调用 createCompany IPC, info:', info);
      const result = await api.createCompany(info);
      console.log('[companyStore] createCompany 返回:', result);
      if (result?.success && result.data) {
        const company = result.data as CompanyInfo;
        set(s => ({
          companies: [...s.companies, company],
          activeCompany: s.needsSetup ? company : s.activeCompany,
          needsSetup: false,
        }));
        return company;
      } else {
        throw new Error(result?.error || '服务器未返回成功状态');
      }
    } catch (error: any) {
      console.error('[companyStore] 创建公司失败:', error);
      throw error;
    }
  },

  switchCompany: async (id) => {
    try {
      const result = await getAPI()?.switchCompany(id);
      if (result?.success && result.data) {
        const company = result.data as CompanyInfo;
        set({ activeCompany: company });
        const { useRegulationStore } = await import('./regulationStore');
        useRegulationStore.setState({ regulationFiles: [], articles: [], articlesMap: {}, currentFile: null });
        useRegulationStore.getState().loadRegulationFiles();
      }
    } catch (error) {
      console.error('切换公司失败:', error);
    }
  },

  deleteCompany: async (id) => {
    try {
      const api = getAPI();
      if (!api) {
        throw new Error('Electron API 未加载');
      }
      const result = await api.deleteCompany(id);
      if (!result?.success) {
        throw new Error(result?.error || '删除公司失败');
      }
      const remainingCompany = result.data as CompanyInfo | null;
      set(s => ({
        companies: s.companies.filter(c => c.id !== id),
        activeCompany: remainingCompany,
        needsSetup: !remainingCompany,
      }));
      if (remainingCompany) {
        const { useRegulationStore } = await import('./regulationStore');
        useRegulationStore.setState({ regulationFiles: [], articles: [], articlesMap: {}, currentFile: null });
        useRegulationStore.getState().loadRegulationFiles();
      }
    } catch (error) {
      console.error('删除公司失败:', error);
      throw error;
    }
  },
}));
