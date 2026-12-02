import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { IPCResult } from '../../contracts/electronApi';
import { applyCompanySession } from '../../renderer/api/companySession';
import { useDualPreventionStore } from '../../store/dualPreventionStore';
import type { Activity } from '../../store/dualPreventionStore';
import { ToastContainer } from '../ui/Toast';
import ActivityList from './ActivityList';

const companyId = 'activities-a';
const activities: Activity[] = ['吊装', '装车', '设备清洁'].map((name, index) => ({
  id: index + 1, companyId, name, sortOrder: index, activityType: 'regular', status: 'draft', source: 'manual',
}));
const ok = <T,>(data: T): IPCResult<T> => ({ success: true, data });
const failure = (error: string): IPCResult<never> => ({ success: false, error });
const button = (name: string) => screen.getByRole('button', { name });
let revision = 0;
let previousAPI: Window['electronAPI'];

beforeEach(async () => {
  previousAPI = window.electronAPI;
  await applyCompanySession({ companyId, revision: ++revision });
  useDualPreventionStore.setState({
    companyProfile: { id: companyId, name: '测试企业', industry: '', scale: '', processDesc: '', specialEquipment: [], chemicals: [], riskTags: [] },
  });
});

afterEach(() => {
  cleanup();
  window.electronAPI = previousAPI;
});

async function show(api: Partial<Window['electronAPI']>) {
  window.electronAPI = { dpGetActivities: vi.fn().mockResolvedValue(ok(activities)), ...api } as Window['electronAPI'];
  const next = vi.fn();
  render(<><ActivityList onPrev={() => {}} onNext={next} /><ToastContainer /></>);
  await screen.findByRole('checkbox', { name: activities[0].name });
  return next;
}

function requestDeletion() {
  const trigger = button('删除选中');
  trigger.focus();
  fireEvent.click(trigger);
  return screen.getByRole('alertdialog', { name: '删除作业活动' });
}

it('保存失败保留作业活动输入，确认失败留在当前步骤', async () => {
  const save = vi.fn()
    .mockResolvedValueOnce(failure('暂时无法保存'))
    .mockImplementationOnce(async (input: Activity[]) => ok(input.map((item, index) => ({ ...item, id: index + 1 }))))
    .mockResolvedValueOnce(failure('暂时无法确认'))
    .mockImplementationOnce(async (input: Activity[]) => ok(input));
  const next = await show({ dpSaveActivities: save });
  fireEvent.click(button('添加活动'));
  const name = screen.getByPlaceholderText('输入作业活动名称');
  fireEvent.change(name, { target: { value: '登高巡查' } });
  fireEvent.click(button('添加'));
  expect(await screen.findByRole('alert')).toHaveTextContent('暂时无法保存');
  expect(name).toHaveValue('登高巡查');
  expect(screen.getByRole('status')).toBeEmptyDOMElement();

  fireEvent.click(button('添加'));
  expect(await screen.findByRole('checkbox', { name: '登高巡查' })).toBeInTheDocument();
  expect(name).toHaveValue('');
  fireEvent.click(button('关闭通知'));

  fireEvent.click(button('确认并进入下一步'));
  expect(await screen.findByRole('alert')).toHaveTextContent('暂时无法确认');
  expect(next).not.toHaveBeenCalled();
  fireEvent.click(button('确认并进入下一步'));
  await waitFor(() => expect(next).toHaveBeenCalledOnce());
  expect(save.mock.calls.at(-1)?.[0].every((item: Activity) => item.status === 'confirmed')).toBe(true);
});

it('取消不调用删除，批量删除保留失败及未处理项以供重试', async () => {
  let finish: (result: IPCResult<unknown>) => void;
  const remove = vi.fn()
    .mockImplementationOnce(() => new Promise<IPCResult<unknown>>(resolve => { finish = resolve; }))
    .mockResolvedValueOnce(failure('无法删除该活动'))
    .mockResolvedValue(ok(null));
  await show({ dpDeleteActivity: remove });
  fireEvent.click(screen.getByRole('checkbox', { name: /全选/ }));
  let dialog = requestDeletion();
  const cancel = within(dialog).getByRole('button', { name: '取消' });
  expect(cancel).toHaveFocus();
  fireEvent.keyDown(cancel, { key: 'Escape' });
  expect(button('删除选中')).toHaveFocus();
  expect(remove).not.toHaveBeenCalled();

  dialog = requestDeletion();
  const confirm = within(dialog).getByRole('button', { name: '删除' });
  fireEvent.click(confirm);
  fireEvent.click(confirm);
  expect(remove).toHaveBeenCalledExactlyOnceWith(1);
  expect(button('删除选中')).toBeDisabled();
  await act(async () => finish(ok(null)));
  expect(await screen.findByRole('alert')).toHaveTextContent('无法删除该活动');
  expect(remove.mock.calls).toEqual([[1], [2]]);
  expect(screen.queryByRole('checkbox', { name: '吊装' })).not.toBeInTheDocument();
  expect(screen.getByRole('checkbox', { name: '装车' })).toBeChecked();
  expect(screen.getByRole('checkbox', { name: '设备清洁' })).toBeChecked();

  dialog = requestDeletion();
  fireEvent.click(within(dialog).getByRole('button', { name: '删除' }));
  await waitFor(() => expect(remove.mock.calls).toEqual([[1], [2], [2], [3]]));
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

it('切换企业后不继续删除旧企业活动，也不显示旧反馈', async () => {
  let finish: (result: IPCResult<unknown>) => void;
  const remove = vi.fn(() => new Promise<IPCResult<unknown>>(resolve => { finish = resolve; }));
  await show({ dpDeleteActivity: remove });
  fireEvent.click(screen.getByRole('checkbox', { name: /全选/ }));
  fireEvent.click(within(requestDeletion()).getByRole('button', { name: '删除' }));
  await act(async () => {
    await applyCompanySession({ companyId: 'activities-b', revision: ++revision });
    finish(failure('旧企业错误'));
  });
  expect(remove).toHaveBeenCalledExactlyOnceWith(1);
  expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(screen.getByRole('status')).toBeEmptyDOMElement();
});
