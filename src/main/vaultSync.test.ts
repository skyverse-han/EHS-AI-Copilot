import fs from 'fs-extra';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getDB: vi.fn(),
  getDBPath: vi.fn(),
  getSetting: vi.fn(),
  logError: vi.fn(),
}));

vi.mock('../db/database', () => ({ getDB: mocks.getDB, getDBPath: mocks.getDBPath }));
vi.mock('../db/settings', () => ({ getSetting: mocks.getSetting }));
vi.mock('electron-log', () => ({ default: { info: vi.fn(), error: mocks.logError } }));

import { cancelVaultSync, flushVaultSync, scheduleVaultSync } from './vaultSync';
import { getVaultArtifactRelativePaths } from './vaultPaths';

describe('vault sync queue', () => {
  let root = '';
  let dataPath = '';
  let vaultPath = '';
  let missingDbOnce = false;

  const db = {
    prepare(sql: string) {
      if (sql.includes('FROM companies')) return { get: () => ({ id: 'company-vault-test' }) };
      if (sql.includes('FROM regulation_files')) {
        return {
          get: (id: string) => ({
            id,
            file_name: `${id}.pdf`,
            file_type: 'pdf',
            upload_time: 1,
            regulation_name: '同名安全规范',
            publish_org: '测试机关',
            publish_date: null,
            effective_date: null,
          }),
        };
      }
      return { all: () => [] };
    },
  };

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'cv-vault-queue-'));
    dataPath = path.join(root, 'company');
    vaultPath = path.join(root, 'vault');
    fs.ensureDirSync(dataPath);
    missingDbOnce = false;
    mocks.getDBPath.mockReturnValue(dataPath);
    mocks.getSetting.mockImplementation((key: string) => key === 'vaultPath' ? vaultPath : null);
    mocks.getDB.mockImplementation(() => {
      if (missingDbOnce) {
        missingDbOnce = false;
        throw new Error('temporary read failure');
      }
      return db;
    });
  });

  afterEach(async () => {
    cancelVaultSync();
    await flushVaultSync().catch(() => undefined);
    vi.clearAllMocks();
    if (root) fs.removeSync(root);
  });

  it('flushes separate regulation files from the same company queue', async () => {
    scheduleVaultSync('file-a');
    scheduleVaultSync('file-b');
    await flushVaultSync();

    const fileA = getVaultArtifactRelativePaths('同名安全规范', 'file-a', 'company-vault-test');
    const fileB = getVaultArtifactRelativePaths('同名安全规范', 'file-b', 'company-vault-test');
    expect(fileA.regulation).not.toBe(fileB.regulation);
    expect(fs.readFileSync(path.join(vaultPath, ...fileA.regulation.split('/')), 'utf8')).toContain('id: "file-a"');
    expect(fs.readFileSync(path.join(vaultPath, ...fileB.regulation.split('/')), 'utf8')).toContain('id: "file-b"');
    expect(fs.existsSync(path.join(vaultPath, ...fileA.assessment.split('/')))).toBe(true);
    expect(fs.existsSync(path.join(vaultPath, ...fileB.assessment.split('/')))).toBe(true);
  });

  it('reports a failed flush and retains the same file for a later retry', async () => {
    scheduleVaultSync('file-a');
    missingDbOnce = true;

    await expect(flushVaultSync()).rejects.toThrow('temporary read failure');
    await flushVaultSync();

    const fileA = getVaultArtifactRelativePaths('同名安全规范', 'file-a', 'company-vault-test');
    expect(fs.readFileSync(path.join(vaultPath, ...fileA.regulation.split('/')), 'utf8')).toContain('id: "file-a"');
    // One capture plus the failed write and successful retry.
    expect(mocks.getDB).toHaveBeenCalledTimes(3);
  });
});
