import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useGraphStore } from './graphStore';
import { useRegulationStore } from './regulationStore';
import { useWorkPermitStore } from './workPermitStore';
import { applyCompanySession } from '../renderer/api/companySession';
const article = (id: string, content='安全设施') => ({id,content,regulationFileId:id});
const page = (id:string) => ({success:true,data:{items:[{article:article(id),regulationName:'远端法规'}],total:1}});
let revision = Date.now();
const flush = () => new Promise(resolve => setTimeout(resolve,0));
beforeEach(async () => {
 await applyCompanySession({companyId:'a',revision:++revision});
 useGraphStore.setState({keywords:['安全设施']});
 useRegulationStore.setState({articles:[article('selected'),article('next')] as any});
});
describe('C1 关联和许可请求隔离', () => {
 it('从全库API取renderer未加载法规，去重、排除自己并在关键词修改后重算', async () => {
   const search=vi.fn().mockResolvedValue(page('unloaded'));
   window.electronAPI={searchArticles:search} as any;
   await useGraphStore.getState().setActiveArticle('selected');
   expect(useGraphStore.getState().matchedArticles[0].article.id).toBe('unloaded');
   expect(search).toHaveBeenCalledWith('安全设施',{limit:200,gravitySnippet:120});
   useGraphStore.getState().removeKeyword('安全设施'); await flush();
   expect(useGraphStore.getState().matchedArticles).toEqual([]);
 });
 it('旧条款结果及跨企业晚到不覆盖；失败有错误', async () => {
   let resolve:any;
   window.electronAPI={searchArticles:vi.fn().mockImplementationOnce(() => new Promise(r=>resolve=r)).mockResolvedValue(page('new'))} as any;
   const old=useGraphStore.getState().setActiveArticle('selected'); await flush();
   await useGraphStore.getState().setActiveArticle('next'); resolve(page('old')); await old;
   expect(useGraphStore.getState().matchedArticles[0].article.id).toBe('new');
   window.electronAPI={searchArticles:vi.fn().mockImplementation(() => new Promise(r=>resolve=r))} as any;
   const pending=useGraphStore.getState().setActiveArticle('selected'); await flush();
   await applyCompanySession({companyId:'b',revision:++revision}); resolve(page('old')); await pending;
   expect(useGraphStore.getState().matchedArticles).toEqual([]);
   useRegulationStore.setState({articles:[article('selected')] as any});
   window.electronAPI={searchArticles:vi.fn().mockResolvedValue({success:false,error:'检索故障'})} as any;
   await useGraphStore.getState().setActiveArticle('selected');
   expect(useGraphStore.getState().searchError).toBe('检索故障');
 });
 it('截断后正文不含关键词的非当前条款仍保留', async () => {
   const truncated='甲'.repeat(120)+'...';
   const search=vi.fn().mockResolvedValue({success:true,data:{items:[
     {article:article('unloaded',truncated),regulationName:'远端法规'},
     {article:article('selected',truncated),regulationName:'远端法规'},
   ],total:2}});
   window.electronAPI={searchArticles:search} as any;
   await useGraphStore.getState().setActiveArticle('selected');
   expect(search).toHaveBeenCalledWith('安全设施',{limit:200,gravitySnippet:120});
   const matched=useGraphStore.getState().matchedArticles;
   expect(matched.map(item=>item.article.id)).toEqual(['unloaded']);
   expect(matched[0].article.content.includes('安全设施')).toBe(false);
   expect(matched[0].matchedKeywords).toEqual(['安全设施']);
 });
 it('AI不可用和跨企业晚到都不写许可状态', async () => {
   const update=vi.fn(); const p={id:'p',status:'draft'};
   useWorkPermitStore.setState({permits:[p] as any,currentPermit:p as any});
   window.electronAPI={triggerAiAnalysis:vi.fn().mockResolvedValue({success:false,error:'不可用',code:'FEATURE_UNAVAILABLE'}),updateWorkPermit:update} as any;
   await useWorkPermitStore.getState().triggerAiAnalysis('p');
   expect(update).not.toHaveBeenCalled(); expect(useWorkPermitStore.getState().currentPermit?.status).toBe('draft');
   let resolve:any; window.electronAPI={triggerAiAnalysis:vi.fn().mockImplementation(()=>new Promise(r=>resolve=r)),updateWorkPermit:update} as any;
   const pending=useWorkPermitStore.getState().triggerAiAnalysis('p');
   await applyCompanySession({companyId:'b',revision:++revision}); resolve({success:true,data:{id:'fake'}}); await pending;
   expect(update).not.toHaveBeenCalled(); expect(useWorkPermitStore.getState().permits).toEqual([]);
 });
});
