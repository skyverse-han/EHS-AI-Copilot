import Database from 'better-sqlite3';
import path from 'path';
import fs from 'fs-extra';
import log from 'electron-log';

let db: Database.Database | null = null;
let currentDataPath: string = '';

// [MODIFY] Set the data directory for the active company's DB
export function setDBPath(dataPath: string) {
  // 验证路径不包含遍历序列
  const normalized = path.normalize(dataPath);
  if (normalized.includes('..') || path.isAbsolute(dataPath) === false) {
    throw new Error(`无效的数据库路径: ${dataPath}`);
  }
  closeDB();
  currentDataPath = dataPath;
  fs.ensureDirSync(dataPath);
}

export function getDBPath(): string {
  return currentDataPath;
}

export function getDB(): Database.Database {
  if (!db) {
    if (!currentDataPath) {
      throw new Error('数据库路径未设置，请先调用 setDBPath()');
    }
    const dbPath = path.join(currentDataPath, 'compliance-vault.db');
    fs.ensureDirSync(path.dirname(dbPath));
    db = new Database(dbPath);
    db.pragma('journal_mode = WAL');
    db.pragma('foreign_keys = ON');
  }
  return db;
}

export function closeDB() {
  if (db) {
    db.close();
    db = null;
  }
}

// Check if DB is initialized (for guards)
export function isDBReady(): boolean {
  return !!currentDataPath && (!!db || fs.existsSync(path.join(currentDataPath, 'compliance-vault.db')));
}
