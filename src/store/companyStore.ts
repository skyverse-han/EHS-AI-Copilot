import { create } from 'zustand';
import { StartupState } from '../types';
import {
  captureCompanySession,
  createCompanySessionSetter,
  getCompanyScopedAPI,
  getCurrentCompanySession,
  isCompanySessionCurrent,
  refreshCompanySession,
  StaleCompanySessionError,
} from '../renderer/api/companySession';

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
  error: string | null;

  loadCompanyConfig: () => Promise<void>;
  createCompany: (info: { name: string; industry?: string; contactPerson?: string; contactEmail?: string; basePath?: string }) => Promise<CompanyInfo | null>;
  switchCompany: (id: string) => Promise<void>;
  deleteCompany: (id: string) => Promise<void>;
  updateCompanyDataPath: (id: string, newBasePath: string) => Promise<CompanyInfo>;
  recoverCompany: (dataPath: string) => Promise<CompanyInfo | null>;
  scanCompanyData: (scanPath?: string) => Promise<any[]>;
  validateCompanyData: (dirPath: string) => Promise<any>;
}

function throwOnFailure(result: any, fallback: string): void {
  if (!result?.success) throw new Error(result?.error || fallback);
}

function companyFromConfig(config: any): { companies: CompanyInfo[]; activeCompany: CompanyInfo | null } {
  const companies = Array.isArray(config?.companies) ? config.companies as CompanyInfo[] : [];
  return {
    companies,
    activeCompany: companies.find(company => company.id === config?.activeCompanyId) || null,
  };
}

export const useCompanyStore = create<CompanyState>((set, get) => ({
  companies: [],
  activeCompany: null,
  needsSetup: false,
  startupState: { type: 'loading' },
  isLoading: false,
  error: null,

  loadCompanyConfig: async () => {
    const token = captureCompanySession();
    const scopedSet = createCompanySessionSetter(set, token);
    const api = getCompanyScopedAPI(getAPI(), token);
    scopedSet({ isLoading: true, error: null });
    try {
      if (!api) throw new Error('Electron API 未加载');
      const stateResult = await api.getStartupState();
      throwOnFailure(stateResult, '读取启动状态失败');
      const startupState = stateResult.data as StartupState;
      let companies: CompanyInfo[] = [];
      let activeCompany: CompanyInfo | null = null;
      if (startupState.type === 'company_selection' || startupState.type === 'config_recovery' || startupState.type === 'ready') {
        const configResult = await api.getCompanyConfig();
        throwOnFailure(configResult, '读取公司配置失败');
        ({ companies, activeCompany } = companyFromConfig(configResult.data));
      }
      scopedSet({
        startupState,
        needsSetup: startupState.type !== 'ready',
        companies,
        activeCompany,
        isLoading: false,
        error: null,
      });
    } catch (error) {
      if (!isCompanySessionCurrent(token)) return;
      console.error('加载公司配置失败:', error);
      scopedSet({ isLoading: false, error: error instanceof Error ? error.message : String(error) });
    }
  },

  createCompany: async (info) => {
    const api = getAPI();
    if (!api) throw new Error('Electron API 未加载，请确保应用在 Electron 环境中运行');
    const result = await api.createCompany(info);
    throwOnFailure(result, '创建公司失败');
    if (!result.data) throw new Error('创建公司未返回公司信息');
    const company = result.data as CompanyInfo;
    const session = await refreshCompanySession();
    set(s => ({
      companies: [...s.companies.filter(item => item.id !== company.id), company],
      activeCompany: session.companyId === company.id ? company : s.activeCompany,
      needsSetup: session.companyId === null,
      startupState: session.companyId === null ? { type: 'first_time' } : { type: 'ready' },
    }));
    return company;
  },

  switchCompany: async (id) => {
    const api = getAPI();
    if (!api) throw new Error('Electron API 未加载');
    const result = await api.switchCompany(id);
    throwOnFailure(result, '切换公司失败');
    const company = result.data as CompanyInfo;
    if (!company?.id) throw new Error('切换公司未返回有效公司信息');
    const session = await refreshCompanySession();
    if (session.companyId !== company.id) throw new Error('切换结果与主进程企业会话不一致');
    set(s => ({
      companies: [...s.companies.filter(item => item.id !== company.id), company],
      activeCompany: company,
      needsSetup: false,
      startupState: { type: 'ready' },
    }));
  },

  deleteCompany: async (id) => {
    const token = captureCompanySession();
    const api = getAPI();
    if (!api) throw new Error('Electron API 未加载');
    const result = await api.deleteCompany(id);
    throwOnFailure(result, '删除公司失败');
    const remainingCompany = result.data as CompanyInfo | null;
    await refreshCompanySession();
    const session = getCurrentCompanySession();
    const deletingActive = token.companyId === id;
    const expectedCompanyId = deletingActive ? remainingCompany?.id ?? null : token.companyId;
    // 只有删除活动企业才会更换会话；删除其他企业不会重开当前数据库。
    if (session.revision !== token.revision + Number(deletingActive) ||
        session.companyId !== expectedCompanyId || (remainingCompany?.id ?? null) !== expectedCompanyId) {
      throw new StaleCompanySessionError();
    }
    set(s => ({
      companies: s.companies.filter(company => company.id !== id),
      activeCompany: remainingCompany,
      needsSetup: !remainingCompany,
      startupState: remainingCompany ? { type: 'ready' } : { type: 'first_time' },
    }));
  },

  updateCompanyDataPath: async (id, newBasePath) => {
    const token = captureCompanySession();
    const api = getAPI();
    if (!api) throw new Error('Electron API 未加载');
    const result = await api.updateCompanyDataPath(id, newBasePath);
    throwOnFailure(result, '更新数据路径失败');
    const updatedCompany = result.data as CompanyInfo;
    if (updatedCompany?.id !== id) throw new Error('更新数据路径未返回目标企业信息');
    await refreshCompanySession();
    const session = getCurrentCompanySession();
    // 迁移活动企业会重开数据库并递增版本，其他企业的迁移不改变会话。
    if (session.companyId !== token.companyId || session.revision !== token.revision + Number(token.companyId === id)) {
      throw new StaleCompanySessionError();
    }
    set(s => ({
      companies: s.companies.map(company => company.id === id ? updatedCompany : company),
      activeCompany: s.activeCompany?.id === id ? updatedCompany : s.activeCompany,
    }));
    return updatedCompany;
  },

  recoverCompany: async (dataPath) => {
    const api = getAPI();
    if (!api) throw new Error('Electron API 未加载');
    const result = await api.recoverCompany(dataPath);
    throwOnFailure(result, '恢复公司数据失败');
    const company = result.data as CompanyInfo;
    if (!company?.id) throw new Error('恢复公司数据未返回公司信息');
    const session = await refreshCompanySession();
    if (session.companyId !== company.id) throw new Error('恢复结果与主进程企业会话不一致');
    set(s => ({
      companies: [...s.companies.filter(item => item.id !== company.id), company],
      activeCompany: company,
      startupState: { type: 'ready' },
      needsSetup: false,
    }));
    return company;
  },

  scanCompanyData: async (scanPath) => {
    const api = getAPI();
    if (!api) throw new Error('Electron API 未加载');
    const result = await api.scanCompanyData(scanPath);
    throwOnFailure(result, '扫描公司数据失败');
    return result.data || [];
  },

  validateCompanyData: async (dirPath) => {
    const api = getAPI();
    if (!api) return { valid: false, error: 'API 未加载' };
    const result = await api.validateCompanyData(dirPath);
    if (!result?.success) return { valid: false, error: result?.error || '校验公司数据失败' };
    return result.data;
  },
}));
