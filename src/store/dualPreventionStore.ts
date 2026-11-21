import type { RiskCompanyProfile } from '../contracts/remediation';
import type { RegulationScopeSnapshot } from '../contracts/regulationScope';
import { captureCompanySession, createCompanySessionSetter, getCompanyScopedAPI, isCompanySessionCurrent } from '../renderer/api/companySession';
import { create } from 'zustand';
import { CompanyInfo } from './companyStore';

let profileRequest = 0;
let riskItemsRequest = 0;

function getAPI() {
  return typeof window !== 'undefined' && window.electronAPI ? window.electronAPI : null;
}

function toCamelCaseRow<T>(input: unknown): T {
  if (Array.isArray(input)) return input.map(item => toCamelCaseRow(item)) as T;
  if (!input || typeof input !== 'object') return input as T;
  const output: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input)) {
    const camelKey = key.replace(/_([a-z])/g, (_match, letter: string) => letter.toUpperCase());
    output[camelKey] = Array.isArray(value) ? value.map(item => toCamelCaseRow(item)) : value;
  }
  return output as T;
}

function responseData<T>(response: unknown): T {
  if (!response || typeof response !== 'object' || !('success' in response) || response.success !== true) {
    const failure = response as { error?: string } | null;
    throw new Error(failure?.error || 'IPC 返回了无效结果');
  }
  return toCamelCaseRow<T>((response as { data?: unknown }).data);
}

function companyProfileFromInfo(company: CompanyInfo): RiskCompanyProfile {
  return {
    id: String(company.id),
    name: company.name,
    industry: company.industry || '',
    scale: '',
    processDesc: '',
    specialEquipment: [],
    chemicals: [],
    riskTags: [],
  };
}

// 类型定义

export interface Activity {
  id?: number;
  companyId: string;
  name: string;
  activityType: 'regular' | 'unusual' | 'emergency';
  sortOrder: number;
  status: 'draft' | 'confirmed';
  source: 'ai' | 'manual';
  createdAt?: string;
  updatedAt?: string;
}

export interface RiskItem {
  regulationScope?: RegulationScopeSnapshot;
  id?: number;
  activityId: number;
  companyId: string;
  hazardSource: string;
  hazardCategory: 'energy' | 'material' | 'behavior' | 'environment';
  accidentType: string;
  evalMethod: 'lec' | 'matrix';
  // LEC 参数
  lecL?: number;
  lecE?: number;
  lecC?: number;
  lecD?: number;
  // 矩阵评级
  matrixLikelihood?: string;
  matrixSeverity?: string;
  matrixLevel?: string;
  // 统一等级
  riskLevel: 'red' | 'orange' | 'yellow' | 'blue';
  legalBasis?: string[];
  aiAdjusted: boolean;
  adjustReason?: string;
  createdAt?: string;
  updatedAt?: string;
}

type RiskItemInput = Omit<RiskItem, 'legalBasis' | 'aiAdjusted'> & {
  legalBasis?: string[] | string | null;
  aiAdjusted: boolean | number;
};

function normalizeLegalBasis(legalBasis: RiskItemInput['legalBasis']): string[] {
  if (Array.isArray(legalBasis)) return legalBasis;
  if (!legalBasis?.trim()) return [];

  try {
    const parsed: unknown = JSON.parse(legalBasis);
    if (Array.isArray(parsed) && parsed.every(value => typeof value === 'string')) {
      return parsed;
    }
  } catch {
    // 历史记录也可直接存放法规文本。
  }
  return [legalBasis];
}

function normalizeRiskItem(item: RiskItemInput): RiskItem {
  return {
    ...item,
    legalBasis: normalizeLegalBasis(item.legalBasis),
    aiAdjusted: Boolean(item.aiAdjusted),
  };
}

function serializeRiskItem(item: Partial<RiskItemInput>) {
  const row = { ...item };
  if (Array.isArray(item.legalBasis)) row.legalBasis = JSON.stringify(item.legalBasis);
  if (typeof item.aiAdjusted === 'boolean') row.aiAdjusted = Number(item.aiAdjusted);
  return row;
}

export interface ControlMeasure {
  regulationScope?: RegulationScopeSnapshot;
  id?: number;
  riskItemId: number;
  hierarchy: 'eliminate' | 'substitute' | 'engineering' | 'administrative' | 'ppe';
  controlLevel: 'company' | 'workshop' | 'team' | 'post';
  content: string;
  responsibleRole?: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface InspectionItem {
  regulationScope?: RegulationScopeSnapshot;
  id?: number;
  riskItemId: number;
  companyId: string;
  frequency: 'daily' | 'weekly' | 'monthly' | 'quarterly' | 'yearly';
  controlLevel: 'post' | 'team' | 'workshop' | 'company';
  content: string;
  standard: string;
  sourceControlMeasureId?: number;
  sourceControlMeasureContent?: string;
  method?: string;
  responsibleRole?: string;
  createdAt?: string;
  updatedAt?: string;
}

interface DualPreventionState {
  // 当前企业的风险资料
  companyProfile: RiskCompanyProfile | null;
  currentStep: 1 | 2 | 3 | 4 | 5;

  // 数据
  activities: Activity[];
  riskItems: RiskItem[];

  // 状态
  isLoading: boolean;
  isGenerating: boolean;
  generationProgress: number;
  error: string | null;

  // Actions - 企业信息
  loadCompanyProfile: (id: string) => Promise<void>;
  saveCompanyProfile: (data: Omit<RiskCompanyProfile, 'id'>) => Promise<boolean>;

  // Actions - 步骤导航
  setCurrentStep: (step: 1 | 2 | 3 | 4 | 5) => void;

  // Actions - 作业活动
  loadActivities: () => Promise<void>;
  saveActivities: (activities: Activity[]) => Promise<void>;
  deleteActivity: (id: number) => Promise<void>;
  generateActivities: () => Promise<void>;

  // Actions - 风险条目
  loadRiskItems: (activityId: number, isRelevant?: () => boolean) => Promise<boolean>;
  saveRiskItems: (items: RiskItemInput[]) => Promise<void>;
  deleteRiskItem: (id: number) => Promise<void>;
  updateRiskItem: (id: number, updates: Partial<RiskItemInput>) => Promise<void>;

  // Actions - 管控措施
  loadControlMeasures: (riskItemId: number) => Promise<ControlMeasure[]>;
  addControlMeasure: (measure: ControlMeasure) => Promise<void>;
  deleteControlMeasure: (id: number) => Promise<void>;

  // Actions - 排查项
  loadInspectionItems: (riskItemId: number) => Promise<InspectionItem[]>;
  addInspectionItem: (item: Omit<InspectionItem, 'companyId'>) => Promise<void>;
  deleteInspectionItem: (id: number) => Promise<void>;

  // Actions - 导出
  exportRiskExcel: () => Promise<string | null>;
  exportInspectionExcel: () => Promise<string | null>;
  exportPdfReport: () => Promise<string | null>;

  // Actions - 状态管理
  clearError: () => void;
  reset: () => void;
}

async function exportCompanyFile(method: 'dpExportRiskExcel' | 'dpExportInspectionExcel' | 'dpExportPdfReport') {
  const token = captureCompanySession();
  if (!token.companyId) throw new Error('请先选择企业');
  const api = getCompanyScopedAPI(getAPI(), token, { allowUserCanceled: true });
  try {
    const result = await api[method](token.companyId);
    if (result?.code === 'USER_CANCELED') return null;
    if (!result?.success) throw new Error(result?.error || '导出失败');
    if (typeof result.data !== 'string' || !result.data.trim()) throw new Error('未取得导出文件路径');
    return result.data;
  } catch (error) {
    if (!isCompanySessionCurrent(token)) return null;
    throw error;
  }
}

export const useDualPreventionStore = create<DualPreventionState>((set, get) => ({
  // 初始状态
  companyProfile: null,
  currentStep: 1,
  activities: [],
  riskItems: [],
  isLoading: false,
  isGenerating: false,
  generationProgress: 0,
  error: null,

  // 企业信息
  loadCompanyProfile: async (id: string) => {
    const request = ++profileRequest;
    const __companySessionToken = captureCompanySession();
    const scopedSet = createCompanySessionSetter(set, __companySessionToken);
    const __setForCompanySession: typeof set = (value, replace) => { if (request === profileRequest) scopedSet(value, replace); };
    const api = getCompanyScopedAPI(getAPI(), __companySessionToken);
    if (!api) return;

    __setForCompanySession({ isLoading: true, error: null });
    try {
      const result = await api.getRiskCompanyProfile();
      const company = responseData<RiskCompanyProfile>(result);
      if (String(company.id) !== String(id)) throw new Error('当前活动企业已变化，请重新加载风险信息');
      __setForCompanySession({ companyProfile: company, isLoading: false });
    } catch (error: any) {
      if (!isCompanySessionCurrent(__companySessionToken)) return undefined as never;
      __setForCompanySession({ error: error.message, isLoading: false });
    }
  },

  saveCompanyProfile: async (data: Omit<RiskCompanyProfile, 'id'>) => {
    const request = ++profileRequest;
    const __companySessionToken = captureCompanySession();
    const scopedSet = createCompanySessionSetter(set, __companySessionToken);
    const __setForCompanySession: typeof set = (value, replace) => { if (request === profileRequest) scopedSet(value, replace); };
    const api = getCompanyScopedAPI(getAPI(), __companySessionToken);
    if (!api) return;

    __setForCompanySession({ isLoading: true, error: null });
    try {
      const company = responseData<RiskCompanyProfile>(await api.saveRiskCompanyProfile({id: __companySessionToken.companyId!, name:data.name,industry:data.industry,scale:data.scale,processDesc:data.processDesc,specialEquipment:data.specialEquipment,chemicals:data.chemicals,riskTags:data.riskTags}));
      __setForCompanySession({companyProfile:company,isLoading:false});
      return request === profileRequest && isCompanySessionCurrent(__companySessionToken);
    } catch (error: any) {
      if (!isCompanySessionCurrent(__companySessionToken)) return false;
      __setForCompanySession({ error: error.message, isLoading: false });
      return false;
    }
  },

  // 步骤导航
  setCurrentStep: (step) => set({ currentStep: step }),

  // 作业活动
  loadActivities: async () => {
    const __companySessionToken = captureCompanySession();
    const __setForCompanySession = createCompanySessionSetter(set, __companySessionToken);
    const api = getCompanyScopedAPI(getAPI(), __companySessionToken);
    const { companyProfile } = get();
    if (!api || !companyProfile?.id) return;

    __setForCompanySession({ isLoading: true, error: null });
    try {
      const activities = responseData<Activity[]>(await api.dpGetActivities(String(companyProfile.id)));
      __setForCompanySession({ activities, isLoading: false });
    } catch (error: any) {
      if (!isCompanySessionCurrent(__companySessionToken)) return undefined as never;
      __setForCompanySession({ error: error.message, isLoading: false });
    }
  },

  saveActivities: async (activities: Activity[]) => {
    const __companySessionToken = captureCompanySession();
    const __setForCompanySession = createCompanySessionSetter(set, __companySessionToken);
    const api = getCompanyScopedAPI(getAPI(), __companySessionToken);
    if (!api) return;

    __setForCompanySession({ isLoading: true, error: null });
    try {
      const companyId = String(get().companyProfile?.id || '');
      if (!companyId) throw new Error('当前企业会话无效');
      const normalized = activities.map(activity => ({ ...activity, companyId }));
      const savedActivities = responseData<Activity[] | undefined>(await api.dpSaveActivities(normalized));
      __setForCompanySession({ activities: savedActivities || normalized, isLoading: false });
    } catch (error: any) {
      if (!isCompanySessionCurrent(__companySessionToken)) return undefined as never;
      __setForCompanySession({ error: error.message, isLoading: false });
    }
  },

  deleteActivity: async (id: number) => {
    const __companySessionToken = captureCompanySession();
    const __setForCompanySession = createCompanySessionSetter(set, __companySessionToken);
    const api = getCompanyScopedAPI(getAPI(), __companySessionToken);
    if (!api) return;

    __setForCompanySession({ isLoading: true, error: null });
    try {
      await api.dpDeleteActivity(id);
      __setForCompanySession(state => ({
        activities: state.activities.filter(a => a.id !== id),
        isLoading: false,
      }));
    } catch (error: any) {
      if (!isCompanySessionCurrent(__companySessionToken)) return undefined as never;
      __setForCompanySession({ error: error.message, isLoading: false });
    }
  },

  generateActivities: async () => {
    const __companySessionToken = captureCompanySession();
    const __setForCompanySession = createCompanySessionSetter(set, __companySessionToken);
    const { companyProfile } = get();
    if (!companyProfile) return;

    __setForCompanySession({ isGenerating: false, generationProgress: 0, error: '作业活动 AI 生成功能尚未接入，未生成内容' });
  },

  // 风险条目
  loadRiskItems: async (activityId, isRelevant = () => true) => {
    const request = ++riskItemsRequest;
    const token = captureCompanySession();
    const isLatestRequest = () => request === riskItemsRequest && isCompanySessionCurrent(token);
    set({ isLoading: true, error: null });
    try {
      const api = getCompanyScopedAPI(getAPI(), token);
      const rows = responseData<RiskItemInput[]>(await api.dpGetRiskItems(activityId));
      if (!isLatestRequest() || !isRelevant()) return false;
      set({ riskItems: rows.map(normalizeRiskItem) });
      return true;
    } catch (error) {
      if (isLatestRequest() && isRelevant()) set({ error: error.message });
      return false;
    } finally {
      if (isLatestRequest()) set({ isLoading: false });
    }
  },

  saveRiskItems: async (items) => {
    const __companySessionToken = captureCompanySession();
    const __setForCompanySession = createCompanySessionSetter(set, __companySessionToken);
    const api = getCompanyScopedAPI(getAPI(), __companySessionToken);
    if (!api) return;

    __setForCompanySession({ isLoading: true, error: null });
    try {
      const companyId = String(get().companyProfile?.id || '');
      if (!companyId) throw new Error('当前企业会话无效');
      const rows = items.map(item => ({ ...item, companyId }));
      const payload = rows.map(serializeRiskItem);
      const savedItems = responseData<RiskItemInput[] | undefined>(await api.dpSaveRiskItems(payload));
      __setForCompanySession({ riskItems: (savedItems ?? rows).map(normalizeRiskItem), isLoading: false });
    } catch (error: any) {
      if (!isCompanySessionCurrent(__companySessionToken)) return undefined as never;
      __setForCompanySession({ error: error.message, isLoading: false });
    }
  },

  deleteRiskItem: async (id: number) => {
    const __companySessionToken = captureCompanySession();
    const __setForCompanySession = createCompanySessionSetter(set, __companySessionToken);
    const api = getCompanyScopedAPI(getAPI(), __companySessionToken);
    if (!api) return;

    __setForCompanySession({ isLoading: true, error: null });
    try {
      await api.dpDeleteRiskItem(id);
      __setForCompanySession(state => ({
        riskItems: state.riskItems.filter(item => item.id !== id),
        isLoading: false,
      }));
    } catch (error: any) {
      if (!isCompanySessionCurrent(__companySessionToken)) return undefined as never;
      __setForCompanySession({ error: error.message, isLoading: false });
    }
  },

  updateRiskItem: async (id, updates) => {
    const __companySessionToken = captureCompanySession();
    const __setForCompanySession = createCompanySessionSetter(set, __companySessionToken);
    const api = getCompanyScopedAPI(getAPI(), __companySessionToken);
    if (!api) return;

    __setForCompanySession({ isLoading: true, error: null });
    try {
      responseData<void>(await api.dpUpdateRiskItem(id, serializeRiskItem(updates)));
      __setForCompanySession(state => ({
        riskItems: state.riskItems.map(item =>
          item.id === id ? normalizeRiskItem({
            ...item,
            ...updates,
            legalBasis: updates.legalBasis === undefined ? item.legalBasis : updates.legalBasis,
          }) : item
        ),
        isLoading: false,
      }));
    } catch (error: any) {
      if (!isCompanySessionCurrent(__companySessionToken)) return undefined as never;
      __setForCompanySession({ error: error.message, isLoading: false });
    }
  },

  // 结果交给当前风险页处理，避免不同风险的异步读写覆盖同一个列表。
  loadControlMeasures: async riskItemId => {
    const api = getCompanyScopedAPI(getAPI(), captureCompanySession());
    return responseData<ControlMeasure[]>(await api.dpGetControlMeasures(riskItemId))
      .filter(measure => measure.riskItemId === riskItemId && measure.id != null);
  },

  addControlMeasure: async measure => {
    const api = getCompanyScopedAPI(getAPI(), captureCompanySession());
    responseData(await api.dpSaveControlMeasures([measure]));
  },

  deleteControlMeasure: async id => {
    const api = getCompanyScopedAPI(getAPI(), captureCompanySession());
    responseData(await api.dpDeleteControlMeasure(id));
  },

  loadInspectionItems: async riskItemId => {
    const token = captureCompanySession();
    const api = getCompanyScopedAPI(getAPI(), token);
    return responseData<InspectionItem[]>(await api.dpGetInspectionItems(riskItemId))
      .filter(item => item.riskItemId === riskItemId && item.companyId === token.companyId && item.id != null);
  },

  addInspectionItem: async item => {
    const token = captureCompanySession();
    if (!token.companyId) throw new Error('请先选择企业');
    const api = getCompanyScopedAPI(getAPI(), token);
    responseData(await api.dpSaveInspectionItems([{ ...item, companyId: token.companyId }]));
  },

  deleteInspectionItem: async id => {
    const api = getCompanyScopedAPI(getAPI(), captureCompanySession());
    responseData(await api.dpDeleteInspectionItem(id));
  },

  // 导出
  exportRiskExcel: () => exportCompanyFile('dpExportRiskExcel'),
  exportInspectionExcel: () => exportCompanyFile('dpExportInspectionExcel'),
  exportPdfReport: () => exportCompanyFile('dpExportPdfReport'),

  // 状态管理
  clearError: () => set({ error: null }),

  reset: () => set({
    companyProfile: null,
    currentStep: 1,
    activities: [],
    riskItems: [],
    isLoading: false,
    isGenerating: false,
    generationProgress: 0,
    error: null,
  }),
}));

export const resetDualPreventionStore = () => useDualPreventionStore.getState().reset();
