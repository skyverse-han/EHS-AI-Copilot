import React from 'react';
import { render, screen, fireEvent, act, cleanup } from '@testing-library/react';
import { afterEach, it, expect, vi } from 'vitest';
import ArticleTable from './ArticleTable';
import { useRegulationStore } from '../../store/regulationStore';
import { useRemediationStore } from '../../store/remediationStore';
import { applyCompanySession } from '../../renderer/api/companySession';
const virtual = vi.hoisted(()=>({visible:true}));
vi.mock('@tanstack/react-virtual',()=>({useVirtualizer:()=>({getVirtualItems:()=>virtual.visible?[{index:0,start:144}]:[],getTotalSize:()=>200,measureElement:()=>{},measure:()=>{}})}));
vi.mock('../ReasoningPanel',()=>({default:()=>null}));
const a = {id:'source',regulationFileId:'f',articleNumber:'第一条',content:'不合规内容',isCompliant:false} as any;
const props = {articles:[a],onUpdateStatus:vi.fn(),onUpdateNote:vi.fn()};
afterEach(()=>{cleanup();virtual.visible=true;});
it('折叠虚拟行创建弹窗挂到body；卸载行仍保留字段、来源与重试requestId',async()=>{
 useRegulationStore.setState({currentFile:{id:'f'} as any});const create=vi.fn(async (_input: any)=>null);useRemediationStore.setState({create,busy:false,error:null});
 const view=render(<ArticleTable {...props}/>);fireEvent.click(screen.getByText('创建整改工单'));const dialog=screen.getByRole('dialog');expect(dialog.parentElement).toBe(document.body);
 for(const label of ['工单标题','问题描述','负责人','整改方案','记录人'])fireEvent.change(screen.getByLabelText(label),{target:{value:'填写'+label}});
 fireEvent.change(screen.getByLabelText('期限'),{target:{value:'2026-12-01'}});
 virtual.visible=false;view.rerender(<ArticleTable {...props}/>);expect(screen.queryByText('不合规内容')).toBeNull();expect((screen.getByLabelText('工单标题') as HTMLInputElement).value).toBe('填写工单标题');
 await act(async()=>fireEvent.submit(dialog));await act(async()=>fireEvent.submit(dialog));expect(create).toHaveBeenCalledTimes(2);expect(create.mock.calls[0][0]).toEqual(expect.objectContaining({sourceKind:'article',sourceId:'source'}));expect(create.mock.calls[1][0].requestId).toBe(create.mock.calls[0][0].requestId);
 await act(async()=>useRegulationStore.setState({currentFile:{id:'new'} as any}));expect(screen.queryByRole('dialog')).toBeNull();
});
it('换企业关闭旧弹窗，重新打开是空白表单',async()=>{useRegulationStore.setState({currentFile:{id:'f'} as any});render(<ArticleTable {...props}/>);fireEvent.click(screen.getByText('创建整改工单'));fireEvent.change(screen.getByLabelText('工单标题'),{target:{value:'旧公司'}});await act(async()=>{await applyCompanySession({companyId:'fresh',revision:9000});});expect(screen.queryByRole('dialog')).toBeNull();fireEvent.click(screen.getByText('创建整改工单'));expect((screen.getByLabelText('工单标题') as HTMLInputElement).value).toBe('');});

it('旧表单提交晚回不能关闭换法规后新表单',async()=>{
 let resolve!:(value:any)=>void;const pending=new Promise<any>(r=>resolve=r);useRemediationStore.setState({create:vi.fn(()=>pending),busy:false,error:null});useRegulationStore.setState({currentFile:{id:'f'} as any});const view=render(<ArticleTable {...props}/>);fireEvent.click(screen.getByText('创建整改工单'));fireEvent.submit(screen.getByRole('dialog'));
 await act(async()=>useRegulationStore.setState({currentFile:{id:'g'} as any}));view.rerender(<ArticleTable {...props} articles={[{...a,id:'newsource',regulationFileId:'g'}]}/>);fireEvent.click(screen.getByText('创建整改工单'));fireEvent.change(screen.getByLabelText('工单标题'),{target:{value:'新表单'}});await act(async()=>resolve({id:'old-result'}));expect((screen.getByLabelText('工单标题') as HTMLInputElement).value).toBe('新表单');
});
