import fs from 'fs-extra';
import crypto from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ app: { getPath: () => require('node:os').tmpdir() } }));
vi.mock('electron-log', () => ({ default: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } }));

import Database from 'better-sqlite3';
import { closeDB, getDB, getDBPath } from '../db/database';
import { CURRENT_SCHEMA_VERSION, initDatabase, seedCompanyProfile } from '../db/init';
import { createBackupArchive, inspectBackupArchive, restoreBackupArchive } from './backupService';
import { getVaultArtifactRelativePaths, getVaultReportRelativePath } from './vaultPaths';

const COMPANY_ID = 'company-backup-source';
const archiver = require('archiver');

async function makeZip(outputPath: string, entryName: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const output = fs.createWriteStream(outputPath);
    const archive = archiver('zip', { store: true });
    output.on('close', resolve);
    output.on('error', reject);
    archive.on('error', reject);
    archive.pipe(output);
    archive.append(Buffer.from('untrusted'), { name: entryName });
    archive.finalize().catch(reject);
  });
}

async function makeLegacyBackupZip(outputPath: string, dataPath: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const output = fs.createWriteStream(outputPath);
    const archive = archiver('zip', { zlib: { level: 6 } });
    output.on('close', resolve);
    output.on('error', reject);
    archive.on('error', reject);
    archive.pipe(output);
    archive.file(path.join(dataPath, 'compliance-vault.db'), { name: 'compliance-vault.db' });
    archive.file(path.join(dataPath, '.compliance-vault'), { name: '.compliance-vault' });
    archive.file(path.join(dataPath, 'originals', 'source.pdf'), { name: 'originals/source.pdf' });
    archive.file(path.join(dataPath, 'evidence', 'proof.bin'), { name: 'evidence/proof.bin' });
    archive.file(path.join(dataPath, 'vault', 'notes.md'), { name: 'vault/notes.md' });
    archive.finalize().catch(reject);
  });
}

async function makeHistoricalCredentialBackupZip(outputPath: string, databasePath: string, metadataPath: string): Promise<void> {
  const entries = [
    { path: 'compliance-vault.db', source: databasePath },
    { path: '.compliance-vault', source: metadataPath },
  ];
  const files = entries.map(entry => {
    const bytes = fs.readFileSync(entry.source);
    return {
      path: entry.path,
      size: bytes.length,
      sha256: crypto.createHash('sha256').update(bytes).digest('hex'),
    };
  });
  const manifest = {
    type: 'compliance-vault-backup',
    version: 2,
    companyId: COMPANY_ID,
    createdAt: Date.now(),
    files,
    assets: [],
  };
  await new Promise<void>((resolve, reject) => {
    const output = fs.createWriteStream(outputPath);
    const archive = archiver('zip', { zlib: { level: 6 } });
    output.on('close', resolve);
    output.on('error', reject);
    archive.on('error', reject);
    archive.pipe(output);
    for (const entry of entries) archive.file(entry.source, { name: entry.path });
    archive.append(Buffer.from(JSON.stringify(manifest)), { name: 'manifest.json' });
    archive.finalize().catch(reject);
  });
}

describe('backup archive safety and restore', () => {
  let root = '';
  let source = '';
  let archivePath = '';

  beforeEach(() => {
    closeDB();
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'cv-backup-test-'));
    source = path.join(root, 'source');
    archivePath = path.join(root, 'company.zip');
    initDatabase(source);
    seedCompanyProfile({ id: COMPANY_ID, name: '备份测试企业', industry: '测试' });

    getDB().prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run('graphKeywords', '["消防","危化品"]');
    getDB().prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run('apiKey', 'sk-should-not-ship');
    getDB().prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run('openWeatherMapApiKey', 'weather-secret');
    getDB().prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run('apiBaseUrl', 'https://private.example');
    getDB().prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run('weatherCache', 'sensitive weather response');

    for (const folder of ['originals', 'evidence', 'vault']) fs.ensureDirSync(path.join(source, folder));
    fs.writeFileSync(path.join(source, 'originals', 'source.pdf'), Buffer.from('%PDF-source-bytes'));
    fs.writeFileSync(path.join(source, 'evidence', 'proof.bin'), Buffer.from([0, 1, 2, 255]));
    fs.writeFileSync(path.join(source, 'vault', 'notes.md'), 'company vault');
    fs.writeJsonSync(path.join(source, '.compliance-vault'), {
      version: 1, companyId: COMPANY_ID, companyName: '备份测试企业', industry: '测试', createdAt: 10,
    });
  });

  afterEach(() => {
    closeDB();
    if (root) fs.removeSync(root);
  });

  it('backs up a live WAL database and assets, removes credentials, and rewrites the target vault', async () => {
    expect(getDB().pragma('journal_mode')[0].journal_mode).toBe('wal');
    await createBackupArchive(archivePath, COMPANY_ID);
    const inspection = await inspectBackupArchive(archivePath);
    expect(inspection.manifest.companyId).toBe(COMPANY_ID);
    expect(inspection.files.map(file => file.path)).toEqual(expect.arrayContaining([
      'compliance-vault.db', '.compliance-vault', 'originals/source.pdf', 'evidence/proof.bin', 'vault/notes.md',
    ]));

    const target = path.join(root, 'restored');
    fs.ensureDirSync(target);
    fs.writeFileSync(path.join(target, 'previous-data.txt'), 'old target');
    await restoreBackupArchive(archivePath, target, {
      expectedCompanyId: COMPANY_ID,
      targetCompany: { id: COMPANY_ID, name: '备份测试企业', industry: '测试', createdAt: 10 },
    });

    const restored = new Database(path.join(target, 'compliance-vault.db'), { readonly: true });
    try {
      expect(restored.pragma('integrity_check')[0].integrity_check).toBe('ok');
      const rows = restored.prepare('SELECT key, value FROM settings').all() as Array<{ key: string; value: string }>;
      const values = new Map(rows.map(row => [row.key, row.value]));
      expect(values.get('graphKeywords')).toBe('["消防","危化品"]');
      expect(values.has('apiKey')).toBe(false);
      expect(values.has('openWeatherMapApiKey')).toBe(false);
      expect(values.has('apiBaseUrl')).toBe(false);
      expect(values.has('weatherCache')).toBe(false);
      expect(values.get('vaultPath')).toBe(path.join(target, 'vault'));
    } finally {
      restored.close();
    }
    expect(fs.readFileSync(path.join(target, 'originals', 'source.pdf'))).toEqual(Buffer.from('%PDF-source-bytes'));
    expect(fs.readFileSync(path.join(target, 'evidence', 'proof.bin'))).toEqual(Buffer.from([0, 1, 2, 255]));
    expect(fs.readFileSync(path.join(target, 'vault', 'notes.md'), 'utf8')).toBe('company vault');
    expect(fs.existsSync(path.join(target, 'previous-data.txt'))).toBe(false);
    expect(fs.readJsonSync(path.join(target, '.compliance-vault')).companyId).toBe(COMPANY_ID);
  });

  it('treats historical literal vault as company-local assets and preserves restore path rewriting', async () => {
    getDB().prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run('vaultPath', 'vault');
    await createBackupArchive(archivePath, COMPANY_ID);
    const inspection = await inspectBackupArchive(archivePath);
    expect(inspection.files.map(file => file.path)).toContain('vault/notes.md');
    const target = path.join(root, 'legacy-vault-restored');
    await restoreBackupArchive(archivePath, target, {
      expectedCompanyId: COMPANY_ID,
      targetCompany: { id: COMPANY_ID, name: '备份测试企业', industry: '测试', createdAt: 10 },
    });
    expect(fs.readFileSync(path.join(target, 'vault', 'notes.md'), 'utf8')).toBe('company vault');
    const restored = new Database(path.join(target, 'compliance-vault.db'), { readonly: true });
    try {
      expect(restored.prepare("SELECT value FROM settings WHERE key = 'vaultPath'").get())
        .toEqual({ value: path.join(target, 'vault') });
    } finally { restored.close(); }
  });

  it('removes historical credential bytes from archived and restored staging databases while preserving keyword settings', async () => {
    const historicalApiKey = `api-key-before-update-${'A'.repeat(1_200)}`;
    const deletedCredential = `api-token-deleted-${'B'.repeat(1_200)}`;
    getDB().prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run('apiKey', historicalApiKey);
    getDB().prepare('UPDATE settings SET value = ? WHERE key = ?').run('api-key-current-before-delete', 'apiKey');
    getDB().prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run('apiToken', deletedCredential);
    getDB().prepare('DELETE FROM settings WHERE key IN (?, ?)').run('apiKey', 'apiToken');
    getDB().prepare('DELETE FROM settings WHERE key IN (?, ?, ?)')
      .run('openWeatherMapApiKey', 'apiBaseUrl', 'weatherCache');
    getDB().exec('CREATE TABLE backup_residue_fixture (value TEXT)');
    const addFixturePage = getDB().prepare('INSERT INTO backup_residue_fixture (value) VALUES (?)');
    for (let index = 0; index < 80; index += 1) addFixturePage.run('F'.repeat(8_000));
    getDB().exec('DROP TABLE backup_residue_fixture');
    getDB().pragma('wal_checkpoint(TRUNCATE)');

    // A deleted value is allowed to remain in an SQLite freelist page. Seed
    // one free page with the deleted values to make the historical residue
    // deterministic across SQLite builds whose DELETE implementation may
    // zero the original cell opportunistically.
    const sourceDbPath = path.join(getDBPath(), 'compliance-vault.db');
    closeDB();
    const sourceBytes = fs.readFileSync(sourceDbPath);
    const rawPageSize = sourceBytes.readUInt16BE(16);
    const pageSize = rawPageSize === 1 ? 65_536 : rawPageSize;
    let trunkPage = sourceBytes.readUInt32BE(32);
    let freeLeafPage = 0;
    while (trunkPage > 0 && freeLeafPage === 0) {
      const trunkOffset = (trunkPage - 1) * pageSize;
      const leafCount = sourceBytes.readUInt32BE(trunkOffset + 4);
      if (leafCount > 0) freeLeafPage = sourceBytes.readUInt32BE(trunkOffset + 8);
      trunkPage = sourceBytes.readUInt32BE(trunkOffset);
    }
    expect(freeLeafPage).toBeGreaterThan(0);
    const descriptor = fs.openSync(sourceDbPath, 'r+');
    try {
      const firstSecret = Buffer.from(historicalApiKey);
      const secondSecret = Buffer.from(deletedCredential);
      fs.writeSync(descriptor, firstSecret, 0, firstSecret.length, (freeLeafPage - 1) * pageSize + 128);
      fs.writeSync(descriptor, secondSecret, 0, secondSecret.length, (freeLeafPage - 1) * pageSize + 128 + firstSecret.length + 16);
    } finally {
      fs.closeSync(descriptor);
    }
    initDatabase(source);
    expect(getDB().pragma('integrity_check')[0].integrity_check).toBe('ok');

    const historicalDbPath = path.join(root, 'historical-with-free-page-residue.db');
    await getDB().backup(historicalDbPath);
    const historicalDb = new Database(historicalDbPath);
    try { historicalDb.pragma('journal_mode = DELETE'); }
    finally { historicalDb.close(); }
    const historicalBytes = fs.readFileSync(historicalDbPath);
    // Prove this fixture contains old SQLite page bytes before exercising the
    // sanitizers; a SQL-only assertion would not detect this residue.
    expect(historicalBytes.includes(Buffer.from(historicalApiKey))).toBe(true);
    expect(historicalBytes.includes(Buffer.from(deletedCredential))).toBe(true);

    await createBackupArchive(archivePath, COMPANY_ID);
    const extractedArchive = path.join(root, 'archive-raw-check');
    await require('extract-zip')(archivePath, { dir: extractedArchive });
    const archivedDbBytes = fs.readFileSync(path.join(extractedArchive, 'compliance-vault.db'));
    for (const secret of [historicalApiKey, deletedCredential, 'sk-should-not-ship', 'weather-secret']) {
      expect(archivedDbBytes.includes(Buffer.from(secret))).toBe(false);
    }
    const archivedDb = new Database(path.join(extractedArchive, 'compliance-vault.db'), { readonly: true });
    try {
      expect(archivedDb.prepare('SELECT value FROM settings WHERE key = ?').get('graphKeywords'))
        .toEqual({ value: '["消防","危化品"]' });
    } finally {
      archivedDb.close();
    }

    // Construct a valid modern manifest around a historical snapshot whose
    // secrets were deleted logically but still occupy free pages. Restore
    // must VACUUM this staging copy before it becomes the active database.
    const historicalArchive = path.join(root, 'historical-residue.zip');
    await makeHistoricalCredentialBackupZip(
      historicalArchive,
      historicalDbPath,
      path.join(source, '.compliance-vault'),
    );
    const target = path.join(root, 'historical-restored');
    await restoreBackupArchive(historicalArchive, target, {
      expectedCompanyId: COMPANY_ID,
      targetCompany: { id: COMPANY_ID, name: '备份测试企业', industry: '测试', createdAt: 10 },
    });
    const restoredDbPath = path.join(target, 'compliance-vault.db');
    const restoredBytes = fs.readFileSync(restoredDbPath);
    for (const secret of [historicalApiKey, deletedCredential]) {
      expect(restoredBytes.includes(Buffer.from(secret))).toBe(false);
    }
    const restored = new Database(restoredDbPath, { readonly: true });
    try {
      expect(restored.pragma('integrity_check')[0].integrity_check).toBe('ok');
      expect(restored.prepare('SELECT value FROM settings WHERE key = ?').get('graphKeywords'))
        .toEqual({ value: '["消防","危化品"]' });
    } finally {
      restored.close();
    }
  });

  it('restores the original target when post-swap validation fails', async () => {
    await createBackupArchive(archivePath, COMPANY_ID);
    const target = path.join(root, 'rollback-target');
    fs.ensureDirSync(target);
    fs.writeFileSync(path.join(target, 'keep.txt'), 'original target');

    await expect(restoreBackupArchive(archivePath, target, {
      expectedCompanyId: COMPANY_ID,
      targetCompany: { id: COMPANY_ID, name: '备份测试企业', industry: '测试', createdAt: 10 },
      validateRestored: () => { throw new Error('schema initialization failed'); },
    })).rejects.toThrow('schema initialization failed');

    expect(fs.readFileSync(path.join(target, 'keep.txt'), 'utf8')).toBe('original target');
    expect(fs.existsSync(path.join(target, 'compliance-vault.db'))).toBe(false);
    expect(fs.readdirSync(root).filter(name => name.includes('restore-old-'))).toEqual([]);
    expect(fs.readdirSync(root).filter(name => name.includes('restore-failed-'))).toEqual([]);
  });

  it('rejects damaged and traversal ZIP inputs before extracting them', async () => {
    const damaged = path.join(root, 'damaged.zip');
    fs.writeFileSync(damaged, 'not a zip');
    await expect(inspectBackupArchive(damaged)).rejects.toMatchObject({ code: 'BACKUP_INVALID' });

    const traversal = path.join(root, 'traversal.zip');
    await makeZip(traversal, 'xx/evil');
    const bytes = fs.readFileSync(traversal);
    const from = Buffer.from('xx/evil');
    const to = Buffer.from('../evil');
    let offset = 0;
    let replacements = 0;
    while ((offset = bytes.indexOf(from, offset)) >= 0) {
      to.copy(bytes, offset);
      offset += from.length;
      replacements += 1;
    }
    expect(replacements).toBeGreaterThanOrEqual(2);
    fs.writeFileSync(traversal, bytes);
    await expect(inspectBackupArchive(traversal)).rejects.toMatchObject({ code: 'BACKUP_INVALID' });
  });

  it('rejects future schema versions before creating an export', async () => {
    getDB().prepare("UPDATE settings SET value = ? WHERE key = 'schema_version'")
      .run(String(CURRENT_SCHEMA_VERSION + 1));
    await expect(createBackupArchive(archivePath, COMPANY_ID)).rejects.toMatchObject({ code: 'BACKUP_INVALID' });
  });

  it('securely inspects legacy ZIPs by scrubbing their staged credential settings', async () => {
    getDB().pragma('wal_checkpoint(TRUNCATE)');
    const legacyPath = path.join(root, 'legacy.zip');
    await makeLegacyBackupZip(legacyPath, source);
    const inspection = await inspectBackupArchive(legacyPath);

    expect(inspection.manifest.legacy).toBe(true);
    expect(inspection.manifest.companyId).toBe(COMPANY_ID);
    expect(inspection.files.map(file => file.path)).toEqual(expect.arrayContaining([
      'compliance-vault.db', '.compliance-vault', 'originals/source.pdf', 'evidence/proof.bin', 'vault/notes.md',
    ]));
    const target = path.join(root, 'legacy-restored');
    await restoreBackupArchive(legacyPath, target, {
      expectedCompanyId: COMPANY_ID,
      targetCompany: { id: COMPANY_ID, name: '备份测试企业', industry: '测试', createdAt: 10 },
    });
    const restored = new Database(path.join(target, 'compliance-vault.db'), { readonly: true });
    try {
      const keys = (restored.prepare('SELECT key FROM settings').all() as Array<{ key: string }>).map(row => row.key);
      expect(keys).not.toContain('apiKey');
      expect(keys).toContain('graphKeywords');
    } finally {
      restored.close();
    }
  });

  it('backs up only the active company artifacts from a shared external Vault and restores their bytes', async () => {
    const sharedVault = path.join(root, 'shared-vault');
    const otherCompanyId = 'company-backup-other';
    getDB().prepare(`
      INSERT INTO regulation_files (id, file_name, file_type, upload_time, regulation_name)
      VALUES (?, ?, 'pdf', 1, ?)
    `).run('file-owned-by-a', 'a.pdf', '共享法规');
    getDB().prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run('vaultPath', sharedVault);

    const activeArtifacts = getVaultArtifactRelativePaths('共享法规', 'file-owned-by-a', COMPANY_ID);
    const otherArtifacts = getVaultArtifactRelativePaths('共享法规', 'file-owned-by-b', otherCompanyId);
    const activeReportPath = getVaultReportRelativePath('report-same-title-a', COMPANY_ID);
    const otherReportPath = getVaultReportRelativePath('report-same-title-b', otherCompanyId);
    getDB().prepare(`
      INSERT INTO reports (id, regulation_file_id, generated_time, type, title, content)
      VALUES (?, NULL, 1, 'enterprise', ?, ?)
    `).run('report-same-title-a', '同标题企业报告', '甲企业的报告内容');
    const activeBytes = Buffer.from('# Company A artifact\n仅属于 A');
    const otherBytes = Buffer.from('# Company B artifact\n不得进入 A 的备份');
    for (const [relative, bytes] of [
      [activeArtifacts.regulation, activeBytes],
      [activeArtifacts.assessment, Buffer.from('A assessment')],
      [otherArtifacts.regulation, otherBytes],
      [otherArtifacts.assessment, Buffer.from('B assessment')],
      [activeReportPath, Buffer.from('甲企业报告产物')],
      [otherReportPath, Buffer.from('乙企业报告产物，不得进入甲备份')],
      ['regulations/unowned-legacy.md', Buffer.from('cannot attribute to a company')],
    ] as Array<[string, Buffer]>) {
      const target = path.join(sharedVault, ...relative.split('/'));
      fs.ensureDirSync(path.dirname(target));
      fs.writeFileSync(target, bytes);
    }

    await createBackupArchive(archivePath, COMPANY_ID);
    const inspection = await inspectBackupArchive(archivePath);
    const archivePaths = inspection.files.map(file => file.path);
    const activeRegulationPath = `vault/${activeArtifacts.regulation}`;
    const activeAssessmentPath = `vault/${activeArtifacts.assessment}`;
    expect(archivePaths).toContain(activeRegulationPath);
    expect(archivePaths).toContain(activeAssessmentPath);
    expect(archivePaths).not.toContain(`vault/${otherArtifacts.regulation}`);
    expect(archivePaths).not.toContain(`vault/${otherArtifacts.assessment}`);
    expect(archivePaths).toContain(`vault/${activeReportPath}`);
    expect(archivePaths).not.toContain(`vault/${otherReportPath}`);
    expect(archivePaths).not.toContain('vault/regulations/unowned-legacy.md');

    const target = path.join(root, 'external-vault-restore');
    await restoreBackupArchive(archivePath, target, {
      expectedCompanyId: COMPANY_ID,
      targetCompany: { id: COMPANY_ID, name: '备份测试企业', industry: '测试', createdAt: 10 },
    });
    const restoredRegulationPath = path.join(target, 'vault', ...activeArtifacts.regulation.split('/'));
    const restoredAssessmentPath = path.join(target, 'vault', ...activeArtifacts.assessment.split('/'));
    expect(fs.readFileSync(restoredRegulationPath)).toEqual(activeBytes);
    expect(fs.readFileSync(restoredAssessmentPath, 'utf8')).toBe('A assessment');
    expect(fs.readFileSync(path.join(target, 'vault', ...activeReportPath.split('/')))).toEqual(Buffer.from('甲企业报告产物'));
    const declared = inspection.manifest.files.find(file => file.path === activeRegulationPath);
    expect(declared?.sha256).toBe(crypto.createHash('sha256').update(fs.readFileSync(restoredRegulationPath)).digest('hex'));

    const restored = new Database(path.join(target, 'compliance-vault.db'), { readonly: true });
    try {
      expect(restored.prepare('SELECT value FROM settings WHERE key = ?').get('vaultPath'))
        .toEqual({ value: path.join(target, 'vault') });
    } finally {
      restored.close();
    }
  });

  it('keeps an existing backup when atomic installation fails and removes its temporary ZIP', async () => {
    const previousBytes = Buffer.from('previous valid backup remains untouched');
    fs.writeFileSync(archivePath, previousBytes);
    const originalRename = fs.rename.bind(fs);
    const renameSpy = vi.spyOn(fs, 'rename').mockImplementation(async (source, destination) => {
      if (path.resolve(String(destination)) === path.resolve(archivePath)) {
        throw new Error('atomic install failed');
      }
      return originalRename(source, destination);
    });

    await expect(createBackupArchive(archivePath, COMPANY_ID)).rejects.toThrow('atomic install failed');
    expect(fs.readFileSync(archivePath)).toEqual(previousBytes);
    expect(fs.readdirSync(root).filter(name => name.startsWith('.company.zip.cv-'))).toEqual([]);

    renameSpy.mockRestore();
    await createBackupArchive(archivePath, COMPANY_ID);
    await expect(inspectBackupArchive(archivePath)).resolves.toMatchObject({ hasDatabase: true });
    expect(fs.readFileSync(archivePath)).not.toEqual(previousBytes);
  });
});
