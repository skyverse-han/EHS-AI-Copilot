import { captureCompanySession, createCompanySessionSetter, getCompanyScopedAPI, isCompanySessionCurrent } from '../renderer/api/companySession';
import { create } from 'zustand';
import type { StoreApi } from 'zustand';
import type { IPCResult } from '../contracts/electronApi';
import type { WorkPermitAction, WorkPermitQualification, WorkPermitUpdate } from '../contracts/workPermits';
import {
  WorkType,
  WorkPermit,
  WorkPermitPersonnel,
  AIAnalysisReport,
  FactoryZone,
  EquipmentAsset
} from '../types';

function getAPI() {
  return typeof window !== 'undefined' && window.electronAPI ? window.electronAPI : null;
}

let listRequest = 0;

type PersonnelImportSummary = { addedPersonnel: number; addedCertificates: number; skippedDuplicates: number };
const editableFields = [
  'workTypeId', 'workStartTime', 'workEndTime', 'workLocation', 'workContent',
  'workAreaDescription', 'applicantName', 'applicantDepartment', 'applicantPhone',
] as const satisfies ReadonlyArray<keyof Omit<WorkPermitUpdate, 'expectedRevision'>>;
type PermitEdits = Omit<WorkPermitUpdate, 'expectedRevision'>;

interface WorkPermitState {
  transitionPermit: (id: string, action: WorkPermitAction, actor: string, note: string) => Promise<void>;
  importPersonnel: (id: string) => Promise<PersonnelImportSummary | null>;
  exportPersonnel: (id: string) => Promise<string | null>;
  // 数据
  permits: WorkPermit[];
  currentPermit: WorkPermit | null;
  workTypes: WorkType[];
  personnel: WorkPermitPersonnel[];
  aiReport: AIAnalysisReport | null;
  aiReportError: string | null;
  factoryZones: FactoryZone[];
  equipmentAssets: EquipmentAsset[];

  // 状态
  isLoading: boolean;
  isDetailLoading: boolean;
  isCreating: boolean;
  isOperating: boolean;
  selection: number;
  isAnalyzing: boolean;
  error: string | null;

  // 筛选条件
  filters: {
    status?: string;
    startDate?: number;
    endDate?: number;
  };

  // Actions - 作业申请
  loadPermits: (filters?: any) => Promise<void>;
  loadPermitById: (id: string) => Promise<void>;
  createPermit: (data: any) => Promise<WorkPermit>;
  updatePermit: (id: string, updates: PermitEdits) => Promise<void>;
  deletePermit: (id: string) => Promise<void>;

  // Actions - 作业类型
  loadWorkTypes: () => Promise<void>;
  createWorkType: (data: any) => Promise<void>;
  updateWorkType: (id: string, updates: any) => Promise<void>;
  deleteWorkType: (id: string) => Promise<void>;

  // Actions - 人员管理
  addPersonnel: (permitId: string, data: any) => Promise<void>;
  updatePersonnel: (id: string, updates: any) => Promise<void>;
  deletePersonnel: (id: string) => Promise<void>;

  // Actions - 资质证书
  addCertificate: (personnelId: string, data: any) => Promise<void>;
  updateCertificate: (id: string, updates: any) => Promise<void>;
  deleteCertificate: (id: string) => Promise<void>;
  validateCertificates: (permitId: string) => Promise<WorkPermitQualification>;

  // Actions - AI 分析
  triggerAiAnalysis: (permitId: string) => Promise<void>;
  loadAiReport: (reportId: string) => Promise<void>;

  // Actions - 工厂区域
  loadFactoryZones: () => Promise<void>;
  createFactoryZone: (data: any) => Promise<void>;
  updateFactoryZone: (id: string, updates: any) => Promise<void>;
  deleteFactoryZone: (id: string) => Promise<void>;

  // Actions - 设备管理
  loadEquipmentAssets: (filters?: any) => Promise<void>;
  createEquipmentAsset: (data: any) => Promise<void>;
  updateEquipmentAsset: (id: string, updates: any) => Promise<void>;
  deleteEquipmentAsset: (id: string) => Promise<void>;

  // Actions - 状态管理
  setFilters: (filters: Partial<WorkPermitState['filters']>) => void;
  setCurrentPermit: (permit: WorkPermit | null) => void;
  clearError: () => void;
}


type SetState = StoreApi<WorkPermitState>['setState'];
type GetState = StoreApi<WorkPermitState>['getState'];
type ScopedAPI = NonNullable<ReturnType<typeof getAPI>>;

async function withSelectedPermit<T>(
  id: string | undefined,
  operation: (api: ScopedAPI, assertCurrent: () => void) => Promise<T>,
  set: SetState,
  get: GetState,
) {
  const token = captureCompanySession();
  const selection = get().selection;
  const current = () => isCompanySessionCurrent(token) && get().selection === selection && get().currentPermit?.id === id;
  if (!id || !current()) throw new Error('当前申请已变化');
  if (get().isOperating) throw new Error('当前申请正在处理，请稍候');
  const assertCurrent = () => {
    if (!current()) throw new Error('当前申请已变化，已忽略旧结果');
  };
  set({ isOperating: true, error: null });
  try {
    const result = await operation(getCompanyScopedAPI(getAPI(), token, { allowUserCanceled: true }), assertCurrent);
    assertCurrent();
    return result;
  } finally {
    if (current()) set({ isOperating: false });
  }
}

function resultData<T>(result: IPCResult<T>, fallback: string): T {
  if (!result?.success) throw new Error(result?.error || fallback);
  return result.data;
}

function applyPermit(permit: WorkPermit, set: SetState) {
  set(state => ({
    currentPermit: permit,
    personnel: permit.personnel || [],
    permits: state.permits.map(item => item.id === permit.id ? permit : item),
  }));
}

async function refreshAfterRosterWrite(id: string, api: ScopedAPI, assertCurrent: () => void, set: SetState) {
  assertCurrent();
  try {
    const permit = resultData<WorkPermit>(await api.getWorkPermitById(id), '刷新申请失败');
    assertCurrent();
    if (!permit) throw new Error('作业申请不存在');
    applyPermit(permit, set);
  } catch (error) {
    assertCurrent();
    throw new Error(`人员与资质已写入，但刷新失败。请重新选择作业申请。${error.message}`);
  }
}

function assertEditable(permit: WorkPermit) {
  if (permit.status !== 'draft' && permit.status !== 'rejected') throw new Error('当前状态下作业申请为只读');
}

async function mutateRoster(id: string | undefined, operation: (api: ScopedAPI) => Promise<IPCResult>, set: SetState, get: GetState) {
  await withSelectedPermit(id, async (api, assertCurrent) => {
    assertEditable(get().currentPermit);
    resultData(await operation(api), '保存人员与资质失败');
    await refreshAfterRosterWrite(id, api, assertCurrent, set);
  }, set, get);
}

export const useWorkPermitStore = create<WorkPermitState>((set, get) => ({
  // 初始状态
  permits: [],
  currentPermit: null,
  workTypes: [],
  personnel: [],
  aiReport: null,
  aiReportError: null,
  factoryZones: [],
  equipmentAssets: [],
  isLoading: false,
  isDetailLoading: false,
  isCreating: false,
  isOperating: false,
  selection: 0,
  isAnalyzing: false,
  error: null,
  filters: {},

  // ==================== 作业申请 ====================

  loadPermits: async (filters) => {
    const token = captureCompanySession();
    const request = ++listRequest;
    const current = () => isCompanySessionCurrent(token) && request === listRequest;
    set({ isLoading: true, error: null });
    try {
      const api = getCompanyScopedAPI(getAPI(), token);
      const permits = resultData<WorkPermit[]>(await api.getWorkPermits(filters || get().filters), '加载作业申请失败');
      if (current()) set({ permits: permits || [] });
    } catch (error) {
      if (current() && !error.message?.includes('数据库未就绪')) set({ error: error.message });
    } finally {
      if (current()) set({ isLoading: false });
    }
  },

  loadPermitById: async (id) => {
    const token = captureCompanySession();
    const selection = get().selection + 1;
    const current = () => get().selection === selection && isCompanySessionCurrent(token);
    set({
      selection, currentPermit: null, personnel: [], aiReport: null, aiReportError: null,
      isDetailLoading: true, isOperating: false, isAnalyzing: false, error: null,
    });
    try {
      const api = getCompanyScopedAPI(getAPI(), token);
      const permit = resultData<WorkPermit>(await api.getWorkPermitById(id), '加载作业申请失败');
      if (!permit) throw new Error('作业申请不存在');
      if (current()) applyPermit(permit, set);
    } catch (error) {
      if (current()) set({ error: error.message });
    } finally {
      if (current()) set({ isDetailLoading: false });
    }
  },

  createPermit: async (data) => {
    const token = captureCompanySession();
    const selection = get().selection;
    if (get().isCreating) throw new Error('正在创建作业申请');
    set({ isCreating: true, error: null });
    try {
      const api = getCompanyScopedAPI(getAPI(), token);
      const permit = resultData<WorkPermit>(await api.createWorkPermit(data), '创建作业申请失败');
      if (get().selection === selection) get().setCurrentPermit(permit);
      set(state => ({ permits: [permit, ...state.permits.filter(item => item.id !== permit.id)] }));
      return permit;
    } finally {
      if (isCompanySessionCurrent(token)) set({ isCreating: false });
    }
  },

  updatePermit: async (id, updates) => {
    await withSelectedPermit(id, async (api, assertCurrent) => {
      const permit = get().currentPermit;
      assertEditable(permit);
      const fields = editableFields.filter(key => updates[key] !== undefined && updates[key] !== permit[key]);
      if (!fields.length) return;
      const clean = Object.fromEntries(fields.map(key => [key, updates[key]]));
      const updated = resultData<WorkPermit>(
        await api.updateWorkPermit(id, { ...clean, expectedRevision: permit.revision }),
        '保存作业申请失败',
      );
      assertCurrent();
      applyPermit(updated, set);
    }, set, get);
  },

  transitionPermit: async (id, action, actor, note) => {
    await withSelectedPermit(id, async (api, assertCurrent) => {
      const updated = resultData<WorkPermit>(await api.transitionWorkPermitLifecycle({
        id, expectedRevision: get().currentPermit.revision, action, actor: actor.trim(), note: note.trim(),
      }), '流转失败');
      assertCurrent();
      applyPermit(updated, set);
    }, set, get);
  },

  importPersonnel: async (id) => withSelectedPermit(id, async (api, assertCurrent) => {
    assertEditable(get().currentPermit);
    const chosen = await api.showOpenDialog({ properties: ['openFile'], filters: [{ name: 'Excel', extensions: ['xlsx'] }] });
    assertCurrent();
    if (chosen?.code === 'USER_CANCELED') return null;
    const file = resultData(chosen, '选择文件失败');
    if (file?.canceled) return null;
    if (!file?.filePaths?.[0]) throw new Error('未取得所选文件路径');
    const summary = resultData<PersonnelImportSummary>(await api.importPersonnelExcel(id, file.filePaths[0]), '导入人员失败');
    await refreshAfterRosterWrite(id, api, assertCurrent, set);
    return summary;
  }, set, get),

  exportPersonnel: async (id) => withSelectedPermit(id, async (api) => {
    const result = await api.exportPersonnelExcel(id);
    if (result?.code === 'USER_CANCELED') return null;
    const path = resultData<string>(result, '导出人员失败');
    if (!path) throw new Error('未取得导出文件路径');
    return path;
  }, set, get),

  deletePermit: async (id) => {
    const __companySessionToken = captureCompanySession();
    const __setForCompanySession = createCompanySessionSetter(set, __companySessionToken);
    __setForCompanySession({ isLoading: true, error: null });
    try {
      const api = getCompanyScopedAPI(getAPI(), __companySessionToken);
      const result = await api?.deleteWorkPermit(id);
      if (result?.success) {
        __setForCompanySession(s => ({
          permits: s.permits.filter(p => p.id !== id),
          currentPermit: s.currentPermit?.id === id ? null : s.currentPermit,
          isLoading: false,
        }));
      } else {
        __setForCompanySession({ error: result?.error || '删除作业申请失败', isLoading: false });
      }
    } catch (error: any) {
      if (!isCompanySessionCurrent(__companySessionToken)) return undefined as never;
      __setForCompanySession({ error: error.message, isLoading: false });
    }
  },

  // ==================== 作业类型 ====================

  loadWorkTypes: async () => {
    const __companySessionToken = captureCompanySession();
    const __setForCompanySession = createCompanySessionSetter(set, __companySessionToken);
    try {
      const api = getCompanyScopedAPI(getAPI(), __companySessionToken);
      if (!api) return;
      const result = await api.getWorkTypes();
      if (result?.success) {
        __setForCompanySession({ workTypes: result.data || [] });
      }
    } catch (error: any) {
      if (!isCompanySessionCurrent(__companySessionToken)) return undefined as never;
      // 忽略数据库未就绪的错误
      if (!error.message?.includes('数据库未就绪')) {
        console.error('加载作业类型失败:', error);
      }
    }
  },

  createWorkType: async (data) => {
    const __companySessionToken = captureCompanySession();
    const __setForCompanySession = createCompanySessionSetter(set, __companySessionToken);
    try {
      const api = getCompanyScopedAPI(getAPI(), __companySessionToken);
      const result = await api?.createWorkType(data);
      if (result?.success) {
        __setForCompanySession(s => ({ workTypes: [...s.workTypes, result.data] }));
      }
    } catch (error: any) {
      if (!isCompanySessionCurrent(__companySessionToken)) return undefined as never;
      __setForCompanySession({ error: error.message });
    }
  },

  updateWorkType: async (id, updates) => {
    const __companySessionToken = captureCompanySession();
    const __setForCompanySession = createCompanySessionSetter(set, __companySessionToken);
    try {
      const api = getCompanyScopedAPI(getAPI(), __companySessionToken);
      const result = await api?.updateWorkType(id, updates);
      if (result?.success) {
        __setForCompanySession(s => ({
          workTypes: s.workTypes.map(t => t.id === id ? result.data : t),
        }));
      }
    } catch (error: any) {
      if (!isCompanySessionCurrent(__companySessionToken)) return undefined as never;
      __setForCompanySession({ error: error.message });
    }
  },

  deleteWorkType: async (id) => {
    const __companySessionToken = captureCompanySession();
    const __setForCompanySession = createCompanySessionSetter(set, __companySessionToken);
    try {
      const api = getCompanyScopedAPI(getAPI(), __companySessionToken);
      const result = await api?.deleteWorkType(id);
      if (result?.success) {
        __setForCompanySession(s => ({ workTypes: s.workTypes.filter(t => t.id !== id) }));
      }
    } catch (error: any) {
      if (!isCompanySessionCurrent(__companySessionToken)) return undefined as never;
      __setForCompanySession({ error: error.message });
    }
  },

  // ==================== 人员管理 ====================

  addPersonnel: (id, data) => mutateRoster(id, api => api.addWorkPermitPersonnel(id, data), set, get),
  updatePersonnel: (id, data) => mutateRoster(get().currentPermit?.id, api => api.updateWorkPermitPersonnel(id, data), set, get),
  deletePersonnel: (id) => mutateRoster(get().currentPermit?.id, api => api.deleteWorkPermitPersonnel(id), set, get),
  addCertificate: (id, data) => mutateRoster(get().currentPermit?.id, api => api.addPersonnelCertificate(id, data), set, get),
  updateCertificate: (id, data) => mutateRoster(get().currentPermit?.id, api => api.updatePersonnelCertificate(id, data), set, get),
  deleteCertificate: (id) => mutateRoster(get().currentPermit?.id, api => api.deletePersonnelCertificate(id), set, get),

  validateCertificates: (id) => withSelectedPermit(id, async (api) =>
    resultData<WorkPermitQualification>(await api.validateCertificates(id), '验证资质失败'), set, get),

  // ==================== AI 分析 ====================

  triggerAiAnalysis: async (permitId) => {
    const __companySessionToken = captureCompanySession();
    const selection = get().selection;
    const current = () => isCompanySessionCurrent(__companySessionToken) && get().selection === selection;
    const __setForCompanySession: SetState = partial => { if (current()) set(partial); };
    __setForCompanySession({ isAnalyzing: true, error: null });
    try {
      const api = getCompanyScopedAPI(getAPI(), __companySessionToken);
      const result = await api?.triggerAiAnalysis(permitId);
      if (!isCompanySessionCurrent(__companySessionToken)) return;
      if (result?.success) {
        const permit = await api?.getWorkPermitById(permitId);
        if (permit?.success && permit.data?.status === 'ai_completed' && permit.data.aiReportId === result.data?.id) {
          __setForCompanySession(s => ({ permits: s.permits.map(p => p.id === permitId ? permit.data : p), currentPermit: s.currentPermit?.id === permitId ? permit.data : s.currentPermit, aiReport: result.data, isAnalyzing: false }));
        } else __setForCompanySession({ error: 'AI 分析未返回合法持久结果', isAnalyzing: false });
      } else {
        __setForCompanySession({ error: result?.error || 'AI 分析失败', isAnalyzing: false });
      }
    } catch (error: any) {
      if (!isCompanySessionCurrent(__companySessionToken)) return undefined as never;
      __setForCompanySession({ error: error.message, isAnalyzing: false });
    }
  },

  loadAiReport: async (reportId) => {
    const token = captureCompanySession();
    const selection = get().selection;
    const current = () => isCompanySessionCurrent(token) && get().selection === selection && get().currentPermit?.aiReportId === reportId;
    if (!current()) return;
    set({ aiReport: null, aiReportError: null });
    try {
      const api = getCompanyScopedAPI(getAPI(), token);
      const report = resultData<AIAnalysisReport>(await api.getAiAnalysisReport(reportId), '读取历史分析报告失败');
      if (!report) throw new Error('历史分析报告不存在');
      if (current()) set({ aiReport: report });
    } catch (error) {
      if (current()) set({ aiReportError: error.message });
    }
  },

  // ==================== 工厂区域 ====================

  loadFactoryZones: async () => {
    const __companySessionToken = captureCompanySession();
    const __setForCompanySession = createCompanySessionSetter(set, __companySessionToken);
    try {
      const api = getCompanyScopedAPI(getAPI(), __companySessionToken);
      const result = await api?.getFactoryZones();
      if (result?.success) {
        __setForCompanySession({ factoryZones: result.data || [] });
      }
    } catch (error: any) {
      if (!isCompanySessionCurrent(__companySessionToken)) return undefined as never;
      console.error('加载工厂区域失败:', error);
    }
  },

  createFactoryZone: async (data) => {
    const __companySessionToken = captureCompanySession();
    const __setForCompanySession = createCompanySessionSetter(set, __companySessionToken);
    try {
      const api = getCompanyScopedAPI(getAPI(), __companySessionToken);
      const result = await api?.createFactoryZone(data);
      if (result?.success) {
        __setForCompanySession(s => ({ factoryZones: [...s.factoryZones, result.data] }));
      }
    } catch (error: any) {
      if (!isCompanySessionCurrent(__companySessionToken)) return undefined as never;
      __setForCompanySession({ error: error.message });
    }
  },

  updateFactoryZone: async (id, updates) => {
    const __companySessionToken = captureCompanySession();
    const __setForCompanySession = createCompanySessionSetter(set, __companySessionToken);
    try {
      const api = getCompanyScopedAPI(getAPI(), __companySessionToken);
      const result = await api?.updateFactoryZone(id, updates);
      if (result?.success) {
        __setForCompanySession(s => ({
          factoryZones: s.factoryZones.map(z => z.id === id ? result.data : z),
        }));
      }
    } catch (error: any) {
      if (!isCompanySessionCurrent(__companySessionToken)) return undefined as never;
      __setForCompanySession({ error: error.message });
    }
  },

  deleteFactoryZone: async (id) => {
    const __companySessionToken = captureCompanySession();
    const __setForCompanySession = createCompanySessionSetter(set, __companySessionToken);
    try {
      const api = getCompanyScopedAPI(getAPI(), __companySessionToken);
      const result = await api?.deleteFactoryZone(id);
      if (result?.success) {
        __setForCompanySession(s => ({ factoryZones: s.factoryZones.filter(z => z.id !== id) }));
      }
    } catch (error: any) {
      if (!isCompanySessionCurrent(__companySessionToken)) return undefined as never;
      __setForCompanySession({ error: error.message });
    }
  },

  // ==================== 设备管理 ====================

  loadEquipmentAssets: async (filters) => {
    const __companySessionToken = captureCompanySession();
    const __setForCompanySession = createCompanySessionSetter(set, __companySessionToken);
    try {
      const api = getCompanyScopedAPI(getAPI(), __companySessionToken);
      const result = await api?.getEquipmentAssets(filters);
      if (result?.success) {
        __setForCompanySession({ equipmentAssets: result.data || [] });
      }
    } catch (error: any) {
      if (!isCompanySessionCurrent(__companySessionToken)) return undefined as never;
      console.error('加载设备台账失败:', error);
    }
  },

  createEquipmentAsset: async (data) => {
    const __companySessionToken = captureCompanySession();
    const __setForCompanySession = createCompanySessionSetter(set, __companySessionToken);
    try {
      const api = getCompanyScopedAPI(getAPI(), __companySessionToken);
      const result = await api?.createEquipmentAsset(data);
      if (result?.success) {
        __setForCompanySession(s => ({ equipmentAssets: [...s.equipmentAssets, result.data] }));
      }
    } catch (error: any) {
      if (!isCompanySessionCurrent(__companySessionToken)) return undefined as never;
      __setForCompanySession({ error: error.message });
    }
  },

  updateEquipmentAsset: async (id, updates) => {
    const __companySessionToken = captureCompanySession();
    const __setForCompanySession = createCompanySessionSetter(set, __companySessionToken);
    try {
      const api = getCompanyScopedAPI(getAPI(), __companySessionToken);
      const result = await api?.updateEquipmentAsset(id, updates);
      if (result?.success) {
        __setForCompanySession(s => ({
          equipmentAssets: s.equipmentAssets.map(e => e.id === id ? result.data : e),
        }));
      }
    } catch (error: any) {
      if (!isCompanySessionCurrent(__companySessionToken)) return undefined as never;
      __setForCompanySession({ error: error.message });
    }
  },

  deleteEquipmentAsset: async (id) => {
    const __companySessionToken = captureCompanySession();
    const __setForCompanySession = createCompanySessionSetter(set, __companySessionToken);
    try {
      const api = getCompanyScopedAPI(getAPI(), __companySessionToken);
      const result = await api?.deleteEquipmentAsset(id);
      if (result?.success) {
        __setForCompanySession(s => ({ equipmentAssets: s.equipmentAssets.filter(e => e.id !== id) }));
      }
    } catch (error: any) {
      if (!isCompanySessionCurrent(__companySessionToken)) return undefined as never;
      __setForCompanySession({ error: error.message });
    }
  },

  // ==================== 状态管理 ====================

  setFilters: (filters) => {
    set(s => ({ filters: { ...s.filters, ...filters } }));
  },

  setCurrentPermit: (permit) => {
    set(state => ({
      selection: state.selection + 1, currentPermit: permit, personnel: permit?.personnel || [],
      aiReport: null, aiReportError: null, isDetailLoading: false, isOperating: false, isAnalyzing: false, error: null,
    }));
  },

  clearError: () => {
    set({ error: null });
  },
}));

export const resetWorkPermitStore = () => useWorkPermitStore.setState(state => ({
  permits: [],
  currentPermit: null,
  workTypes: [],
  personnel: [],
  aiReport: null,
  aiReportError: null,
  factoryZones: [],
  equipmentAssets: [],
  isLoading: false,
  isDetailLoading: false,
  isCreating: false,
  isOperating: false,
  selection: state.selection + 1,
  isAnalyzing: false,
  error: null,
  filters: {},
}));
