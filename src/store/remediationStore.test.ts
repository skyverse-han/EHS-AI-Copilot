import { beforeEach, describe, it, expect, vi } from 'vitest';
import { applyCompanySession } from '../renderer/api/companySession';
import { useRemediationStore as store } from './remediationStore';
const order = (id: string, revision = 1) => ({ id, revision, evidence: [], events: [], status: 'open' } as any);
const later = () => { let resolve: (x: any) => void; const promise = new Promise<any>(r => resolve = r); return { promise, resolve: (x: any) => resolve(x) }; };
let rev = 100;
beforeEach(async () => { await applyCompanySession({ companyId: 'A', revision: ++rev }); });
describe('整改异步隔离', () => {
    it('同公司晚到详情不能覆盖新选择', async () => { const pending = later(); window.electronAPI = { getRemediation: vi.fn(id => id === 'old' ? pending.promise : Promise.resolve({ success: true, data: order('new') })) } as any; const first = store.getState().select('old'); await store.getState().select('new'); pending.resolve({ success: true, data: order('old') }); expect(await first).toBe(false); expect(store.getState().selected.id).toBe('new'); });
    it('跨公司晚到列表不能污染新公司', async () => { const pending = later(); window.electronAPI = { listRemediationOrderSummaries: () => pending.promise, listInspectionExecutions: async () => ({ success: true, data: [] }) } as any; const load = store.getState().load(); await applyCompanySession({ companyId: 'B', revision: ++rev }); pending.resolve({ success: true, data: [order('old')] }); expect(await load).toBe(false); expect(store.getState().orders).toEqual([]); });
    it('晚到的列表不能让已关闭工单重新出现在待复查中', async () => {
        const pending = later();
        const reviewing = { ...order('review'), status: 'pending_review' };
        const closed = { ...reviewing, status: 'closed', revision: 2 };
        window.electronAPI = {
            listRemediationOrderSummaries: () => pending.promise,
            listInspectionExecutions: async () => ({ success: true, data: [] }),
            getRemediation: async () => ({ success: true, data: reviewing }),
            transitionRemediation: async () => ({ success: true, data: closed }),
        } as any;
        store.setState({ orders: [reviewing] });
        await store.getState().select(reviewing.id);
        const refresh = store.getState().load();
        expect(await store.getState().transition('close', '复查人', '通过')).toBe(true);
        pending.resolve({ success: true, data: [reviewing] });
        await refresh;
        expect(store.getState().orders[0]).toMatchObject({ status: 'closed', revision: 2 });
    });
    it('旧提交与读取不落到同公司新选项', async () => { const pending = later(); window.electronAPI = { transitionRemediation: () => pending.promise, getRemediation: async (id) => ({ success: true, data: order(id) }) } as any; await store.getState().select('a'); const change = store.getState().transition('start', '检查员', ''); await store.getState().select('b'); pending.resolve({ success: true, data: order('a', 2) }); expect(await change).toBe(false); expect(store.getState().selected.id).toBe('b'); });
    it('后台拒绝不能假成功或清除已加载详情', async () => { window.electronAPI = { getRemediation: async () => ({ success: true, data: order('a') }), transitionRemediation: async () => ({ success: false, error: '附件缺失' }) } as any; await store.getState().select('a'); expect(await store.getState().transition('submit', '张三', '完成')).toBe(false); expect(store.getState().selected.status).toBe('open'); expect(store.getState().error).toBe('附件缺失'); });
});

it('附件读取晚到时不可向新选择触发下载，上传只采用后端修订', async () => {
 const pending=later();
 window.electronAPI={getRemediation:async id=>({success:true,data:order(id)}),readRemediationEvidence:()=>pending.promise,addRemediationEvidence:async input=>({success:true,data:{...order(input.orderId,2),evidence:[{id:'e',fileName:input.fileName}]}})} as any;
 await store.getState().select('a');
 const upload={name:'photo.png',arrayBuffer:async()=>new Uint8Array([1,2]).buffer} as File;
 expect(await store.getState().attach(upload,'现场照片')).toBe(true);
 expect(store.getState().selected.revision).toBe(2);
 const read=store.getState().read('e');
 await store.getState().select('b');
 pending.resolve({success:true,data:{fileName:'photo.png',bytes:new Uint8Array([1,2]),sha256:'hash'}});
 expect(await read).toBeNull();
});
