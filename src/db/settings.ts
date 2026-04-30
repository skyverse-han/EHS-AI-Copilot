import { getDB } from './database';
import { AppSettings } from '../ipc/ipcTypes';

const DEFAULT_SETTINGS: AppSettings = {
  vaultPath: '',
  apiKey: '',
  apiProvider: 'anthropic',
  apiEnabled: false,
  autoReasoning: false,
  confidenceThreshold: 50,
  modelPath: '',
};

export function getSettings(): AppSettings {
  const db = getDB();
  const rows = db.prepare('SELECT key, value FROM settings').all() as { key: string; value: string }[];
  const settings = { ...DEFAULT_SETTINGS };
  for (const row of rows) {
    if (row.key in settings) {
      (settings as any)[row.key] = row.key === 'apiEnabled' || row.key === 'autoReasoning'
        ? row.value === 'true'
        : row.key === 'confidenceThreshold'
          ? parseInt(row.value)
          : row.value;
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
    .map(([k, v]) => [k, String(v)]);

  transaction(entries);
}

export function getSetting(key: string): string | null {
  const db = getDB();
  const row: any = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return row ? row.value : null;
}
