import path from 'path';
import os from 'os';
import fs from 'fs-extra';
import fsp from 'node:fs/promises';
import crypto from 'crypto';
import { app } from 'electron';
import log from 'electron-log';
import { getDB, getDBPath } from '../db/database';
import { CURRENT_SCHEMA_VERSION } from '../db/init';
import { AppError, ErrorCode } from './ipcWrapper';
import { writeCompanyMetadata, type CompanyInfo } from './configManager';
import { validateSecureFilePath, validateSecurePath } from '../utils/pathSecurity';
import { getVaultArtifactRelativePaths, getVaultReportRelativePath } from './vaultPaths';

const archiver = require('archiver');
const extractZip = require('extract-zip');
const Database = require('better-sqlite3');

const BACKUP_VERSION = 2;
const MAX_ARCHIVE_BYTES = 1024 * 1024 * 1024;
const MAX_ARCHIVE_ENTRIES = 20_000;
const MAX_CENTRAL_DIRECTORY_BYTES = 64 * 1024 * 1024;
const MAX_FILE_BYTES = 1024 * 1024 * 1024;
const MAX_TOTAL_UNCOMPRESSED_BYTES = 2 * 1024 * 1024 * 1024;
const MAX_COMPRESSION_RATIO = 1_000;
const ALLOWED_ROOT_ENTRIES = new Set([
  'manifest.json',
  'compliance-vault.db',
  '.compliance-vault',
  'originals',
  'evidence',
  'vault',
]);
const ASSET_ROOTS = ['originals', 'evidence', 'vault'];

function isSensitiveSetting(key: string): boolean {
  const tokens = key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  return tokens.some(token => [
    'api', 'weather', 'openweathermap', 'token', 'secret', 'password',
    'credential', 'authorization', 'private', 'access',
  ].includes(token));
}

export interface BackupManifestFile {
  path: string;
  size: number;
  sha256: string;
}

export interface BackupManifest {
  type: 'compliance-vault-backup';
  version: number;
  companyId: string | null;
  createdAt: number;
  files: BackupManifestFile[];
  assets: string[];
  legacy?: boolean;
}

export interface BackupCompanyMetadata {
  companyId: string;
  companyName: string;
  industry: string;
  createdAt: number;
}

export interface BackupInspection {
  manifest: BackupManifest;
  companyMetadata?: BackupCompanyMetadata;
  extractedPath?: string;
  hasDatabase: boolean;
  files: BackupManifestFile[];
}

function tempRoot(): string {
  try {
    return app.getPath('temp');
  } catch {
    return os.tmpdir();
  }
}

function ensureAbsolutePath(value: string, kind: string): string {
  try {
    return validateSecurePath(value, { allowRelativePath: false });
  } catch (error: any) {
    throw new AppError(ErrorCode.INVALID_PATH, `${kind}路径无效: ${error.message}`);
  }
}

function normalizeArchivePath(value: string): string {
  if (typeof value !== 'string' || !value || value.includes('\0') || /[\x01-\x1f]/.test(value)) {
    throw new AppError(ErrorCode.BACKUP_INVALID, '备份包含非法路径');
  }
  const normalized = value.replace(/\\/g, '/');
  if (normalized.startsWith('/') || normalized.startsWith('//') || /^[a-z]:/i.test(normalized)
      || normalized.includes(':')) {
    throw new AppError(ErrorCode.BACKUP_INVALID, `备份包含绝对路径或 Windows ADS: ${value}`);
  }
  const trimmed = normalized.endsWith('/') ? normalized.slice(0, -1) : normalized;
  const parts = trimmed.split('/');
  if (!trimmed || parts.some(part => !part || part === '.' || part === '..')) {
    throw new AppError(ErrorCode.BACKUP_INVALID, `备份包含非法相对路径: ${value}`);
  }
  return parts.join('/');
}

function assertInside(root: string, candidate: string): void {
  const relative = path.relative(path.resolve(root), path.resolve(candidate));
  if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new AppError(ErrorCode.BACKUP_INVALID, '备份路径越界');
  }
}

async function removeQuietly(value: string): Promise<void> {
  try { await fs.remove(value); } catch {}
}

async function sha256File(filePath: string): Promise<string> {
  const hash = crypto.createHash('sha256');
  const stream = fs.createReadStream(filePath);
  for await (const chunk of stream) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

async function listFiles(root: string, current = ''): Promise<BackupManifestFile[]> {
  const directory = path.join(root, current);
  const entries = await fs.readdir(directory, { withFileTypes: true });
  const result: BackupManifestFile[] = [];
  for (const entry of entries) {
    const relative = current ? `${current}/${entry.name}` : entry.name;
    const normalized = normalizeArchivePath(relative);
    const absolute = path.join(root, ...normalized.split('/'));
    assertInside(root, absolute);
    const stat = await fs.lstat(absolute);
    if (stat.isSymbolicLink()) {
      throw new AppError(ErrorCode.BACKUP_INVALID, `备份资产不能包含符号链接: ${normalized}`);
    }
    if (stat.isDirectory()) {
      result.push(...await listFiles(root, normalized));
    } else if (stat.isFile()) {
      result.push({ path: normalized, size: stat.size, sha256: await sha256File(absolute) });
    } else {
      throw new AppError(ErrorCode.BACKUP_INVALID, `备份包含不支持的文件类型: ${normalized}`);
    }
  }
  return result;
}

async function assertOrdinaryPath(base: string, relative: string, finalType: 'file' | 'directory'): Promise<boolean> {
  const baseStat = await fs.lstat(base);
  if (!baseStat.isDirectory() || baseStat.isSymbolicLink()) {
    throw new AppError(ErrorCode.BACKUP_INVALID, `备份来源不是普通目录: ${base}`);
  }
  let cursor = base;
  const parts = relative.split(/[\\/]+/);
  for (let index = 0; index < parts.length; index += 1) {
    cursor = path.join(cursor, parts[index]);
    if (!await fs.pathExists(cursor)) return false;
    const stat = await fs.lstat(cursor);
    if (stat.isSymbolicLink()) throw new AppError(ErrorCode.BACKUP_INVALID, `备份不接受符号链接: ${relative}`);
    const isLast = index === parts.length - 1;
    if (!(isLast ? (finalType === 'file' ? stat.isFile() : stat.isDirectory()) : stat.isDirectory())) {
      throw new AppError(ErrorCode.BACKUP_INVALID, `备份路径类型异常: ${relative}`);
    }
  }
  return true;
}

async function readZipDirectory(sourcePath: string): Promise<void> {
  const stat = await fs.stat(sourcePath);
  if (!stat.isFile() || stat.size < 22 || stat.size > MAX_ARCHIVE_BYTES) {
    throw new AppError(ErrorCode.BACKUP_INVALID, '备份 ZIP 大小或类型超出限制');
  }
  const file = await fsp.open(sourcePath, 'r');
  try {
    const tailSize = Math.min(stat.size, 65_557);
    const tail = Buffer.alloc(tailSize);
    const tailOffset = stat.size - tailSize;
    await file.read(tail, 0, tailSize, tailOffset);
    let eocd = -1;
    for (let i = tail.length - 22; i >= 0; i -= 1) {
      if (tail.readUInt32LE(i) === 0x06054b50) {
        const commentSize = tail.readUInt16LE(i + 20);
        if (i + 22 + commentSize === tail.length) { eocd = i; break; }
      }
    }
    if (eocd < 0) throw new AppError(ErrorCode.BACKUP_INVALID, 'ZIP 中央目录缺失或损坏');
    const diskNumber = tail.readUInt16LE(eocd + 4);
    const centralDisk = tail.readUInt16LE(eocd + 6);
    const entriesOnDisk = tail.readUInt16LE(eocd + 8);
    const entryCount = tail.readUInt16LE(eocd + 10);
    const centralSize = tail.readUInt32LE(eocd + 12);
    const centralOffset = tail.readUInt32LE(eocd + 16);
    const eocdAbsolute = tailOffset + eocd;
    if (diskNumber !== 0 || centralDisk !== 0 || entriesOnDisk !== entryCount
        || entryCount === 0xffff || centralSize === 0xffffffff || centralOffset === 0xffffffff) {
      throw new AppError(ErrorCode.BACKUP_INVALID, '多卷或 ZIP64 备份不受支持');
    }
    if (entryCount > MAX_ARCHIVE_ENTRIES || centralSize > MAX_CENTRAL_DIRECTORY_BYTES
        || centralOffset + centralSize > eocdAbsolute) {
      throw new AppError(ErrorCode.BACKUP_INVALID, 'ZIP 条目数或中央目录大小超出限制');
    }
    const central = Buffer.alloc(centralSize);
    await file.read(central, 0, centralSize, centralOffset);
    const names = new Set<string>();
    let offset = 0;
    let totalUncompressed = 0;
    for (let index = 0; index < entryCount; index += 1) {
      if (offset + 46 > central.length || central.readUInt32LE(offset) !== 0x02014b50) {
        throw new AppError(ErrorCode.BACKUP_INVALID, 'ZIP 中央目录条目损坏');
      }
      const creator = central.readUInt16LE(offset + 4) >>> 8;
      const flags = central.readUInt16LE(offset + 8);
      const method = central.readUInt16LE(offset + 10);
      const compressedSize = central.readUInt32LE(offset + 20);
      const uncompressedSize = central.readUInt32LE(offset + 24);
      const nameSize = central.readUInt16LE(offset + 28);
      const extraSize = central.readUInt16LE(offset + 30);
      const commentSize = central.readUInt16LE(offset + 32);
      const diskStart = central.readUInt16LE(offset + 34);
      const externalAttributes = central.readUInt32LE(offset + 38);
      const recordSize = 46 + nameSize + extraSize + commentSize;
      if (offset + recordSize > central.length || diskStart !== 0
          || compressedSize === 0xffffffff || uncompressedSize === 0xffffffff) {
        throw new AppError(ErrorCode.BACKUP_INVALID, 'ZIP 条目越界或使用不支持的 ZIP64 字段');
      }
      if (flags & 0x0001) throw new AppError(ErrorCode.BACKUP_INVALID, '加密 ZIP 不受支持');
      if (method !== 0 && method !== 8) throw new AppError(ErrorCode.BACKUP_INVALID, 'ZIP 压缩方式不受支持');
      const rawName = central.subarray(offset + 46, offset + 46 + nameSize);
      let name: string;
      try { name = new TextDecoder('utf-8', { fatal: true }).decode(rawName); }
      catch { throw new AppError(ErrorCode.BACKUP_INVALID, 'ZIP 文件名不是有效 UTF-8'); }
      const isDirectory = name.endsWith('/') || name.endsWith('\\');
      const normalizedName = normalizeArchivePath(name);
      const collisionKey = normalizedName.toLocaleLowerCase('en-US');
      if (names.has(collisionKey)) throw new AppError(ErrorCode.BACKUP_INVALID, `ZIP 包含重名条目: ${normalizedName}`);
      names.add(collisionKey);
      const unixMode = externalAttributes >>> 16;
      if ((externalAttributes & 0x00000400) !== 0) {
        throw new AppError(ErrorCode.BACKUP_INVALID, `ZIP 包含 Windows reparse point: ${normalizedName}`);
      }
      if (creator === 3 && (unixMode & 0o170000) === 0o120000) {
        throw new AppError(ErrorCode.BACKUP_INVALID, `ZIP 包含符号链接: ${normalizedName}`);
      }
      if (creator === 3 && unixMode !== 0 && (unixMode & 0o170000) !== 0
          && (unixMode & 0o170000) !== 0o100000 && (unixMode & 0o170000) !== 0o040000) {
        throw new AppError(ErrorCode.BACKUP_INVALID, `ZIP 包含不支持的文件类型: ${normalizedName}`);
      }
      if (!isDirectory) {
        if (normalizedName === 'manifest.json' && uncompressedSize > 16 * 1024 * 1024) {
          throw new AppError(ErrorCode.BACKUP_INVALID, 'manifest.json 超出大小限制');
        }
        if (normalizedName === '.compliance-vault' && uncompressedSize > 1024 * 1024) {
          throw new AppError(ErrorCode.BACKUP_INVALID, '公司元数据超出大小限制');
        }
        if (uncompressedSize > MAX_FILE_BYTES) throw new AppError(ErrorCode.BACKUP_INVALID, `ZIP 文件过大: ${normalizedName}`);
        totalUncompressed += uncompressedSize;
        if (totalUncompressed > MAX_TOTAL_UNCOMPRESSED_BYTES) throw new AppError(ErrorCode.BACKUP_INVALID, 'ZIP 解压后总大小超出限制');
        if (uncompressedSize > 1024 * 1024 && (compressedSize === 0 || uncompressedSize / compressedSize > MAX_COMPRESSION_RATIO)) {
          throw new AppError(ErrorCode.BACKUP_INVALID, `ZIP 压缩比异常: ${normalizedName}`);
        }
      }
      offset += recordSize;
    }
    if (offset !== central.length) throw new AppError(ErrorCode.BACKUP_INVALID, 'ZIP 中央目录包含未识别数据');
  } finally {
    await file.close();
  }
}

function schemaVersion(db: any): number {
  const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as any[])
    .map(row => row.name);
  if (!tables.includes('settings')) return 0;
  const row = db.prepare("SELECT value FROM settings WHERE key = 'schema_version'").get() as { value?: unknown } | undefined;
  if (!row) return 0;
  const value = Number(row.value);
  if (!Number.isInteger(value) || value < 0) throw new AppError(ErrorCode.BACKUP_INVALID, '备份数据库 schema_version 无效');
  if (value > CURRENT_SCHEMA_VERSION) {
    throw new AppError(ErrorCode.BACKUP_INVALID, `备份数据库 schema_version=${value} 高于当前支持版本 ${CURRENT_SCHEMA_VERSION}`);
  }
  return value;
}

function requiredTables(db: any): void {
  const integrity = db.pragma('integrity_check') as any[];
  if (integrity[0]?.integrity_check !== 'ok') {
    throw new AppError(ErrorCode.BACKUP_INVALID, '备份数据库完整性检查失败');
  }
  const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as any[])
    .map(row => row.name);
  for (const table of ['regulation_files', 'articles', 'settings']) {
    if (!tables.includes(table)) throw new AppError(ErrorCode.BACKUP_INVALID, `备份数据库缺少必需表: ${table}`);
  }
  schemaVersion(db);
}

function removeSensitiveSettings(db: any): void {
  // This helper is only used with extracted or snapshot databases. Deleting a
  // credential and checkpointing a WAL does not clear old bytes from SQLite
  // free pages, so rebuild the staging file before it is archived or restored.
  db.pragma('secure_delete = ON');
  const secretKeys = (db.prepare('SELECT key FROM settings').all() as Array<{ key: string }>)
    .map(row => String(row.key || '')).filter(isSensitiveSetting);
  if (secretKeys.length > 0) {
    const remove = db.prepare('DELETE FROM settings WHERE key = ?');
    db.transaction(() => { for (const key of secretKeys) remove.run(key); })();
  }
  db.pragma('wal_checkpoint(TRUNCATE)');
  db.pragma('journal_mode = DELETE');
  db.exec('VACUUM');
  db.pragma('journal_mode = DELETE');
}

function assertNoSecrets(db: any): void {
  try {
    const rows = db.prepare('SELECT key FROM settings').all() as Array<{ key: string }>;
    if (rows.some(row => isSensitiveSetting(String(row.key || '')))) {
      throw new AppError(ErrorCode.BACKUP_INVALID, '备份数据库包含未清除的密钥设置');
    }
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError(ErrorCode.BACKUP_INVALID, '无法验证备份数据库设置');
  }
}

function assertCompanyIdentity(db: any, expectedCompanyId?: string | null): void {
  if (!expectedCompanyId) return;
  const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as any[])
    .map(row => row.name);
  const legacyNumericOwners = new Set<string>();
  let containsExpectedOwner = false;
  const acceptOwner = (rawId: unknown, source: string) => {
    const id = String(rawId);
    if (id === expectedCompanyId) {
      containsExpectedOwner = true;
      return;
    }
    if (/^\d+$/.test(id)) {
      legacyNumericOwners.add(id);
      return;
    }
    throw new AppError(ErrorCode.RESTORE_CONFLICT, `${source} 中存在其他公司 ID，拒绝恢复`);
  };
  if (tables.includes('companies')) {
    const ids = db.prepare('SELECT id FROM companies').all() as Array<{ id: unknown }>;
    for (const row of ids) acceptOwner(row.id, '备份企业资料');
  }
  for (const table of tables) {
    const escapedTable = String(table).replace(/"/g, '""');
    const columns = db.prepare(`PRAGMA table_info("${escapedTable}")`).all() as Array<{ name: string }>;
    if (!columns.some(column => column.name === 'company_id')) continue;
    const ids = db.prepare(`SELECT DISTINCT company_id AS id FROM "${escapedTable}" WHERE company_id IS NOT NULL`).all() as Array<{ id: unknown }>;
    for (const row of ids) acceptOwner(row.id, `备份表 ${table}`);
  }
  if (legacyNumericOwners.size > 1 || (legacyNumericOwners.size > 0 && containsExpectedOwner)) {
    throw new AppError(ErrorCode.RESTORE_CONFLICT, '备份混有多个或新旧混合的企业 ID，拒绝恢复');
  }
}

async function createSnapshot(root: string, companyId: string | null): Promise<{ directory: string; manifest: BackupManifest }> {
  const snapshot = await fs.mkdtemp(path.join(tempRoot(), 'cv-backup-snapshot-'));
  try {
    const sourceDbPath = path.join(root, 'compliance-vault.db');
    if (!fs.existsSync(sourceDbPath)) throw new AppError(ErrorCode.FILE_NOT_FOUND, '当前企业数据库不存在');

    const currentDb = getDB();
    const rawDbPath = path.join(snapshot, 'compliance-vault.raw.db');
    if (typeof currentDb.backup !== 'function') throw new AppError(ErrorCode.BACKUP_INVALID, '当前 SQLite 驱动不支持一致性备份');
    await currentDb.backup(rawDbPath);

    const sanitizedDbPath = path.join(snapshot, 'compliance-vault.db');
    const sanitizedDb = new Database(rawDbPath);
    try {
      requiredTables(sanitizedDb);
      removeSensitiveSettings(sanitizedDb);
    } finally {
      sanitizedDb.close();
    }
    await fs.move(rawDbPath, sanitizedDbPath, { overwrite: true });
    const verifyDb = new Database(sanitizedDbPath, { readonly: true });
    try {
      requiredTables(verifyDb);
      assertNoSecrets(verifyDb);
      assertCompanyIdentity(verifyDb, companyId);
    } finally {
      verifyDb.close();
    }

    const metadataPath = path.join(root, '.compliance-vault');
    if (fs.existsSync(metadataPath)) {
      const stat = await fs.lstat(metadataPath);
      if (!stat.isFile() || stat.isSymbolicLink()) throw new AppError(ErrorCode.BACKUP_INVALID, '公司元数据必须是普通文件');
      await fs.copy(metadataPath, path.join(snapshot, '.compliance-vault'), { dereference: false });
    }

    const copiedAssets = new Set<string>();
    for (const assetRoot of ASSET_ROOTS) {
      const source = path.join(root, assetRoot);
      if (!fs.existsSync(source)) continue;
      const stat = await fs.lstat(source);
      if (!stat.isDirectory() || stat.isSymbolicLink()) throw new AppError(ErrorCode.BACKUP_INVALID, `资产根目录无效: ${assetRoot}`);
      await fs.copy(source, path.join(snapshot, assetRoot), { dereference: false, errorOnExist: false, preserveTimestamps: true });
      copiedAssets.add(assetRoot);
    }

    // A configured Vault may live outside this company's data directory and
    // may be shared by several companies. Copy only the exact sync outputs
    // generated from this DB's regulation IDs and this company identity.
    // Unrecognized/legacy files are deliberately neither guessed nor moved.
    if (companyId) {
      const setting = currentDb.prepare('SELECT value FROM settings WHERE key = ?').get('vaultPath') as { value?: unknown } | undefined;
      // 旧版字面值 vault 表示企业本地目录，已由上面的资产目录复制覆盖。
      const configuredVault = typeof setting?.value === 'string' && setting.value.trim() && setting.value !== 'vault'
        ? ensureAbsolutePath(setting.value, 'Vault')
        : '';
      const localVault = path.resolve(path.join(root, 'vault'));
      if (configuredVault && path.resolve(configuredVault) !== localVault) {
        const externalRootExists = await fs.pathExists(configuredVault);
        if (externalRootExists) {
          const externalRootStat = await fs.lstat(configuredVault);
          if (!externalRootStat.isDirectory() || externalRootStat.isSymbolicLink()) {
            throw new AppError(ErrorCode.BACKUP_INVALID, '配置的外部 Vault 必须是普通目录');
          }
        }
        const externalFiles = externalRootExists
          ? currentDb.prepare('SELECT id, regulation_name FROM regulation_files').all() as Array<{ id: string; regulation_name: string }>
          : [];
        const externalReportIds = externalRootExists
          ? currentDb.prepare('SELECT id FROM reports').all() as Array<{ id: string }>
          : [];
        const ownedArtifactPaths = new Set<string>();
        for (const regulation of externalFiles) {
          const artifactPaths = getVaultArtifactRelativePaths(regulation.regulation_name, String(regulation.id), companyId);
          ownedArtifactPaths.add(artifactPaths.regulation);
          ownedArtifactPaths.add(artifactPaths.assessment);
        }
        for (const report of externalReportIds) {
          ownedArtifactPaths.add(getVaultReportRelativePath(String(report.id), companyId));
        }
        let copiedExternal = false;
        for (const relativePath of ownedArtifactPaths) {
          const source = path.join(configuredVault, ...relativePath.split('/'));
          assertInside(configuredVault, source);
          if (!await assertOrdinaryPath(configuredVault, relativePath, 'file')) continue;
          const destination = path.join(snapshot, 'vault', ...relativePath.split('/'));
          assertInside(snapshot, destination);
          const destinationRelative = path.relative(snapshot, destination);
          const destinationParentRelative = path.dirname(destinationRelative);
          if (destinationParentRelative !== '.') {
            const parentExists = await assertOrdinaryPath(snapshot, destinationParentRelative, 'directory');
            if (!parentExists) await fs.ensureDir(path.dirname(destination));
          }
          if (await fs.pathExists(destination)) {
            await assertOrdinaryPath(snapshot, destinationRelative, 'file');
          }
          await fs.ensureDir(path.dirname(destination));
          await fs.copy(source, destination, { dereference: false, preserveTimestamps: true });
          copiedExternal = true;
        }
        if (copiedExternal) copiedAssets.add('vault');
      }
    }

    const files = await listFiles(snapshot);
    if (files.length > MAX_ARCHIVE_ENTRIES) throw new AppError(ErrorCode.BACKUP_INVALID, '备份文件数量超出限制');
    if (files.some(file => file.size > MAX_FILE_BYTES)
        || files.reduce((total, file) => total + file.size, 0) > MAX_TOTAL_UNCOMPRESSED_BYTES) {
      throw new AppError(ErrorCode.BACKUP_INVALID, '备份文件大小超出限制');
    }
    const manifest: BackupManifest = {
      type: 'compliance-vault-backup',
      version: BACKUP_VERSION,
      companyId,
      createdAt: Date.now(),
      files,
      assets: [...copiedAssets],
    };
    await fs.writeJson(path.join(snapshot, 'manifest.json'), manifest, { spaces: 2 });
    return { directory: snapshot, manifest };
  } catch (error) {
    await removeQuietly(snapshot);
    throw error;
  }
}

function archiveDirectory(directory: string, outputPath: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const output = fs.createWriteStream(outputPath);
    const archive = archiver('zip', { zlib: { level: 9 } });
    let settled = false;
    const fail = (error: any) => {
      if (settled) return;
      settled = true;
      reject(error);
    };
    output.on('close', () => {
      if (!settled) { settled = true; resolve(); }
    });
    output.on('error', fail);
    archive.on('error', fail);
    archive.pipe(output);
    archive.directory(directory, false);
    archive.finalize().catch(fail);
  });
}

export async function createBackupArchive(outputPath: string, companyId: string | null = null): Promise<BackupManifest> {
  const output = ensureAbsolutePath(outputPath, '备份输出');
  const root = ensureAbsolutePath(getDBPath(), '企业数据');
  await fs.ensureDir(path.dirname(output));
  if (await fs.pathExists(output)) {
    const outputStat = await fs.lstat(output);
    if (!outputStat.isFile() || outputStat.isSymbolicLink()) {
      throw new AppError(ErrorCode.INVALID_PATH, '备份输出目标必须是普通文件');
    }
  }
  const temporaryOutput = path.join(
    path.dirname(output),
    `.${path.basename(output)}.cv-${crypto.randomUUID()}.tmp`,
  );
  const snapshot = await createSnapshot(root, companyId);
  try {
    await archiveDirectory(snapshot.directory, temporaryOutput);
    // Same-directory rename installs only a completed ZIP and replaces an
    // existing regular file atomically on supported desktop filesystems.
    await fs.rename(temporaryOutput, output);
    return snapshot.manifest;
  } finally {
    await removeQuietly(snapshot.directory);
    await removeQuietly(temporaryOutput);
  }
}

function readCompanyMetadata(directory: string): BackupCompanyMetadata | undefined {
  const metadataPath = path.join(directory, '.compliance-vault');
  if (!fs.existsSync(metadataPath)) return undefined;
  const stat = fs.lstatSync(metadataPath);
  if (!stat.isFile() || stat.isSymbolicLink()) throw new AppError(ErrorCode.BACKUP_INVALID, '公司元数据不是普通文件');
  let raw: any;
  try { raw = fs.readJsonSync(metadataPath); }
  catch { throw new AppError(ErrorCode.BACKUP_INVALID, '公司元数据无法解析'); }
  if (!raw || typeof raw.companyId !== 'string' || !raw.companyId.trim()
      || typeof raw.companyName !== 'string' || !raw.companyName.trim()) {
    throw new AppError(ErrorCode.BACKUP_INVALID, '公司元数据缺少有效 ID 或名称');
  }
  return {
    companyId: raw.companyId,
    companyName: raw.companyName,
    industry: typeof raw.industry === 'string' ? raw.industry : '',
    createdAt: Number.isFinite(raw.createdAt) ? raw.createdAt : Date.now(),
  };
}

async function verifyExtractedPayload(extracted: string): Promise<BackupInspection> {
  const rootEntries = await fs.readdir(extracted, { withFileTypes: true });
  for (const entry of rootEntries) {
    if (!ALLOWED_ROOT_ENTRIES.has(entry.name)) throw new AppError(ErrorCode.BACKUP_INVALID, `备份包含不允许的顶层路径: ${entry.name}`);
    if (entry.isSymbolicLink()) throw new AppError(ErrorCode.BACKUP_INVALID, '备份不能包含符号链接');
    if (!entry.isFile() && !entry.isDirectory()) throw new AppError(ErrorCode.BACKUP_INVALID, '备份包含不支持的文件类型');
  }
  const dbPath = path.join(extracted, 'compliance-vault.db');
  if (!fs.existsSync(dbPath)) throw new AppError(ErrorCode.BACKUP_INVALID, '备份缺少 compliance-vault.db');
  const dbStat = await fs.lstat(dbPath);
  if (!dbStat.isFile() || dbStat.isSymbolicLink()) throw new AppError(ErrorCode.BACKUP_INVALID, '备份数据库必须是普通文件');

  const metadata = readCompanyMetadata(extracted);
  const manifestPath = path.join(extracted, 'manifest.json');
  if (!fs.existsSync(manifestPath)) {
    // Legacy exports predate credential scrubbing. Sanitize the extracted
    // staging copy before it can be inspected or restored.
    const legacyDb = new Database(dbPath);
    try {
      requiredTables(legacyDb);
      removeSensitiveSettings(legacyDb);
    } finally {
      legacyDb.close();
    }
  }

  const db = new Database(dbPath, { readonly: true });
  try {
    requiredTables(db);
    assertNoSecrets(db);
  } finally {
    db.close();
  }

  let manifest: BackupManifest;
  if (fs.existsSync(manifestPath)) {
    const manifestStat = await fs.lstat(manifestPath);
    if (!manifestStat.isFile() || manifestStat.isSymbolicLink()) throw new AppError(ErrorCode.BACKUP_INVALID, 'manifest.json 必须是普通文件');
    try { manifest = await fs.readJson(manifestPath); }
    catch { throw new AppError(ErrorCode.BACKUP_INVALID, '备份 manifest.json 无法解析'); }
    if (!manifest || manifest.type !== 'compliance-vault-backup' || !Number.isInteger(manifest.version)
        || manifest.version < 1 || manifest.version > BACKUP_VERSION || !Array.isArray(manifest.files)
        || manifest.files.length > MAX_ARCHIVE_ENTRIES || !Array.isArray(manifest.assets)
        || !Number.isSafeInteger(manifest.createdAt) || manifest.createdAt < 0
        || !(manifest.companyId === null || typeof manifest.companyId === 'string')) {
      throw new AppError(ErrorCode.BACKUP_INVALID, '备份 manifest 版本或结构无效');
    }
    if (manifest.companyId && metadata && manifest.companyId !== metadata.companyId) {
      throw new AppError(ErrorCode.BACKUP_INVALID, 'manifest 与公司元数据的 ID 不一致');
    }
    if (manifest.assets.some(asset => !ASSET_ROOTS.includes(asset)) || new Set(manifest.assets).size !== manifest.assets.length) {
      throw new AppError(ErrorCode.BACKUP_INVALID, 'manifest 中的资产目录无效');
    }
  } else {
    // Older ZIPs had no manifest. They still pass ZIP path, size, symlink,
    // schema, secret and database-integrity validation above.
    manifest = {
      type: 'compliance-vault-backup',
      version: 1,
      companyId: metadata?.companyId || null,
      createdAt: 0,
      files: [],
      assets: ASSET_ROOTS.filter(asset => fs.existsSync(path.join(extracted, asset))),
      legacy: true,
    };
  }

  const actualFiles = await listFiles(extracted);
  if (actualFiles.length > MAX_ARCHIVE_ENTRIES) throw new AppError(ErrorCode.BACKUP_INVALID, '备份文件数量超出限制');
  const totalBytes = actualFiles.reduce((sum, file) => sum + file.size, 0);
  if (totalBytes > MAX_TOTAL_UNCOMPRESSED_BYTES) throw new AppError(ErrorCode.BACKUP_INVALID, '备份解压后总大小超出限制');
  if (!manifest.legacy) {
    const expected = new Map<string, BackupManifestFile>();
    for (const file of manifest.files) {
      const normalized = normalizeArchivePath(file.path);
      if (expected.has(normalized) || normalized === 'manifest.json'
          || !Number.isSafeInteger(file.size) || file.size < 0
          || !/^[a-f0-9]{64}$/i.test(file.sha256)) {
        throw new AppError(ErrorCode.BACKUP_INVALID, `manifest 文件记录无效: ${normalized}`);
      }
      expected.set(normalized, file);
    }
    const actualWithoutManifest = actualFiles.filter(file => file.path !== 'manifest.json');
    if (expected.size !== actualWithoutManifest.length) throw new AppError(ErrorCode.BACKUP_INVALID, 'manifest 文件清单数量不匹配');
    for (const file of actualWithoutManifest) {
      const declared = expected.get(file.path);
      if (!declared || declared.size !== file.size || declared.sha256.toLowerCase() !== file.sha256.toLowerCase()) {
        throw new AppError(ErrorCode.BACKUP_INVALID, `备份文件哈希或大小校验失败: ${file.path}`);
      }
    }
  }
  return { manifest, companyMetadata: metadata, extractedPath: extracted, hasDatabase: true, files: actualFiles };
}

async function extractAndVerify(archivePath: string): Promise<{ directory: string; inspection: BackupInspection }> {
  const source = validateSecureFilePath(archivePath, { checkExists: true });
  await readZipDirectory(source);
  const directory = await fs.mkdtemp(path.join(tempRoot(), 'cv-backup-import-'));
  try {
    await extractZip(source, { dir: directory });
    const inspection = await verifyExtractedPayload(directory);
    return { directory, inspection };
  } catch (error) {
    await removeQuietly(directory);
    throw error;
  }
}

export async function inspectBackupArchive(archivePath: string): Promise<BackupInspection> {
  const prepared = await extractAndVerify(archivePath);
  try {
    return { ...prepared.inspection, extractedPath: undefined };
  } finally {
    await removeQuietly(prepared.directory);
  }
}

function rewriteRestoredSettings(dbPath: string, targetRoot: string): void {
  const db = new Database(dbPath);
  try {
    requiredTables(db);
    // The restored DB is still staged and has not been made active. Scrub
    // deleted credential cells from historical archives before it is opened
    // as the company's live database.
    db.pragma('secure_delete = ON');
    db.transaction(() => {
      const rows = db.prepare('SELECT key, value FROM settings').all() as Array<{ key: string; value: string }>;
      const remove = db.prepare('DELETE FROM settings WHERE key = ?');
      const update = db.prepare('UPDATE settings SET value = ? WHERE key = ?');
      for (const row of rows) {
        const key = String(row.key || '');
        if (isSensitiveSetting(key)) {
          remove.run(key);
        } else if (key === 'vaultPath') {
          update.run(path.join(targetRoot, 'vault'), key);
        } else if (/path|directory|dir/i.test(key) && typeof row.value === 'string' && path.isAbsolute(row.value)) {
          update.run('', key);
        }
      }
      db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)')
        .run('vaultPath', path.join(targetRoot, 'vault'));
    })();
    db.pragma('wal_checkpoint(TRUNCATE)');
    db.pragma('journal_mode = DELETE');
    db.exec('VACUUM');
    db.pragma('journal_mode = DELETE');
    requiredTables(db);
    assertNoSecrets(db);
  } finally {
    db.close();
  }
}

export interface RestoreBackupOptions {
  expectedCompanyId?: string | null;
  targetCompany?: Pick<CompanyInfo, 'id' | 'name' | 'industry' | 'createdAt'>;
  validateRestored?: () => Promise<void> | void;
  onRollback?: () => Promise<void> | void;
}

export async function restoreBackupArchive(
  archivePath: string,
  targetRoot: string,
  options: RestoreBackupOptions = {},
): Promise<BackupManifest> {
  const target = ensureAbsolutePath(targetRoot, '恢复目标');
  if (path.dirname(target) === target) throw new AppError(ErrorCode.INVALID_PATH, '不能将备份恢复到磁盘根目录');
  const prepared = await extractAndVerify(archivePath);
  const { inspection } = prepared;
  try {
    const backupCompanyId = inspection.manifest.companyId || inspection.companyMetadata?.companyId || null;
    if (inspection.manifest.companyId && inspection.companyMetadata
        && inspection.manifest.companyId !== inspection.companyMetadata.companyId) {
      throw new AppError(ErrorCode.BACKUP_INVALID, '备份 manifest 与公司元数据不一致');
    }
    if (options.expectedCompanyId && backupCompanyId && options.expectedCompanyId !== backupCompanyId) {
      throw new AppError(ErrorCode.RESTORE_CONFLICT, '备份所属公司 ID 与目标公司不一致，拒绝覆盖');
    }
    if (options.targetCompany && backupCompanyId && options.targetCompany.id !== backupCompanyId) {
      throw new AppError(ErrorCode.RESTORE_CONFLICT, '目标公司 ID 与备份公司 ID 不一致');
    }
    const database = new Database(path.join(prepared.directory, 'compliance-vault.db'), { readonly: true });
    try {
      requiredTables(database);
      assertNoSecrets(database);
      assertCompanyIdentity(database, options.expectedCompanyId || options.targetCompany?.id || backupCompanyId);
    } finally {
      database.close();
    }

    const oldRoot = `${target}.restore-old-${crypto.randomUUID()}`;
    let movedOld = false;
    let movedNew = false;
    try {
      if (fs.existsSync(target)) {
        const targetStat = await fs.lstat(target);
        if (!targetStat.isDirectory() || targetStat.isSymbolicLink()) throw new AppError(ErrorCode.RESTORE_CONFLICT, '恢复目标必须是普通目录');
        await fs.move(target, oldRoot);
        movedOld = true;
      }
      await fs.move(prepared.directory, target);
      movedNew = true;
      rewriteRestoredSettings(path.join(target, 'compliance-vault.db'), target);
      await fs.ensureDir(path.join(target, 'vault'));
      if (options.targetCompany) writeCompanyMetadata(target, options.targetCompany);
      else if (inspection.companyMetadata) {
        writeCompanyMetadata(target, {
          id: inspection.companyMetadata.companyId,
          name: inspection.companyMetadata.companyName,
          industry: inspection.companyMetadata.industry,
          createdAt: inspection.companyMetadata.createdAt,
        });
      }
      await options.validateRestored?.();
      if (movedOld) {
        try {
          await fs.remove(oldRoot);
        } catch (cleanupError) {
          // The new database has passed validation. A cleanup error must not
          // roll back against a partially removed old tree; keep its remainder
          // at the reported path for recovery.
          log.warn(`恢复已完成，但旧数据目录清理失败，保留在 ${oldRoot}:`, cleanupError);
        }
      }
      return inspection.manifest;
    } catch (error) {
      const rollbackErrors: unknown[] = [];
      try { await options.onRollback?.(); } catch (rollbackError) { rollbackErrors.push(rollbackError); }
      let failedRoot: string | undefined;
      if (movedNew && fs.existsSync(target)) {
        failedRoot = `${target}.restore-failed-${crypto.randomUUID()}`;
        try { await fs.move(target, failedRoot); }
        catch (rollbackError) { rollbackErrors.push(rollbackError); failedRoot = undefined; }
      }
      if (movedOld && fs.existsSync(oldRoot) && !fs.existsSync(target)) {
        try { await fs.move(oldRoot, target); movedOld = false; }
        catch (rollbackError) { rollbackErrors.push(rollbackError); }
      }
      if (failedRoot && fs.existsSync(target)) await removeQuietly(failedRoot);
      if (rollbackErrors.length > 0) {
        throw new AppError(ErrorCode.BACKUP_INVALID,
          `恢复失败且自动回滚未能全部完成；原数据位置：${oldRoot}`,
          {
            cause: error instanceof Error ? error.message : String(error),
            rollbackErrors: rollbackErrors.map(item => item instanceof Error ? item.message : String(item)),
          });
      }
      throw error;
    }
  } finally {
    await removeQuietly(prepared.directory);
  }
}
