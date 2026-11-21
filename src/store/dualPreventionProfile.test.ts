import {describe,it,expect,vi} from 'vitest';
import {applyCompanySession} from '../renderer/api/companySession';
import {useDualPreventionStore as store} from './dualPreventionStore';
const profile={id:'PROFILE',name:'企业',industry:'制造业',scale:'small',processDesc:'生产',specialEquipment:[],chemicals:[],riskTags:[]};
describe('风险画像持久化',()=>{
 it('读取保留风险字段，保存失败返回false且保留原画像',async()=>{await applyCompanySession({companyId:'PROFILE',revision:2000});window.electronAPI={getRiskCompanyProfile:async()=>({success:true,data:profile}),saveRiskCompanyProfile:vi.fn(async()=>({success:false,error:'磁盘不可写'}))} as any;await store.getState().loadCompanyProfile('PROFILE');expect(store.getState().companyProfile.processDesc).toBe('生产');expect(await store.getState().saveCompanyProfile({...profile,processDesc:'新输入'})).toBe(false);expect(store.getState().companyProfile.processDesc).toBe('生产');expect(store.getState().error).toBe('磁盘不可写');});
});
