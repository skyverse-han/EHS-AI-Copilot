import { safeStorage } from 'electron';
import path from 'node:path';
import Database from 'better-sqlite3';
import fs from 'fs-extra';
import { getDB, getDBPath } from './database';
import { AppSettings } from '../ipc/ipcTypes';
import { validateSecurePath } from '../utils/pathSecurity';

const ENCRYPTED_PREFIX = 'enc:';
const SENSITIVE_KEYS = ['apiKey', 'apiTokenPlan', 'openWeatherMapApiKey'];

function getDefaultVaultPath(): string {
  const dataPath = validateSecurePath(getDBPath());
  return validateSecurePath(path.join(dataPath, 'vault'), { allowedBasePath: dataPath });
}

/** 默认目录随当前企业数据库解析，不把首次运行时的绝对路径固定在设置中。 */
function resolveVaultPath(configured: string | null): string {
  if (!configured || configured === 'vault') return getDefaultVaultPath();
  const resolved = validateSecurePath(configured);
  // 本地默认目录也可能来自旧版设置或备份恢复，仍需检查符号链接逃逸。
  if (path.relative(path.resolve(getDBPath(), 'vault'), resolved) === '') return getDefaultVaultPath();
  return resolved;
}

/** 移动企业前，将旧版/恢复时写入的准确本地 Vault 路径转换为动态默认值。 */
export function prepareCompanyVaultForMove(dataPath: string): void {
  const root = validateSecurePath(dataPath);
  const databasePath = validateSecurePath(path.join(root, 'compliance-vault.db'), { allowedBasePath: root });
  // 尚未打开过的企业可能只有元数据和目录，没有数据库。
  if (!fs.existsSync(databasePath)) return;
  const database = new Database(databasePath, { fileMustExist: true });
  try {
    if (!database.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'settings'").get()) return;
    const row = database.prepare("SELECT value FROM settings WHERE key = 'vaultPath'").get() as { value: string } | undefined;
    if (row?.value && path.isAbsolute(row.value) && path.relative(path.join(root, 'vault'), path.resolve(row.value)) === '') {
      validateSecurePath(row.value, { allowedBasePath: root });
      database.prepare("UPDATE settings SET value = '' WHERE key = 'vaultPath'").run();
    }
  } finally {
    database.close();
  }
}

const DEFAULT_SETTINGS: AppSettings = {
  vaultPath: '',
  apiKey: '',
  apiTokenPlan: '',
  openWeatherMapApiKey: '',
  apiProvider: 'anthropic',
  apiAuthMethod: 'api_key',
  apiModel: '',
  apiBaseUrl: '',
  apiEnabled: false,
  autoReasoning: false,
  confidenceThreshold: 50,
  modelPath: '',
};

function encryptValue(key: string, value: string): string {
  if (!SENSITIVE_KEYS.includes(key) || !value) return value;
  if (safeStorage.isEncryptionAvailable()) {
    const encrypted = safeStorage.encryptString(value);
    return ENCRYPTED_PREFIX + encrypted.toString('base64');
  }
  return value;
}

function decryptValue(key: string, value: string): string {
  if (!SENSITIVE_KEYS.includes(key) || !value) return value;
  if (value.startsWith(ENCRYPTED_PREFIX) && safeStorage.isEncryptionAvailable()) {
    try {
      const base64 = value.slice(ENCRYPTED_PREFIX.length);
      const buffer = Buffer.from(base64, 'base64');
      return safeStorage.decryptString(buffer);
    } catch {
      return value;
    }
  }
  return value;
}

export function getSettings(): AppSettings {
  const db = getDB();
  const rows = db.prepare('SELECT key, value FROM settings').all() as { key: string; value: string }[];
  const settings = { ...DEFAULT_SETTINGS };
  for (const row of rows) {
    if (row.key in settings) {
      let value: any = row.key === 'apiEnabled' || row.key === 'autoReasoning'
        ? row.value === 'true'
        : row.key === 'confidenceThreshold'
          ? parseInt(row.value)
          : row.value;
      // 解密敏感字段
      if (typeof value === 'string' && SENSITIVE_KEYS.includes(row.key)) {
        value = decryptValue(row.key, value);
      }
      (settings as any)[row.key] = value;
    }
  }
  settings.vaultPath = resolveVaultPath(settings.vaultPath);
  return settings;
}

export function saveSettings(settings: Partial<AppSettings>): void {
  const db = getDB();
  const upsert = db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)');
  const transaction = db.transaction((entries: [string, string][]) => {
    for (const [key, value] of entries) {
      upsert.run(key, value);
    }
  });

  const entries: [string, string][] = Object.entries(settings)
    .filter(([_, v]) => v !== undefined)
    .map(([k, v]) => {
      let strValue = String(v);
      if (k === 'vaultPath') {
        const resolved = resolveVaultPath(strValue);
        strValue = path.relative(path.resolve(getDBPath(), 'vault'), resolved) === '' ? '' : resolved;
      }
      return [k, encryptValue(k, strValue)] as [string, string];
    });

  transaction(entries);
}

export function getSetting(key: string): string | null {
  const db = getDB();
  const row: any = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  if (key === 'vaultPath') return resolveVaultPath(row?.value ?? null);
  if (!row) return null;
  return decryptValue(key, row.value);
}
