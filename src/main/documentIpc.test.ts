import fs from 'fs-extra';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getDB, closeDB } from '../db/database';
import { initDatabase, seedCompanyProfile } from '../db/init';
import { DOCUMENT_IPC_CHANNELS } from '../contracts/documents';
import { beginDocumentImportInputSchema } from '../contracts/documents';
import { makeSessionMetadata, companySessionGate } from './sessionGate';

const electronState = vi.hoisted(() => ({ windows: [] as any[] }));

vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => electronState.windows },
}));

import { registerDocumentIpc, type IpcMainLike } from './documentIpc';

const COMPANY_ID = 'company-ipc-tests';
type Handler = (event: any, ...args: any[]) => Promise<any>;

describe('document IPC registration', () => {
  let dataPath = '';
  let handlers: Map<string, Handler>;
  let event: any;

  beforeEach(() => {
    dataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'compliance-vault-document-ipc-'));
    initDatabase(dataPath);
    seedCompanyProfile({ id: COMPANY_ID, name: 'IPC 测试企业' });
    companySessionGate.initialize(COMPANY_ID, 4);
    const mainFrame = {};
    const sender: any = { isDestroyed: () => false, mainFrame };
    electronState.windows = [{ isDestroyed: () => false, webContents: sender }];
    event = { sender, senderFrame: mainFrame };
    handlers = new Map();
    const target: IpcMainLike = {
      handle(channel, listener) { handlers.set(channel, listener as Handler); },
    };
    registerDocumentIpc(target);
  });

  afterEach(() => {
    companySessionGate.initialize(null, 0);
    electronState.windows = [];
    closeDB();
    if (dataPath) fs.removeSync(dataPath);
  });

  it('registers every frozen document and evidence channel', () => {
    expect([...handlers.keys()].sort()).toEqual(Object.values(DOCUMENT_IPC_CHANNELS).sort());
  });

  it('校验并转发已评价搜索筛选，默认保留未评价条款', async () => {
    const db = getDB();
    db.prepare("INSERT INTO regulation_files(id,file_name,file_type,upload_time,vault_file_path,regulation_name) VALUES ('search-file','s.pdf','pdf',1,'test.md','搜索')").run();
    db.prepare("INSERT INTO articles(id,regulation_file_id,article_number,content,assessment_status) VALUES ('pending','search-file','1','消防','unassessed'), ('assessed','search-file','2','消防','compliant')").run();
    const search = handlers.get(DOCUMENT_IPC_CHANNELS.searchArticles)!;
    const metadata = makeSessionMetadata(companySessionGate.getSession());
    expect(await search(event, { query: '消防', options: { assessedOnly: 'true' } }, metadata)).toMatchObject({ success: false, code: 'INVALID_PARAMS' });
    expect(await search(event, { query: '消防' }, metadata)).toMatchObject({ success: true, data: { total: 2 } });
    const filtered = await search(event, { query: '消防', options: { assessedOnly: true } }, metadata);
    expect(filtered).toMatchObject({ success: true, data: { total: 1 } });
    expect(filtered.data.items[0].article.id).toBe('assessed');
  });

  it('validates payloads and executes with the gate company instead of caller data', async () => {
    const begin = handlers.get(DOCUMENT_IPC_CHANNELS.beginDocumentImport)!;
    const metadata = makeSessionMetadata(companySessionGate.getSession());
    const invalid = await begin(event, { fileName: 'unsafe.txt', bytes: new Uint8Array([120]) }, metadata);
    expect(invalid).toMatchObject({ success: false, code: 'INVALID_PARAMS' });

    const bytes = new Uint8Array(Array.from('%PDF-1.7\nIPC fixture', char => char.charCodeAt(0)));
    const payload = { fileName: 'gate.pdf', bytes };
    expect(beginDocumentImportInputSchema.safeParse(payload).success).toBe(true);
    const created = await begin(event, payload, metadata);
    expect(created.success).toBe(true);
    expect(created.data).toMatchObject({ companyId: COMPANY_ID, status: 'pending', attempt: 1 });

    const list = await handlers.get(DOCUMENT_IPC_CHANNELS.getDocumentImports)!(event, metadata);
    expect(list.success).toBe(true);
    expect(list.data).toHaveLength(1);
    expect(list.data[0].id).toBe(created.data.id);

    const adopt = handlers.get(DOCUMENT_IPC_CHANNELS.adoptReasoningSuggestion)!;
    const invalidAdoption = await adopt(event, { logId: 'not-a-uuid' }, metadata);
    expect(invalidAdoption).toMatchObject({ success: false, code: 'INVALID_PARAMS' });
  });
});
