import fs from 'fs-extra';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ safeStorage: { isEncryptionAvailable: () => false } }));
vi.mock('electron-log', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import { closeDB, getDB, setDBPath } from './database';
import { getSetting, getSettings, prepareCompanyVaultForMove, saveSettings } from './settings';

describe('企业 Vault 设置', () => {
  let root: string;
  let first: string;
  const rawVault = () => (getDB().prepare("SELECT value FROM settings WHERE key = 'vaultPath'").get() as { value: string } | undefined)?.value;
  const rawSet = (value: string) => getDB().prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run('vaultPath', value);
  function open(dataPath: string) {
    setDBPath(dataPath);
    getDB().exec('CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT)');
  }
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'cv-vault-settings-'));
    first = path.join(root, 'first');
    open(first);
  });
  afterEach(() => { closeDB(); fs.removeSync(root); });

  it('未配置、空值及历史 vault 均解析为当前企业目录，读取不写库', () => {
    for (const value of [undefined, '', 'vault']) {
      if (value !== undefined) rawSet(value);
      expect(getSetting('vaultPath')).toBe(path.join(first, 'vault'));
      expect(getSettings().vaultPath).toBe(path.join(first, 'vault'));
      expect(rawVault()).toBe(value);
    }
    expect(getSetting('missing-key')).toBeNull();
  });

  it('设置读写往返不固化默认目录，切换及移动后使用新企业路径', () => {
    saveSettings(getSettings());
    expect(rawVault()).toBe('');
    const second = path.join(root, 'second');
    open(second);
    expect(getSetting('vaultPath')).toBe(path.join(second, 'vault'));
    open(first);
    closeDB();
    const moved = path.join(root, 'moved');
    fs.moveSync(first, moved);
    open(moved);
    expect(getSettings().vaultPath).toBe(path.join(moved, 'vault'));
    expect(rawVault()).toBe('');
  });

  it('保留自定义绝对路径，且拒绝任意相对路径和目录遍历', () => {
    const custom = path.join(root, 'shared-custom');
    saveSettings({ vaultPath: custom });
    saveSettings(getSettings());
    expect(rawVault()).toBe(custom);
    expect(getSetting('vaultPath')).toBe(custom);
    expect(() => saveSettings({ vaultPath: 'some-relative-folder' })).toThrow('只允许绝对路径');
    expect(() => saveSettings({ vaultPath: path.join(root, 'safe') + path.sep + '..' + path.sep + 'escape' })).toThrow('路径遍历');
    expect(rawVault()).toBe(custom);
  });

  it('移动前只转换准确的旧本地 Vault，保留真正自定义目录', () => {
    rawSet(path.join(first, 'vault'));
    closeDB();
    prepareCompanyVaultForMove(first);
    open(first);
    expect(rawVault()).toBe('');
    const custom = path.join(root, 'other', 'vault');
    rawSet(custom);
    closeDB();
    prepareCompanyVaultForMove(first);
    open(first);
    expect(rawVault()).toBe(custom);
  });

  it('默认目录通过符号链接逃出企业目录时拒绝解析', () => {
    const external = path.join(root, 'outside');
    fs.ensureDirSync(external);
    fs.symlinkSync(external, path.join(first, 'vault'), process.platform === 'win32' ? 'junction' : 'dir');
    expect(() => getSetting('vaultPath')).toThrow('超出允许范围');
    expect(() => getSettings()).toThrow('超出允许范围');
  });
});
