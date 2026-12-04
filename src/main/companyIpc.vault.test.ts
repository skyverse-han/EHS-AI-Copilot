import fs from 'fs-extra';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

const harness = vi.hoisted(() => ({ userData: '', handlers: new Map<string, Function>() }));
vi.mock('electron', () => ({
  app: { getPath: () => harness.userData },
  ipcMain: { handle: (name: string, fn: Function) => harness.handlers.set(name, fn) },
  safeStorage: { isEncryptionAvailable: () => false },
}));
vi.mock('electron-log', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('./ipcWrapper', () => ({ wrapIpcHandler: (_name: string, handler: Function) => handler }));
vi.mock('./vaultSync', () => ({ flushVaultSync: vi.fn().mockResolvedValue(undefined), cancelVaultSync: vi.fn() }));

import { closeDB, getDB, getDBPath } from '../db/database';
import { initDatabase } from '../db/init';
import { getSetting } from '../db/settings';
import { createCompany, getActiveCompany, readConfig, type CompanyInfo } from './configManager';
import { registerCompanyIpc } from './companyIpc';
import { companySessionGate } from './sessionGate';

describe('企业移动时的本地 Vault', () => {
  let root: string;
  let active: CompanyInfo;
  let initialize: Mock<(company: CompanyInfo) => void>;
  const move = (id: string) => harness.handlers.get('update-company-data-path')!({}, id, path.join(root, 'moved'));
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'cv-company-vault-move-'));
    harness.userData = path.join(root, 'userData');
    fs.ensureDirSync(harness.userData);
    harness.handlers.clear();
    active = createCompany({ name: 'active', basePath: path.join(root, 'companies') });
    initDatabase(active.dataPath);
    companySessionGate.initialize(active.id);
    initialize = vi.fn((company: CompanyInfo) => initDatabase(company.dataPath));
    registerCompanyIpc({ getStartupState: () => ({ type: 'ready' }), setStartupState: vi.fn(),
      initializeCompanyDatabase: initialize, publishCompanySession: vi.fn() });
  });
  afterEach(() => { closeDB(); fs.removeSync(root); });

  it('移动活动企业后，本地旧绝对路径变为动态默认值', async () => {
    const legacyPath = process.platform === 'win32' ? path.join(active.dataPath, 'vault').toUpperCase() : path.join(active.dataPath, 'vault');
    getDB().prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('vaultPath', ?)").run(legacyPath);
    const moved = await move(active.id);
    expect(getDBPath()).toBe(moved.dataPath);
    expect(getSetting('vaultPath')).toBe(path.join(moved.dataPath, 'vault'));
    expect(getDB().prepare("SELECT value FROM settings WHERE key = 'vaultPath'").get()).toEqual({ value: '' });
    expect(companySessionGate.getSession().revision).toBe(1);
  });

  it('目标打开失败时回滚目录并恢复原企业的有效 Vault 路径', async () => {
    getDB().prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('vaultPath', ?)").run(path.join(active.dataPath, 'vault'));
    initialize.mockImplementationOnce(() => { throw new Error('target-open-failed'); });
    await expect(move(active.id)).rejects.toThrow('target-open-failed');
    expect(getActiveCompany()?.dataPath).toBe(active.dataPath);
    expect(getDBPath()).toBe(active.dataPath);
    expect(getSetting('vaultPath')).toBe(path.join(active.dataPath, 'vault'));
    expect(companySessionGate.getSession().revision).toBe(0);
  });

  it('未打开过且没有数据库的非活动企业仍可移动，保持活动企业会话', async () => {
    const second = createCompany({ name: 'never-opened', basePath: path.join(root, 'companies') });
    expect(fs.existsSync(path.join(second.dataPath, 'compliance-vault.db'))).toBe(false);
    const moved = await move(second.id);
    expect(fs.existsSync(moved.dataPath)).toBe(true);
    expect(getActiveCompany()?.id).toBe(active.id);
    expect(getDBPath()).toBe(active.dataPath);
    expect(companySessionGate.getSession().revision).toBe(0);
  });

  it('非活动旧库没有 settings 表仍可移动，自定义外部 Vault 不改写', async () => {
    const legacy = createCompany({ name: 'legacy', basePath: path.join(root, 'companies') });
    const database = new Database(path.join(legacy.dataPath, 'compliance-vault.db'));
    database.exec('CREATE TABLE old_data (id TEXT)');
    database.close();
    await move(legacy.id);
    const custom = path.join(root, 'external-vault');
    getDB().prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('vaultPath', ?)").run(custom);
    await move(active.id);
    expect(getSetting('vaultPath')).toBe(custom);
    expect(readConfig().activeCompanyId).toBe(active.id);
  });
});
