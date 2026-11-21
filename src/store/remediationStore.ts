import { create } from 'zustand';
import { captureCompanySession, getCompanyScopedAPI, isCompanySessionCurrent } from '../renderer/api/companySession';
import type { RemediationOrder, RemediationOrderSummary, InspectionExecution, CreateRemediationInput, RecordInspectionInput, TransitionRemediationInput, RemediationEvidenceRead } from '../contracts/remediation';
interface State {
  orders: RemediationOrderSummary[];
  executions: InspectionExecution[];
  selected: RemediationOrder | null;
  selectedId: string | null;
  error: string | null;
  busy: boolean;
  workspace: boolean;
  load: () => Promise<boolean>;
  select: (id: string) => Promise<boolean>;
  create: (input: CreateRemediationInput) => Promise<boolean>;
  record: (input: RecordInspectionInput) => Promise<boolean>;
  transition: (action: TransitionRemediationInput['action'], actor: string, note: string) => Promise<boolean>;
  attach: (file: File, note: string) => Promise<boolean>;
  remove: (id: string) => Promise<boolean>;
  read: (id: string) => Promise<RemediationEvidenceRead | null>;
  open: () => void;
}
let selection = 0;
let listing = 0;
let operation = 0;
const initial = { orders: [], executions: [], selected: null, selectedId: null, error: null, busy: false, workspace: false };
function summarize({ id, status, deadline, title, responsiblePerson, revision }: RemediationOrder): RemediationOrderSummary {
  return { id, status, deadline, title, responsiblePerson, revision };
}

export const useRemediationStore = create<State>((set, get) => {
  const run = async (task: (api: Window['electronAPI']) => Promise<void>, guard = () => true) => {
    const token = captureCompanySession();
    const request = ++operation;
    const valid = () => isCompanySessionCurrent(token) && guard();
    set({ error: null, busy: true });
    try {
      await task(getCompanyScopedAPI(window.electronAPI, token));
      return valid();
    } catch (e) {
      if (valid()) set({ error: (e as Error).message });
      return false;
    } finally {
      if (isCompanySessionCurrent(token) && request === operation) set({ busy: false });
    }
  };
  const detail = async (task: (api: Window['electronAPI'], order: RemediationOrder) => Promise<{data?: RemediationOrder}>) => {
    const order = get().selected;
    const seq = selection;
    if (!order) return false;
    let applied = false;
    const ok = await run(async api => {
      const { data } = await task(api, order);
      if (!data) return;
      const summary = summarize(data);
      set(s => {
        applied = selection === seq && s.selectedId === order.id && s.selected?.revision === order.revision;
        return {
          ...(applied ? { selected: data } : {}),
          orders: s.orders.map(item => item.id === order.id && item.revision < summary.revision ? summary : item),
        };
      });
    }, () => selection === seq && get().selectedId === order.id);
    return ok && applied;
  };
  return {
    ...initial,
    open: () => set({workspace:true}),
    load: () => {
      const seq = ++listing;
      return run(async api => {
        const [orders, executions] = await Promise.all([api.listRemediationOrderSummaries(), api.listInspectionExecutions()]);
        if (seq === listing) set(s => {
          // 列表响应可能早于用户刚完成的处置，按工单修订号保留新状态。
          const current = new Map(s.orders.map(order => [order.id, order]));
          return {
            orders: (orders.data || []).map(order => {
              const newer = current.get(order.id);
              return newer && newer.revision > order.revision ? newer : order;
            }),
            executions: executions.data || [],
          };
        });
      }, () => seq === listing);
    },
    select: async id => {
      const seq = ++selection;
      set({selectedId:id, selected:null});
      return run(async api => {
        const r = await api.getRemediation(id);
        if (seq === selection) set({selected:r.data});
      }, () => seq === selection);
    },
    create: input => run(async api => {
      ++listing;
      const r = await api.createRemediation(input);
      if (r.data) {
        const item = summarize(r.data);
        set(s => ({ orders: [item, ...s.orders.filter(order => order.id !== item.id)] }));
      }
    }),
    record: input => run(async api => {
      ++listing;
      const r = await api.recordInspection(input);
      if (r.data) set(s => ({executions:[r.data!, ...s.executions]}));
    }),
    transition: (action, actor, note) => detail((api,o) => api.transitionRemediation({id:o.id, expectedRevision:o.revision, action, actor, note})),
    attach: (file,note) => detail(async (api,o) => api.addRemediationEvidence({orderId:o.id, expectedRevision:o.revision, fileName:file.name, bytes:new Uint8Array(await file.arrayBuffer()), note})),
    remove: id => detail((api,o) => api.removeRemediationEvidence({id, expectedRevision:o.revision})),
    read: async id => {
      let data: RemediationEvidenceRead = null;
      const seq = selection;
      const revision = get().selected?.revision;
      const ok = await run(async api => { const r = await api.readRemediationEvidence(id); data = r.data; }, () => seq === selection && revision === get().selected?.revision);
      return ok ? data : null;
    },
  };
});
export const resetRemediationStore = () => {
  selection++; listing++; operation++;
  useRemediationStore.setState({...initial});
};
