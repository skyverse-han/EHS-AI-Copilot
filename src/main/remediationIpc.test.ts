import fs from 'fs-extra';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, it, expect, vi } from 'vitest';
import { closeDB } from '../db/database';
import { initDatabase, seedCompanyProfile } from '../db/init';
import { companySessionGate, makeSessionMetadata } from './sessionGate';
import { REMEDIATION_IPC_CHANNELS as channels } from '../contracts/remediation';
const state = vi.hoisted(() => ({
    windows: [] as any[]
}));
vi.mock('electron', () => ({
    BrowserWindow: {
        getAllWindows: () => state.windows
    }
}));
import { registerRemediationIpc } from './remediationIpc';
let root: string, event: any;
const handlers = new Map<string, any>();
beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-ipc-'));
    initDatabase(root);
    seedCompanyProfile({
        id: 'c1',
        name: '测试企业'
    });
    companySessionGate.initialize('c1', 1);
    const sender = {
        mainFrame: {},
        isDestroyed: () => false
    };
    state.windows = [{
            webContents: sender,
            isDestroyed: () => false
        }];
    event = {
        sender,
        senderFrame: sender.mainFrame
    };
    handlers.clear();
    registerRemediationIpc({
        handle: (name, fn) => {
            handlers.set(name, fn);
        }
    });
});
afterEach(() => {
    companySessionGate.initialize(null, 0);
    closeDB();
    fs.removeSync(root);
});
it('注册全部channel并拒绝旧会话、不受信来源、多余字段和参数', async () => {
    expect([...handlers.keys()].sort()).toEqual(Object.values(channels).sort());
    const meta = makeSessionMetadata(companySessionGate.getSession());
    expect(await handlers.get(channels.getRiskCompanyProfile)(event, meta)).toMatchObject({
        success: true,
        data: {
            id: 'c1'
        }
    });
    expect(await handlers.get(channels.getRiskCompanyProfile)(event, {
        unexpected: true
    }, meta)).toMatchObject({
        success: false,
        code: 'INVALID_PARAMS'
    });
    expect(await handlers.get(channels.getRiskCompanyProfile)({}, meta)).toMatchObject({
        success: false,
        code: 'PERMISSION_DENIED'
    });
    expect(await handlers.get(channels.getRiskCompanyProfile)(event, {
        ...meta,
        revision: 0
    })).toMatchObject({
        success: false,
        code: 'SESSION_STALE'
    });
    expect(await handlers.get(channels.recordInspection)(event, {
        inspectionItemId: 1,
        result: 'issue',
        inspector: '检查员',
        note: '问题',
        companyId: 'c2'
    }, meta)).toMatchObject({
        success: false,
        code: 'INVALID_PARAMS'
    });
});
