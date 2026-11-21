import fs from 'fs-extra';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const electronPaths = vi.hoisted(() => ({ userData: '' }));
vi.mock('electron', () => ({ app: { getPath: () => electronPaths.userData } }));
vi.mock('electron-log', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import {
  createCompany,
  readConfig,
  rollbackCompanyDataPath,
  stageCompanyDeletion,
  switchCompany,
  updateCompanyDataPath,
} from './configManager';

describe('company config rollback', () => {
  let root = '';

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'cv-companies-test-'));
    electronPaths.userData = path.join(root, 'user-data');
    fs.ensureDirSync(electronPaths.userData);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    if (root) fs.removeSync(root);
  });

  function makeTwoCompanies() {
    const basePath = path.join(root, 'companies');
    const first = createCompany({ name: 'Alpha', basePath });
    const second = createCompany({ name: 'Beta', basePath });
    switchCompany(first.id);
    return { first, second };
  }

  function failConfigRenameOnce() {
    const originalRename = fs.renameSync;
    let failed = false;
    vi.spyOn(fs, 'renameSync').mockImplementation((source, destination) => {
      if (!failed && String(destination).endsWith('companies.json')) {
        failed = true;
        throw new Error('config commit failed');
      }
      return originalRename(source, destination);
    });
  }

  it('keeps the old active company when switching config cannot be committed', () => {
    const { first, second } = makeTwoCompanies();
    const before = readConfig();
    failConfigRenameOnce();

    expect(() => switchCompany(second.id)).toThrow('config commit failed');
    expect(readConfig()).toEqual(before);
    expect(fs.existsSync(first.dataPath)).toBe(true);
    expect(fs.existsSync(second.dataPath)).toBe(true);
  });

  it('moves data back when updating the config fails, and supports rollback after a later open failure', () => {
    const { first } = makeTwoCompanies();
    const previous = { ...first };
    const nextBasePath = path.join(root, 'moved-company-data');
    failConfigRenameOnce();

    expect(() => updateCompanyDataPath(first.id, nextBasePath)).toThrow('config commit failed');
    expect(readConfig().companies.find(company => company.id === first.id)?.dataPath).toBe(previous.dataPath);
    expect(fs.existsSync(previous.dataPath)).toBe(true);
    expect(fs.existsSync(path.join(nextBasePath, path.basename(previous.dataPath)))).toBe(false);

    const moved = updateCompanyDataPath(first.id, nextBasePath);
    expect(fs.existsSync(moved.dataPath)).toBe(true);
    rollbackCompanyDataPath(previous);
    expect(readConfig().companies.find(company => company.id === first.id)).toMatchObject(previous);
    expect(fs.existsSync(previous.dataPath)).toBe(true);
    expect(fs.existsSync(moved.dataPath)).toBe(false);
  });

  it('restores config and company files when active deletion is rolled back after a later failure', () => {
    const { first, second } = makeTwoCompanies();
    const before = readConfig();
    failConfigRenameOnce();

    expect(() => stageCompanyDeletion(first.id)).toThrow('config commit failed');
    expect(readConfig()).toEqual(before);
    expect(fs.existsSync(first.dataPath)).toBe(true);

    const staged = stageCompanyDeletion(first.id);
    expect(readConfig().activeCompanyId).toBe(second.id);
    expect(fs.existsSync(first.dataPath)).toBe(false);
    staged.rollback();
    expect(readConfig()).toEqual(before);
    expect(fs.existsSync(first.dataPath)).toBe(true);
  });

  it('removes the deleted company only after deletion is committed', () => {
    const { first, second } = makeTwoCompanies();
    const staged = stageCompanyDeletion(first.id);
    expect(readConfig().companies.map(company => company.id)).toEqual([second.id]);
    staged.commit();
    expect(fs.existsSync(first.dataPath)).toBe(false);
    expect(readConfig().companies.map(company => company.id)).toEqual([second.id]);
  });
});
