import { app } from 'electron';
import path from 'path';
import fs from 'fs-extra';
import log from 'electron-log';
import crypto from 'crypto';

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
}

interface CompaniesConfig {
  version: number;
  activeCompanyId: string | null;
  companies: CompanyInfo[];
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
  const defaults: CompaniesConfig = { version: 1, activeCompanyId: null, companies: [] };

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
      companies: Array.isArray(raw.companies) ? raw.companies : [],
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

  // 验证 basePath 在安全目录内
  const normalizedBase = path.resolve(basePath);
  const userDataDir = path.resolve(app.getPath('userData'));
  const documentsDir = path.resolve(app.getPath('documents'));
  if (!normalizedBase.startsWith(userDataDir) && !normalizedBase.startsWith(documentsDir)) {
    throw new Error('公司数据目录必须在用户数据目录或文档目录内');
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
  };

  // Create company data directory + vault subdirectory
  try {
    fs.ensureDirSync(path.join(dataPath, 'vault'));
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
