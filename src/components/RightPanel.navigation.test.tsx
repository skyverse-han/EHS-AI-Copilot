import React from 'react';
import { render, screen, fireEvent, act, cleanup } from '@testing-library/react';
import { beforeEach, afterEach, it, expect, vi } from 'vitest';
import RightPanel from './RightPanel';
import { useGraphStore } from '../store/graphStore';
import { useRegulationStore } from '../store/regulationStore';
import { useUIStore } from '../store/uiStore';
import { applyCompanySession } from '../renderer/api/companySession';
let revision = 2000;
const article = (id:string) => ({id,regulationFileId:id,articleNumber:`条款${id}`,content:`内容${id}`} as any);
beforeEach(async () => {
 await applyCompanySession({companyId:'A',revision:++revision});
 useUIStore.setState({activeTabId:null,openTabs:[]});
 useRegulationStore.setState({currentFile:{id:'A'} as any,regulationFiles:['A','B','C'].map(id=>({id,regulationName:id})) as any,articlesMap:{C:[article('C')]}});
 useGraphStore.setState({currentArticleId:'A',detectedKeywords:['内容'],matchedArticles:['B','C'].map(id=>({article:article(id),regulationName:id,matchedKeywords:['内容'],score:1}))});
});
afterEach(cleanup);
function pendingLoad() { let resolve!:()=>void; const promise = new Promise<void>(r=>resolve=r); useRegulationStore.setState({loadArticles:vi.fn(async id=>{if(id==='B'){await promise;useRegulationStore.setState(s=>({articlesMap:{...s.articlesMap,B:[article('B')]}}));}})});return resolve; }
it('未缓存B晚于缓存C返回，合法C导航且B不会拉回',async()=>{const resolve=pendingLoad(); render(<RightPanel/>);fireEvent.click(screen.getByText('条款B'));fireEvent.click(screen.getByText('条款C'));await act(async()=>{});expect(useRegulationStore.getState().currentFile?.id).toBe('C');expect(useGraphStore.getState().scrollToArticleId).toBe('C');await act(async()=>resolve());expect(useRegulationStore.getState().currentFile?.id).toBe('C');});
it.each(['file','tab','article','company','unmount'])('等待期间%s变化使旧导航失效',async(kind)=>{const resolve=pendingLoad();const view=render(<RightPanel/>);fireEvent.click(screen.getByText('条款B'));await act(async()=>{if(kind==='file')useRegulationStore.setState({currentFile:{id:'C'} as any});if(kind==='tab')useUIStore.setState({activeTabId:'other'});if(kind==='article')useGraphStore.setState({currentArticleId:'other'});if(kind==='company')await applyCompanySession({companyId:'B',revision:++revision});if(kind==='unmount')view.unmount();});await act(async()=>resolve());expect(useRegulationStore.getState().currentFile?.id).not.toBe('B');expect(useUIStore.getState().openTabs.some(t=>t.type==='regulation'&&t.regulationFileId==='B')).toBe(false);});
