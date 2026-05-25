import { app } from 'electron';
import path from 'path';
import fs from 'fs-extra';
import log from 'electron-log';
import crypto from 'crypto';
import { DiscoveredCompany } from '../types';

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

interface CompaniesConfig {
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

  // 验证 basePath 是有效绝对路径且不含路径遍历
  const normalizedBase = path.resolve(basePath);
  if (normalizedBase.includes('..')) {
    throw new Error('数据路径包含非法字符');
  }

  // Generate folder name from company name
  let folderName = toEnglishFolderName(info.name);

  // Ensure folder name is unique among existing companies
  const existingFolders = new Set(config.companies.map(c => path.basename(c.dataPath)));
  if (existingFolders.has(folderName)) {
    folderName = `${folderName}-${Date.now().toString(36).slice(-4)}`;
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
  writeConfig(config);

  log.info(`公司创建成功: ${company.name} → ${company.dataPath}`);
  return company;
}

export function switchCompany(id: string): CompanyInfo {
  const config = readConfig();
  const company = config.companies.find(c => c.id === id);
  if (!company) throw new Error(`公司 ${id} 不存在`);

  config.activeCompanyId = id;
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

  // 验证新路径是有效绝对路径且不含路径遍历
  const normalizedBase = path.resolve(newBasePath);
  if (normalizedBase.includes('..')) {
    throw new Error('数据路径包含非法字符');
  }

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

  // 更新配置
  company.basePath = newBasePath;
  company.dataPath = newDataPath;
  config.companies[idx] = company;
  writeConfig(config);

  log.info(`公司数据路径已更新: ${company.name} → ${newDataPath}`);
  return company;
}

export function deleteCompany(id: string): void {
  const config = readConfig();
  const idx = config.companies.findIndex(c => c.id === id);
  if (idx === -1) throw new Error(`公司 ${id} 不存在`);

  const company = config.companies[idx];
  const dataPath = company.dataPath;

  config.companies.splice(idx, 1);
  if (config.activeCompanyId === id) {
    config.activeCompanyId = config.companies.length > 0 ? config.companies[0].id : null;
  }
  writeConfig(config);

  try {
    if (fs.existsSync(dataPath)) {
      fs.removeSync(dataPath);
      log.info(`公司数据目录已删除: ${dataPath}`);
    }
  } catch (err: any) {
    log.error(`删除公司数据目录失败: ${dataPath}`, err);
    throw new Error(`删除公司数据失败: ${err.message}。请检查文件是否被占用，或手动删除目录: ${dataPath}`);
  }

  log.info(`公司配置已删除: ${company.name} (${id})`);
}

export interface VaultMetadata {
  version: number;
  companyId: string;
  companyName: string;
  industry: string;
  createdAt: number;
  schemaVersion: number;
}

function inferMetadataFromDB(dirPath: string, folderName: string): VaultMetadata | null {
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

      fs.writeJsonSync(path.join(dirPath, '.compliance-vault'), metadata, { spaces: 2 });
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
  const metaPath = path.join(dataPath, '.compliance-vault');
  let metadata: VaultMetadata;

  if (fs.existsSync(metaPath)) {
    metadata = fs.readJsonSync(metaPath);
  } else {
    const inferred = inferMetadataFromDB(dataPath, path.basename(dataPath));
    if (!inferred) throw new Error('无法从数据目录恢复公司信息');
    metadata = inferred;
  }

  const config = readConfig();

  if (config.companies.some(c => c.dataPath === dataPath)) {
    const existing = config.companies.find(c => c.dataPath === dataPath)!;
    config.activeCompanyId = existing.id;
    existing.lastAccessedAt = Date.now();
    writeConfig(config);
    return existing;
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
  writeConfig(config);

  log.info(`公司数据已恢复: ${company.name} → ${company.dataPath}`);
  return company;
}

export function ensureMetadataFile(dataPath: string, company: CompanyInfo): void {
  const metaPath = path.join(dataPath, '.compliance-vault');
  if (fs.existsSync(metaPath)) return;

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
    industry: company.industry,
    createdAt: company.createdAt,
    schemaVersion,
  };
  fs.writeJsonSync(metaPath, metadata, { spaces: 2 });
}
