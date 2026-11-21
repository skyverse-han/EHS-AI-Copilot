import { app } from 'electron';
import path from 'path';
import fs from 'fs-extra';
import log from 'electron-log';
import crypto from 'crypto';
import { DiscoveredCompany } from '../types';
import { validateSecurePath } from '../utils/pathSecurity';

// ===== Data types =====
export interface CompanyInfo {
  id: string;
  name: string;
  industry: string;
  contactPerson: string;
  contactEmail: string;
  basePath: string;     // 用户选择的根目录（绝对路径）
  dataPath: string;     // 公司数据目录（绝对路径：basePath/companyFolder）
  createdAt: number;
  lastAccessedAt: number;
}

export interface CompaniesConfig {
  version: number;
  activeCompanyId: string | null;
  companies: CompanyInfo[];
  recentPaths: string[];
}

// ===== Paths =====
function getConfigPath(): string {
  return path.join(app.getPath('userData'), 'companies.json');
}

// Generate a safe English folder name from Chinese company name
function toEnglishFolderName(name: string): string {
  // Simple transliteration map for common characters
  const map: Record<string, string> = {
    '科技': 'tech', '信息': 'info', '网络': 'net', '数据': 'data',
    '安全': 'security', '智能': 'smart', '数字': 'digital', '云': 'cloud',
    '软件': 'software', '电子': 'electronics', '通信': 'telecom',
    '能源': 'energy', '金融': 'finance', '医疗': 'medical', '教育': 'education',
    '制造': 'manufacturing', '物流': 'logistics', '建筑': 'construction',
  };

  let folderName = name.trim();

  // Replace known Chinese words with English
  for (const [zh, en] of Object.entries(map)) {
    folderName = folderName.replace(new RegExp(zh, 'g'), en);
  }

  // Remove remaining Chinese characters and special chars, keep alphanumeric
  folderName = folderName
    .replace(/[一-鿿]/g, '') // remove remaining Chinese
    .replace(/[^a-zA-Z0-9\-_]/g, '-') // replace special chars with dash
    .replace(/-+/g, '-') // collapse multiple dashes
    .replace(/^-|-$/g, '') // trim dashes
    .toLowerCase();

  // If empty after cleaning, use a fallback
  if (!folderName) {
    folderName = `company-${Date.now().toString(36)}`;
  }

  return folderName;
}

// ===== Atomic read/write =====
export function readConfig(): CompaniesConfig {
  const configPath = getConfigPath();
  const defaults: CompaniesConfig = { version: 1, activeCompanyId: null, companies: [], recentPaths: [] };

  try {
    if (!fs.existsSync(configPath)) {
      fs.ensureDirSync(path.dirname(configPath));
      fs.writeJsonSync(configPath, defaults, { spaces: 2 });
      return defaults;
    }
    const raw = fs.readJsonSync(configPath);
    return {
      version: typeof raw.version === 'number' ? raw.version : 1,
      activeCompanyId: raw.activeCompanyId || null,
      companies: Array.isArray(raw.companies) ? raw.companies.map((c: any) => ({
        ...c,
        lastAccessedAt: c.lastAccessedAt ?? c.createdAt ?? 0,
      })) : [],
      recentPaths: Array.isArray(raw.recentPaths) ? raw.recentPaths : [],
    };
  } catch (err) {
    log.error('读取公司配置失败，降级为默认配置:', err);
    return defaults;
  }
}

export function writeConfig(config: CompaniesConfig): void {
  const configPath = getConfigPath();
  const tmpPath = configPath + '.' + crypto.randomUUID() + '.tmp';
  try {
    fs.ensureDirSync(path.dirname(configPath));
    fs.writeJsonSync(tmpPath, config, { spaces: 2 });
    fs.renameSync(tmpPath, configPath);
  } catch (err) {
    log.error('写入公司配置失败:', err);
    try { fs.removeSync(tmpPath); } catch {}
    throw err;
  }
}

// ===== Public API =====
export function getActiveCompany(): CompanyInfo | null {
  const config = readConfig();
  if (!config.activeCompanyId) return null;
  return config.companies.find(c => c.id === config.activeCompanyId) || null;
}

export function getActiveCompanyDataPath(): string | null {
  const company = getActiveCompany();
  return company ? company.dataPath : null;
}

export function createCompany(info: {
  name: string;
  industry?: string;
  contactPerson?: string;
  contactEmail?: string;
  basePath?: string;  // 用户选择的根目录
}): CompanyInfo {
  const config = readConfig();

  // Duplicate name check
  if (config.companies.some(c => c.name === info.name)) {
    throw new Error(`公司名称「${info.name}」已存在，请使用不同的名称`);
  }

  // Determine base path (default to userData if not specified)
  let basePath = info.basePath || path.join(app.getPath('userData'), 'companies');

  // 使用统一的路径安全验证工具
  basePath = validateSecurePath(basePath);

  // Generate folder name from company name
  let folderName = toEnglishFolderName(info.name);

  // Ensure folder name is unique among existing companies
  const existingFolders = new Set(config.companies.map(c => path.basename(c.dataPath).toLowerCase()));
  let suffix = 0;
  while (existingFolders.has(folderName.toLowerCase()) || fs.existsSync(path.join(basePath, folderName))) {
    suffix += 1;
    folderName = `${toEnglishFolderName(info.name)}-${crypto.randomUUID().slice(0, 8)}`;
    if (suffix > 4) throw new Error('无法生成不冲突的企业数据目录');
  }

  const dataPath = path.join(basePath, folderName);
  const id = `company-${Date.now()}-${crypto.randomUUID().slice(0, 8)}`;

  const company: CompanyInfo = {
    id,
    name: info.name,
    industry: info.industry || '',
    contactPerson: info.contactPerson || '',
    contactEmail: info.contactEmail || '',
    basePath,
    dataPath,
    createdAt: Date.now(),
    lastAccessedAt: Date.now(),
  };

  // Create company data directory + vault subdirectory
  try {
    fs.ensureDirSync(path.join(dataPath, 'vault'));
    const metadata = {
      version: 1,
      companyId: id,
      companyName: info.name,
      industry: info.industry || '',
      createdAt: company.createdAt,
      schemaVersion: 1,
    };
    fs.writeJsonSync(path.join(dataPath, '.compliance-vault'), metadata, { spaces: 2 });
  } catch (err: any) {
    throw new Error(`无法创建数据目录「${dataPath}」：${err.message}。请检查路径权限。`);
  }

  config.companies.push(company);
  if (!config.activeCompanyId) {
    config.activeCompanyId = id;
  }
  try {
    writeConfig(config);
  } catch (error) {
    // Do not leave an unreferenced company directory after a config write
    // failure. The directory was created solely by this operation.
    try { fs.removeSync(dataPath); } catch (cleanupError) {
      log.error(`公司创建回滚失败: ${dataPath}`, cleanupError);
    }
    throw error;
  }

  log.info(`公司创建成功: ${company.name} → ${company.dataPath}`);
  return company;
}

export function switchCompany(id: string): CompanyInfo {
  const config = readConfig();
  const company = config.companies.find(c => c.id === id);
  if (!company) throw new Error(`公司 ${id} 不存在`);

  config.activeCompanyId = id;
  company.lastAccessedAt = Date.now();
  config.recentPaths = [company.basePath, ...config.recentPaths.filter(p => p !== company.basePath)].slice(0, 5);
  writeConfig(config);
  log.info(`切换到公司: ${company.name}`);
  return company;
}

export function updateCompanyDataPath(id: string, newBasePath: string): CompanyInfo {
  const config = readConfig();
  const idx = config.companies.findIndex(c => c.id === id);
  if (idx === -1) throw new Error(`公司 ${id} 不存在`);

  const company = config.companies[idx];
  const oldDataPath = company.dataPath;

  // 使用统一的路径安全验证工具
  newBasePath = validateSecurePath(newBasePath);

  // 生成新的数据路径
  const folderName = path.basename(oldDataPath);
  const newDataPath = path.join(newBasePath, folderName);

  // 检查新路径是否与旧路径相同
  if (path.resolve(oldDataPath) === path.resolve(newDataPath)) {
    throw new Error('新路径与当前路径相同，无需修改');
  }

  // 检查新路径是否已存在
  if (fs.existsSync(newDataPath)) {
    throw new Error(`目标路径「${newDataPath}」已存在，请选择其他路径`);
  }

  // 确保新基础路径存在
  try {
    fs.ensureDirSync(newBasePath);
  } catch (err: any) {
    throw new Error(`无法创建目标目录「${newBasePath}」：${err.message}。请检查路径权限。`);
  }

  // 移动数据目录
  try {
    fs.moveSync(oldDataPath, newDataPath);
    log.info(`数据目录已移动: ${oldDataPath} → ${newDataPath}`);
  } catch (err: any) {
    throw new Error(`移动数据目录失败：${err.message}。请检查文件是否被占用。`);
  }

  // 更新配置；配置失败时把已移动的目录移回原位。
  company.basePath = newBasePath;
  company.dataPath = newDataPath;
  config.companies[idx] = company;
  try {
    writeConfig(config);
  } catch (error) {
    try {
      fs.moveSync(newDataPath, oldDataPath);
    } catch (rollbackError) {
      log.error(`公司数据路径回滚失败: ${newDataPath} → ${oldDataPath}`, rollbackError);
    }
    throw error;
  }

  log.info(`公司数据路径已更新: ${company.name} → ${newDataPath}`);
  return company;
}

/** Restore the active company's previous path after a later DB-open failure. */
export function rollbackCompanyDataPath(previousCompany: CompanyInfo): void {
  const config = readConfig();
  const index = config.companies.findIndex(company => company.id === previousCompany.id);
  if (index < 0) throw new Error(`公司 ${previousCompany.id} 已不存在，无法回滚数据路径`);
  const current = config.companies[index];
  const currentPath = path.resolve(current.dataPath);
  const previousPath = path.resolve(previousCompany.dataPath);
  if (currentPath === previousPath) {
    config.companies[index] = { ...previousCompany };
    config.activeCompanyId = previousCompany.id;
    writeConfig(config);
    return;
  }
  if (fs.existsSync(previousPath)) throw new Error(`原公司数据目录已被占用，无法回滚: ${previousPath}`);
  let moved = false;
  try {
    if (fs.existsSync(currentPath)) {
      fs.moveSync(currentPath, previousPath);
      moved = true;
    }
    config.companies[index] = { ...previousCompany };
    config.activeCompanyId = previousCompany.id;
    writeConfig(config);
  } catch (error) {
    if (moved && fs.existsSync(previousPath) && !fs.existsSync(currentPath)) {
      try { fs.moveSync(previousPath, currentPath); } catch (rollbackError) {
        log.error(`公司数据路径二次回滚失败: ${previousPath} → ${currentPath}`, rollbackError);
      }
    }
    throw error;
  }
}

export interface CompanyDeleteStage {
  company: CompanyInfo;
  nextActiveId: string | null;
  commit(): void;
  rollback(): void;
}

/** Move the company data aside and update config while preserving a rollback
 * copy until the caller has opened the replacement active database. */
export function stageCompanyDeletion(id: string): CompanyDeleteStage {
  const config = readConfig();
  const idx = config.companies.findIndex(c => c.id === id);
  if (idx === -1) throw new Error(`公司 ${id} 不存在`);

  const company = config.companies[idx];
  const dataPath = company.dataPath;

  const nextActiveId = config.activeCompanyId === id
    ? (config.companies.find(c => c.id !== id)?.id || null)
    : config.activeCompanyId;
  const previousConfig = JSON.parse(JSON.stringify(config));
  config.companies.splice(idx, 1);
  if (config.activeCompanyId === id) {
    config.activeCompanyId = nextActiveId;
  }

  // Rename first, write config second, and remove the tombstone last. This
  // keeps config and disk recoverable if either step fails.
  const tombstone = `${dataPath}.deleting-${crypto.randomUUID()}`;
  let moved = false;
  try {
    if (fs.existsSync(dataPath)) {
      fs.moveSync(dataPath, tombstone);
      moved = true;
    }
    writeConfig(config);
  } catch (error) {
    try { writeConfig(previousConfig); } catch {}
    if (moved) {
      try { fs.moveSync(tombstone, dataPath); } catch (rollbackError) {
        log.error(`删除公司回滚失败: ${tombstone} → ${dataPath}`, rollbackError);
      }
    }
    throw error;
  }
  let completed = false;
  return {
    company,
    nextActiveId,
    commit() {
      if (completed) return;
      if (moved && fs.existsSync(tombstone)) fs.removeSync(tombstone);
      completed = true;
      log.info(`公司数据目录已删除: ${dataPath}`);
      log.info(`公司配置已删除: ${company.name} (${id})`);
    },
    rollback() {
      if (completed) return;
      writeConfig(previousConfig);
      if (moved && fs.existsSync(tombstone) && !fs.existsSync(dataPath)) {
        fs.moveSync(tombstone, dataPath);
      }
      completed = true;
    },
  };
}

export function deleteCompany(id: string): void {
  const staged = stageCompanyDeletion(id);
  try {
    staged.commit();
  } catch (error: any) {
    try { staged.rollback(); } catch (rollbackError) {
      log.error(`删除公司回滚失败: ${id}`, rollbackError);
    }
    throw new Error(`删除公司数据失败：${error.message}。原数据已尝试恢复，请检查文件是否被占用。`);
  }
}

export interface VaultMetadata {
  version: number;
  companyId: string;
  companyName: string;
  industry: string;
  createdAt: number;
  schemaVersion: number;
}

function inferMetadataFromDB(dirPath: string, folderName: string, persist = true): VaultMetadata | null {
  const dbPath = path.join(dirPath, 'compliance-vault.db');
  try {
    const Database = require('better-sqlite3');
    const db = new Database(dbPath, { readonly: true });
    try {
      let schemaVersion = 0;
      try {
        const row = db.prepare("SELECT value FROM settings WHERE key = 'schema_version'").get() as any;
        if (row) schemaVersion = parseInt(row.value, 10) || 0;
      } catch {}

      const companyId = `recovered-${crypto.createHash('md5').update(folderName).digest('hex').slice(0, 12)}`;
      const companyName = folderName.replace(/[-_]/g, ' ').replace(/\b\w/g, c => c.toUpperCase());

      const metadata: VaultMetadata = {
        version: 1,
        companyId,
        companyName,
        industry: '',
        createdAt: 0,
        schemaVersion,
      };

      if (persist) fs.writeJsonSync(path.join(dirPath, '.compliance-vault'), metadata, { spaces: 2 });
      return metadata;
    } finally {
      db.close();
    }
  } catch (err) {
    log.error(`无法从数据库推断元数据: ${dirPath}`, err);
    return null;
  }
}

export function scanForCompanyData(scanPath?: string): DiscoveredCompany[] {
  const targetPath = scanPath || path.join(app.getPath('userData'), 'companies');
  const results: DiscoveredCompany[] = [];

  if (!fs.existsSync(targetPath)) return results;

  const entries = fs.readdirSync(targetPath, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const dirPath = path.join(targetPath, entry.name);
    const dbPath = path.join(dirPath, 'compliance-vault.db');
    const metaPath = path.join(dirPath, '.compliance-vault');

    if (!fs.existsSync(dbPath)) continue;

    let metadata: VaultMetadata | null = null;
    if (fs.existsSync(metaPath)) {
      try {
        metadata = fs.readJsonSync(metaPath);
      } catch {}
    }

    if (!metadata) {
      metadata = inferMetadataFromDB(dirPath, entry.name);
    }

    if (metadata) {
      results.push({
        dataPath: dirPath,
        companyName: metadata.companyName,
        companyId: metadata.companyId,
        industry: metadata.industry,
        createdAt: metadata.createdAt,
        schemaVersion: metadata.schemaVersion,
        source: 'scan',
      });
    }
  }

  return results;
}

export interface ValidationResult {
  valid: boolean;
  error?: string;
  metadata?: VaultMetadata;
  hasMultipleCompanies?: boolean;
  subCompanies?: DiscoveredCompany[];
}

export function validateCompanyData(dirPath: string): ValidationResult {
  if (!fs.existsSync(dirPath)) {
    return { valid: false, error: '目录不存在' };
  }

  const dbPath = path.join(dirPath, 'compliance-vault.db');
  const metaPath = path.join(dirPath, '.compliance-vault');

  if (fs.existsSync(dbPath)) {
    const metadata = fs.existsSync(metaPath) ? (() => { try { return fs.readJsonSync(metaPath); } catch { return null; } })() : null;
    const resolvedMetadata = metadata || inferMetadataFromDB(dirPath, path.basename(dirPath));

    try {
      const Database = require('better-sqlite3');
      const db = new Database(dbPath, { readonly: true });
      try {
        const integrity = db.pragma('integrity_check');
        if (integrity[0]?.integrity_check !== 'ok') {
          return { valid: false, error: '数据库文件已损坏', metadata: resolvedMetadata };
        }
        const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as any[]).map(r => r.name);
        const required = ['regulation_files', 'articles', 'settings'];
        for (const t of required) {
          if (!tables.includes(t)) {
            return { valid: false, error: `缺少必需表: ${t}`, metadata: resolvedMetadata };
          }
        }
      } finally {
        db.close();
      }
    } catch (err: any) {
      return { valid: false, error: `数据库读取失败: ${err.message}`, metadata: resolvedMetadata };
    }

    return { valid: true, metadata: resolvedMetadata || undefined };
  }

  const subResults = scanForCompanyData(dirPath);
  if (subResults.length > 0) {
    return { valid: true, hasMultipleCompanies: true, subCompanies: subResults };
  }

  return { valid: false, error: '未在此目录中找到有效的 EHS management system 数据' };
}

export function recoverCompany(dataPath: string): CompanyInfo {
  dataPath = validateSecurePath(dataPath, { checkExists: true });
  const metaPath = path.join(dataPath, '.compliance-vault');
  let metadata: VaultMetadata;

  if (fs.existsSync(metaPath)) {
    const metaStat = fs.lstatSync(metaPath);
    if (!metaStat.isFile() || metaStat.isSymbolicLink()) throw new Error('企业元数据必须是普通文件');
    metadata = fs.readJsonSync(metaPath);
  } else {
    const inferred = inferMetadataFromDB(dataPath, path.basename(dataPath), false);
    if (!inferred) throw new Error('无法从数据目录恢复公司信息');
    metadata = inferred;
  }

  if (typeof metadata.companyId !== 'string' || !metadata.companyId.trim()
      || typeof metadata.companyName !== 'string' || !metadata.companyName.trim()) {
    throw new Error('企业元数据缺少有效的公司 ID 或名称');
  }

  const config = readConfig();
  const exactPath = config.companies.find(c => path.resolve(c.dataPath) === path.resolve(dataPath));

  if (exactPath) {
    if (exactPath.id !== metadata.companyId) {
      throw new Error(`目标目录已登记为公司 ${exactPath.id}，但备份 ID 为 ${metadata.companyId}`);
    }
    const existing = exactPath;
    config.activeCompanyId = existing.id;
    existing.lastAccessedAt = Date.now();
    const previousConfig = readConfig();
    try {
      writeConfig(config);
      if (!fs.existsSync(metaPath)) writeCompanyMetadata(dataPath, existing);
    } catch (error) {
      try { writeConfig(previousConfig); } catch {}
      throw error;
    }
    return existing;
  }

  const idConflict = config.companies.find(c => c.id === metadata.companyId);
  if (idConflict) {
    throw new Error(`公司 ID ${metadata.companyId} 已登记到其他数据目录，拒绝重复注册`);
  }

  const company: CompanyInfo = {
    id: metadata.companyId,
    name: metadata.companyName,
    industry: metadata.industry,
    contactPerson: '',
    contactEmail: '',
    basePath: path.dirname(dataPath),
    dataPath,
    createdAt: metadata.createdAt,
    lastAccessedAt: Date.now(),
  };

  config.companies.push(company);
  config.activeCompanyId = company.id;
  if (!config.recentPaths.includes(path.dirname(dataPath))) {
    config.recentPaths = [path.dirname(dataPath), ...config.recentPaths].slice(0, 5);
  }
  const previousConfig = readConfig();
  try {
    writeConfig(config);
    if (!fs.existsSync(metaPath)) writeCompanyMetadata(dataPath, company);
  } catch (error) {
    try { writeConfig(previousConfig); } catch {}
    throw error;
  }

  log.info(`公司数据已恢复: ${company.name} → ${company.dataPath}`);
  return company;
}

export function ensureMetadataFile(dataPath: string, company: CompanyInfo): void {
  const metaPath = path.join(dataPath, '.compliance-vault');
  if (fs.existsSync(metaPath)) return;
  writeCompanyMetadata(dataPath, { ...company, id: company.id, name: company.name, industry: company.industry });
}

export function writeCompanyMetadata(dataPath: string, company: Pick<CompanyInfo, 'id' | 'name' | 'industry' | 'createdAt'>): void {
  const metaPath = path.join(validateSecurePath(dataPath), '.compliance-vault');
  const tempPath = `${metaPath}.${crypto.randomUUID()}.tmp`;
  const previousPath = `${metaPath}.${crypto.randomUUID()}.previous`;
  let schemaVersion = 0;
  try {
    const Database = require('better-sqlite3');
    const dbPath = path.join(dataPath, 'compliance-vault.db');
    if (fs.existsSync(dbPath)) {
      const db = new Database(dbPath, { readonly: true });
      try {
        const row = db.prepare("SELECT value FROM settings WHERE key = 'schema_version'").get() as any;
        if (row) schemaVersion = parseInt(row.value, 10) || 0;
      } catch {} finally { db.close(); }
    }
  } catch {}
  const metadata: VaultMetadata = {
    version: 1,
    companyId: company.id,
    companyName: company.name,
    industry: company.industry || '',
    createdAt: company.createdAt,
    schemaVersion,
  };
  let movedPrevious = false;
  let installedNew = false;
  try {
    fs.ensureDirSync(dataPath);
    fs.writeJsonSync(tempPath, metadata, { spaces: 2 });
    if (fs.existsSync(metaPath)) {
      const stat = fs.lstatSync(metaPath);
      if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('企业元数据必须是普通文件');
      fs.renameSync(metaPath, previousPath);
      movedPrevious = true;
    }
    fs.renameSync(tempPath, metaPath);
    installedNew = true;
    if (movedPrevious) fs.removeSync(previousPath);
  } catch (error) {
    try { fs.removeSync(tempPath); } catch {}
    if (installedNew) try { fs.removeSync(metaPath); } catch {}
    if (movedPrevious && fs.existsSync(previousPath) && !fs.existsSync(metaPath)) {
      try { fs.renameSync(previousPath, metaPath); } catch (rollbackError) {
        log.error(`企业元数据更新回滚失败: ${previousPath}`, rollbackError);
      }
    }
    throw error;
  }
}
