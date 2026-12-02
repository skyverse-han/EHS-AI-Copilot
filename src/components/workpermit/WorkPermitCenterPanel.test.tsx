import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IPCResult } from '../../contracts/electronApi';
import type { WorkPermitLifecycleInput, WorkPermitStatus } from '../../contracts/workPermits';
import { applyCompanySession } from '../../renderer/api/companySession';
import { useWorkPermitStore } from '../../store/workPermitStore';
import type { WorkPermit } from '../../types';
import WorkPermitCenterPanel from './WorkPermitCenterPanel';
import { ToastContainer } from '../ui/Toast';

const store = useWorkPermitStore;
let sessionRevision = 0;

function permit(id: string, overrides: Partial<WorkPermit> = {}): WorkPermit {
  return {
    id, permitNumber: `票-${id}`, status: 'draft', revision: 1, events: [], companyId: 'a',
    workTypeId: 'hot', workTypeName: '动火作业', workLocation: '旧位置',
    workContent: '焊接', applicantName: '张三', applicationTime: 1, createdAt: 1, updatedAt: 1,
    workStartTime: new Date(2026, 10, 11, 0, 15).getTime(),
    workEndTime: new Date(2026, 10, 11, 15, 30).getTime(), personnel: [],
    ...overrides,
  };
}

const ok = <T,>(data: T): IPCResult<T> => ({ success: true, data });
const failed = (error: string, code?: string): IPCResult<never> => ({ success: false, error, code });
const getButton = (name: string) => screen.getByRole('button', { name });
const click = (name: string) => fireEvent.click(getButton(name));
const fill = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

function installAPI(overrides: Partial<Window['electronAPI']> = {}) {
  window.electronAPI = {
    getWorkTypes: vi.fn().mockResolvedValue(ok([{ id: 'hot', name: '动火作业' }])),
    ...overrides,
  } as Window['electronAPI'];
}

async function show(current = permit('1'), withToasts = false) {
  store.setState({ permits: [current] });
  store.getState().setCurrentPermit(current);
  await act(async () => { render(<><WorkPermitCenterPanel />{withToasts && <ToastContainer />}</>); });
}

beforeEach(async () => {
  await applyCompanySession({ companyId: 'a', revision: ++sessionRevision });
});

afterEach(cleanup);

describe('C2a 作业许可界面', () => {
  it('沿服务端版本从草稿流转到关闭，提交后人员和证书只读，驳回后可改', async () => {
    let persisted = permit('1', {
      personnel: [{
        id: 'p', workPermitId: '1', name: '李四', role: '作业人员', createdAt: 1,
        certificates: [{ id: 'c', personnelId: 'p', certificateType: '动火作业', isValid: true, createdAt: 1, updatedAt: 1 }],
      }],
    });
    const status: Record<WorkPermitLifecycleInput['action'], WorkPermitStatus> = {
      submit: 'submitted', approve: 'approved', reject: 'rejected', start: 'executing',
      suspend: 'suspended', resume: 'executing', close: 'closed', cancel: 'cancelled',
    };
    const updateWorkPermit = vi.fn(async (_id, { expectedRevision, ...edits }) => {
      expect(expectedRevision).toBe(persisted.revision);
      persisted = { ...persisted, ...edits, revision: persisted.revision + 1 };
      return ok(persisted);
    });
    const transitionWorkPermitLifecycle = vi.fn(async (input: WorkPermitLifecycleInput) => {
      expect(input.expectedRevision).toBe(persisted.revision);
      const event = {
        id: String(persisted.revision), permitId: input.id, actor: input.actor,
        action: input.action, note: input.note, fromStatus: persisted.status, toStatus: status[input.action], createdAt: 1,
      };
      persisted = { ...persisted, status: event.toStatus, events: [...persisted.events, event], revision: persisted.revision + 1 };
      return ok(persisted);
    });
    installAPI({ updateWorkPermit, transitionWorkPermitLifecycle });
    await show(persisted);
    expect(screen.getByLabelText('开始时间')).toHaveValue('2026-11-11T00:15');
    fireEvent.change(screen.getByPlaceholderText('请输入作业地点'), { target: { value: '新位置' } });
    fill('操作人', '王五');
    const move = async (action: string, statusLabel: string, note = '现场确认') => {
      fill('操作说明', note);
      click(action);
      expect(await screen.findByText(statusLabel)).toBeInTheDocument();
    };
    await move('提交审核', '已提交');
    expect(updateWorkPermit).toHaveBeenCalledExactlyOnceWith('1', { workLocation: '新位置', expectedRevision: 1 });
    expect(screen.queryByPlaceholderText('请输入作业地点')).not.toBeInTheDocument();
    click('作业人员');
    expect(screen.getByText('李四')).toBeInTheDocument();
    for (const name of ['导入 XLSX', '+ 添加人员', '编辑人员', '+ 添加证书', '编辑证书']) {
      expect(screen.queryByRole('button', { name })).not.toBeInTheDocument();
    }
    expect(getButton('导出 XLSX')).toBeEnabled();
    await move('驳回', '已驳回');
    expect(getButton('编辑人员')).toBeEnabled();
    await move('提交审核', '已提交');
    await move('批准', '已批准');
    await move('开始作业', '执行中');
    await move('暂停', '已暂停');
    await move('恢复', '执行中');
    await move('完成关闭', '已关闭', '清场确认');
    expect(store.getState().permits[0].status).toBe('closed');
    expect(screen.queryByLabelText('操作说明')).not.toBeInTheDocument();
    click('审核信息');
    expect(screen.getByText('清场确认')).toBeInTheDocument();
    expect(persisted.events.map(event => event.action)).toEqual(['submit', 'reject', 'submit', 'approve', 'start', 'suspend', 'resume', 'close']);
  });

  it('保存失败保留输入，忙时拒绝重复操作，且不进入提交审核', async () => {
    let finish: (result: IPCResult) => void;
    const updateWorkPermit = vi.fn(() => new Promise<IPCResult>(resolve => { finish = resolve; }));
    const transitionWorkPermitLifecycle = vi.fn();
    installAPI({ updateWorkPermit, transitionWorkPermitLifecycle });
    await show();
    const location = screen.getByPlaceholderText('请输入作业地点');
    fireEvent.change(location, { target: { value: '手工编辑' } });
    fill('操作人', '王五');
    fill('操作说明', '检查通过');
    click('提交审核');
    expect(getButton('提交审核')).toBeDisabled();
    expect(location).toBeDisabled();
    click('保存');
    expect(updateWorkPermit).toHaveBeenCalledTimes(1);
    await act(async () => { finish(failed('保存冲突，请重新选择作业申请')); });
    expect(screen.getByRole('alert')).toHaveTextContent('保存冲突');
    expect(location).toHaveValue('手工编辑');
    expect(screen.getByLabelText('操作说明')).toHaveValue('检查通过');
    expect(transitionWorkPermitLifecycle).not.toHaveBeenCalled();
    expect(store.getState().currentPermit.status).toBe('draft');
  });

  it('人员导入取消保持静默、行错误可见、成功重读人员和版本', async () => {
    const fresh = permit('1', {
      revision: 2,
      personnel: [{ id: 'p', workPermitId: '1', name: '导入人员', role: '作业人员', createdAt: 1 }],
    });
    const file = ok({ canceled: false, filePaths: ['C:/temp/人员.xlsx'] });
    const showOpenDialog = vi.fn()
      .mockResolvedValueOnce(ok({ canceled: true, filePaths: [] }))
      .mockResolvedValueOnce(failed('用户取消', 'USER_CANCELED'))
      .mockResolvedValue(file);
    const importPersonnelExcel = vi.fn()
      .mockResolvedValueOnce(failed('第2行角色无效'))
      .mockResolvedValue(ok({ addedPersonnel: 1, addedCertificates: 0, skippedDuplicates: 0 }));
    const getWorkPermitById = vi.fn()
      .mockResolvedValueOnce(ok(fresh))
      .mockResolvedValueOnce(failed('暂时无法读取'));
    installAPI({ showOpenDialog, importPersonnelExcel, getWorkPermitById });
    await show(permit('1'), true);
    click('作业人员');
    for (let index = 0; index < 2; index += 1) {
      await act(async () => { click('导入 XLSX'); });
      expect(screen.getByRole('status')).toBeEmptyDOMElement();
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    }
    expect(importPersonnelExcel).not.toHaveBeenCalled();
    click('导入 XLSX');
    expect(await screen.findByRole('alert')).toHaveTextContent('第2行角色无效');
    expect(getWorkPermitById).not.toHaveBeenCalled();
    click('导入 XLSX');
    expect(await screen.findByRole('status')).toHaveTextContent('导入成功：新增人员 1，证书 0，重复 0');
    expect(screen.getByText('导入人员')).toBeInTheDocument();
    expect(importPersonnelExcel).toHaveBeenLastCalledWith('1', 'C:/temp/人员.xlsx');
    expect(getWorkPermitById).toHaveBeenCalledExactlyOnceWith('1');
    expect(store.getState().currentPermit.revision).toBe(2);
    click('关闭通知');
    await waitFor(() => expect(screen.getByRole('status')).toBeEmptyDOMElement());

    click('导入 XLSX');
    expect(await screen.findByRole('alert')).toHaveTextContent('人员与资质已写入，但刷新失败');
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
  });

  it('选择文件期间更换作业票，旧文件选择结果不会发起导入', async () => {
    let choose: (result: IPCResult<{ canceled: boolean; filePaths: string[] }>) => void;
    const showOpenDialog = vi.fn(() => new Promise<IPCResult<{ canceled: boolean; filePaths: string[] }>>(resolve => {
      choose = resolve;
    }));
    const importPersonnelExcel = vi.fn();
    installAPI({ showOpenDialog, importPersonnelExcel });
    await show();
    click('作业人员');
    click('导入 XLSX');
    expect(getButton('导入 XLSX')).toBeDisabled();
    await act(async () => {
      store.getState().setCurrentPermit(permit('2'));
      choose(ok({ canceled: false, filePaths: ['C:/temp/人员.xlsx'] }));
    });
    expect(importPersonnelExcel).not.toHaveBeenCalled();
    expect(screen.getByText('票-2')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('保存证书使用自然日并显示服务端逐人资质原因', async () => {
    const person: NonNullable<WorkPermit['personnel']>[number] = {
      id: 'p', workPermitId: '1', name: '李四', role: '作业人员', createdAt: 1,
    };
    const initial = permit('1', { personnel: [person] });
    const addPersonnelCertificate = vi.fn().mockResolvedValue(ok({}));
    installAPI({
      addPersonnelCertificate,
      getWorkPermitById: vi.fn().mockResolvedValue(ok({ ...initial, revision: 2 })),
      validateCertificates: vi.fn().mockResolvedValue(ok({ valid: false, issues: ['李四：证书在计划结束前到期'] })),
    });
    await show(initial);
    click('作业人员');
    click('+ 添加证书');
    fireEvent.change(screen.getByPlaceholderText('证书类型 *'), { target: { value: '动火作业' } });
    fill('发证日期', '2026-11-01');
    fill('到期日期', '2026-11-10');
    click('添加');
    await waitFor(() => expect(screen.queryByLabelText('发证日期')).not.toBeInTheDocument());
    expect(addPersonnelCertificate).toHaveBeenCalledExactlyOnceWith('p', {
      certificateType: '动火作业', certificateNumber: '', issuingAuthority: '',
      issueDate: new Date(2026, 10, 1).getTime(), expiryDate: new Date(2026, 10, 10).getTime(),
    });
    click('验证资质');
    expect(await screen.findByText('李四：证书在计划结束前到期')).toBeInTheDocument();
  });

  it.each(['换作业票', '恢复同一企业', '切换企业'])('%s后旧保存不能覆盖新详情或继续提交', async (change) => {
    let finish: (result: IPCResult) => void;
    const updateWorkPermit = vi.fn(() => new Promise<IPCResult>(resolve => { finish = resolve; }));
    const transitionWorkPermitLifecycle = vi.fn();
    const next = change === '换作业票' ? permit('2') : permit('1', {
      workLocation: '已重新读取', companyId: change === '切换企业' ? 'b' : 'a',
    });
    installAPI({ updateWorkPermit, transitionWorkPermitLifecycle, getWorkPermitById: vi.fn().mockResolvedValue(ok(next)) });
    await show();
    fireEvent.change(screen.getByPlaceholderText('请输入作业地点'), { target: { value: '旧请求内容' } });
    fill('操作人', '旧操作人');
    fill('操作说明', '旧说明');
    click('提交审核');
    await act(async () => {
      if (change !== '换作业票') await applyCompanySession({ companyId: next.companyId, revision: ++sessionRevision });
      await store.getState().loadPermitById(next.id);
      finish(ok(permit('1', { workLocation: '旧请求内容', revision: 2 })));
    });
    expect(transitionWorkPermitLifecycle).not.toHaveBeenCalled();
    expect(store.getState().currentPermit).toEqual(next);
    expect(screen.getByLabelText('操作人')).toHaveValue('');
    expect(screen.getByPlaceholderText('请输入作业地点')).toHaveValue(next.workLocation);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('快速换作业票时旧详情读请求晚到不覆盖新详情', async () => {
    let finish: (result: unknown) => void;
    const second = permit('2');
    const getWorkPermitById = vi.fn()
      .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
      .mockResolvedValueOnce(ok(second));
    installAPI({ getWorkPermitById });
    const pending = store.getState().loadPermitById('1');
    await store.getState().loadPermitById('2');
    finish(ok(permit('1')));
    await pending;
    expect(store.getState().currentPermit).toEqual(second);
    expect(store.getState().isDetailLoading).toBe(false);
  });
});
