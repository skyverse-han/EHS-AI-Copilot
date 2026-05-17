import { create } from 'zustand';
import { StartupState } from '../types';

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
  startupState: StartupState;
  isLoading: boolean;

  loadCompanyConfig: () => Promise<void>;
  createCompany: (info: { name: string; industry?: string; contactPerson?: string; contactEmail?: string; basePath?: string }) => Promise<CompanyInfo | null>;
  switchCompany: (id: string) => Promise<void>;
  deleteCompany: (id: string) => Promise<void>;
  updateCompanyDataPath: (id: string, newBasePath: string) => Promise<CompanyInfo>;
  recoverCompany: (dataPath: string) => Promise<CompanyInfo | null>;
  scanCompanyData: (scanPath?: string) => Promise<any[]>;
  validateCompanyData: (dirPath: string) => Promise<any>;
}

export const useCompanyStore = create<CompanyState>((set, get) => ({
  companies: [],
  activeCompany: null,
  needsSetup: false,
  startupState: { type: 'loading' },
  isLoading: false,

  loadCompanyConfig: async () => {
    set({ isLoading: true });
    try {
      const api = getAPI();
      const stateResult = await api?.getStartupState();
      if (stateResult?.success && stateResult.data) {
        const state = stateResult.data;
        set({
          startupState: state,
          needsSetup: state.type !== 'ready',
          isLoading: false,
        });
        if (state.type === 'company_selection' || state.type === 'config_recovery') {
          const configResult = await api?.getCompanyConfig();
          if (configResult?.success && configResult.data) {
            const config = configResult.data;
            const activeCompany = config.companies.find((c: CompanyInfo) => c.id === config.activeCompanyId) || null;
            set({ companies: config.companies || [], activeCompany });
          }
        } else if (state.type === 'ready') {
          const configResult = await api?.getCompanyConfig();
          if (configResult?.success && configResult.data) {
            const config = configResult.data;
            const activeCompany = config.companies.find((c: CompanyInfo) => c.id === config.activeCompanyId) || null;
            set({
              companies: config.companies || [],
              activeCompany,
            });
          }
        }
      } else {
        set({ startupState: { type: 'first_time' }, needsSetup: true, isLoading: false });
      }
    } catch (error) {
      console.error('加载公司配置失败:', error);
      set({ startupState: { type: 'first_time' }, needsSetup: true, isLoading: false });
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
          startupState: { type: 'ready' },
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
        startupState: remainingCompany ? { type: 'ready' } : { type: 'first_time' },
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

  updateCompanyDataPath: async (id, newBasePath) => {
    try {
      const api = getAPI();
      if (!api) {
        throw new Error('Electron API 未加载');
      }
      const result = await api.updateCompanyDataPath(id, newBasePath);
      if (!result?.success) {
        throw new Error(result?.error || '更新数据路径失败');
      }
      const updatedCompany = result.data as CompanyInfo;
      set(s => ({
        companies: s.companies.map(c => c.id === id ? updatedCompany : c),
        activeCompany: s.activeCompany?.id === id ? updatedCompany : s.activeCompany,
      }));
      return updatedCompany;
    } catch (error) {
      console.error('更新数据路径失败:', error);
      throw error;
    }
  },

  recoverCompany: async (dataPath) => {
    try {
      const api = getAPI();
      if (!api) throw new Error('Electron API 未加载');
      const result = await api.recoverCompany(dataPath);
      if (result?.success && result.data) {
        const company = result.data as CompanyInfo;
        set(s => ({
          companies: [...s.companies.filter(c => c.id !== company.id), company],
          activeCompany: company,
          startupState: { type: 'ready' },
          needsSetup: false,
        }));
        const { useRegulationStore } = await import('./regulationStore');
        useRegulationStore.setState({ regulationFiles: [], articles: [], articlesMap: {}, currentFile: null });
        useRegulationStore.getState().loadRegulationFiles();
        return company;
      }
      throw new Error(result?.error || '恢复公司数据失败');
    } catch (error: any) {
      console.error('恢复公司数据失败:', error);
      throw error;
    }
  },

  scanCompanyData: async (scanPath) => {
    try {
      const api = getAPI();
      if (!api) return [];
      const result = await api.scanCompanyData(scanPath);
      return result?.success ? (result.data || []) : [];
    } catch (error) {
      console.error('扫描公司数据失败:', error);
      return [];
    }
  },

  validateCompanyData: async (dirPath) => {
    try {
      const api = getAPI();
      if (!api) return { valid: false, error: 'API 未加载' };
      const result = await api.validateCompanyData(dirPath);
      return result?.success ? result.data : { valid: false, error: result?.error };
    } catch (error: any) {
      return { valid: false, error: error.message };
    }
  },
}));
