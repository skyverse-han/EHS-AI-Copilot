import { safeStorage } from 'electron';
import { getDB } from './database';
import { AppSettings } from '../ipc/ipcTypes';

const ENCRYPTED_PREFIX = 'enc:';
const SENSITIVE_KEYS = ['apiKey', 'apiTokenPlan'];

const DEFAULT_SETTINGS: AppSettings = {
  vaultPath: '',
  apiKey: '',
  apiTokenPlan: '',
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
      const strValue = String(v);
      return [k, encryptValue(k, strValue)] as [string, string];
    });

  transaction(entries);
}

export function getSetting(key: string): string | null {
  const db = getDB();
  const row: any = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  if (!row) return null;
  return decryptValue(key, row.value);
}
