import { BrowserWindow } from 'electron';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { wrapIpcHandler } from './ipcWrapper';
import { companySessionGate, makeSessionMetadata } from './sessionGate';

vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: vi.fn() } }));
vi.mock('electron-log', () => ({ default: { error: vi.fn(), warn: vi.fn() } }));

const session = { companyId: 'test-company', revision: 1 };
const mainFrame = {};
const sender = { mainFrame };
const event = { sender, senderFrame: mainFrame };
const metadata = makeSessionMetadata(session);
const draft = {
  companyId: session.companyId,
  workTypeId: 'test-work-type',
  workLocation: '',
  workStartTime: 8_640_000_000_000_000,
  workEndTime: 0,
  workContent: '',
  workAreaDescription: null,
  applicantName: '',
  applicantDepartment: null,
};

beforeEach(() => {
  companySessionGate.initialize(session.companyId, session.revision);
  vi.mocked(BrowserWindow.getAllWindows).mockReturnValue([
    { isDestroyed: () => false, webContents: sender } as unknown as BrowserWindow,
  ]);
});

describe('作业许可 IPC 参数契约', () => {
  it('创建允许草稿字段和可空信息，拒绝额外字段及无效计划毫秒', async () => {
    const create = vi.fn(() => 'created');
    const invoke = wrapIpcHandler('create-work-permit', create);
    await expect(invoke(event, draft, metadata)).resolves.toEqual({ success: true, data: 'created' });
    expect(create).toHaveBeenCalledWith(event, draft);
    for (const badDraft of [
      { ...draft, status: 'approved' },
      { ...draft, workStartTime: undefined },
      { ...draft, workEndTime: null },
      { ...draft, workStartTime: '0' },
      { ...draft, workEndTime: '2030-01-01' },
      { ...draft, workEndTime: 8_640_000_000_000_001 },
    ]) {
      await expect(invoke(event, badDraft, metadata)).resolves.toMatchObject({ success: false, code: 'INVALID_PARAMS' });
    }
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('更新支持可选数值日期，拒绝文本、负数、小数及越界毫秒', async () => {
    const update = vi.fn(() => 'updated');
    const invoke = wrapIpcHandler('update-work-permit', update);
    const id = 'test-permit';
    const changes = { expectedRevision: 0, workEndTime: 0 };
    await expect(invoke(event, id, changes, metadata)).resolves.toEqual({ success: true, data: 'updated' });
    expect(update).toHaveBeenCalledWith(event, id, changes);
    for (const time of ['1', -1, 0.5, 8_640_000_000_000_001, Infinity]) {
      await expect(invoke(event, id, { ...changes, workStartTime: time }, metadata))
        .resolves.toMatchObject({ success: false, code: 'INVALID_PARAMS' });
    }
    expect(update).toHaveBeenCalledTimes(1);
  });
});
