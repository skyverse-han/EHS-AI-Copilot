# 启动恢复与公司数据自动发现 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 实现应用启动时的公司数据自动发现、恢复和选择功能，解决重构后回退到注册界面的问题。

**Architecture:** 在主进程中增加公司数据目录扫描和恢复机制，通过 `.compliance-vault` 元数据文件标识有效数据目录。前端将 `needsSetup` 布尔值替换为丰富的启动状态枚举，新增 `CompanySelectionScreen` 组件支持公司选择和浏览导入。数据库增加 schema 版本管理迁移链。

**Tech Stack:** Electron (ipcMain/ipcRenderer), React 18, Zustand, better-sqlite3, fs-extra

---

## Task 1: 类型定义 — 新增 DiscoveredCompany 和 StartupState

**Files:**
- Modify: `src/types/index.ts:201-214`
- Modify: `src/ipc/ipcTypes.ts:1-73`

- [ ] **Step 1: 在 `src/types/index.ts` 末尾添加新类型**

在 `export type {` 块之前添加：

```typescript
interface DiscoveredCompany {
  dataPath: string;
  companyName: string;
  companyId: string;
  industry: string;
  createdAt: number;
  schemaVersion: number;
  source: 'config' | 'scan';
}

type StartupState =
  | { type: 'loading' }
  | { type: 'ready' }
  | { type: 'first_time' }
  | { type: 'company_selection'; companies: DiscoveredCompany[] }
  | { type: 'config_recovery'; companies: DiscoveredCompany[] };
```

在 `export type {` 块中追加 `DiscoveredCompany` 和 `StartupState`。

- [ ] **Step 2: 在 `src/ipc/ipcTypes.ts` 中添加新 IPC channel 常量**

在 `IPC_CHANNELS` 对象的分类管理部分之后添加：

```typescript
  // 公司管理（启动恢复）
  GET_STARTUP_STATE: 'get-startup-state',
  SCAN_COMPANY_DATA: 'scan-company-data',
  RECOVER_COMPANY: 'recover-company',
  VALIDATE_COMPANY_DATA: 'validate-company-data',
```

- [ ] **Step 3: 运行类型检查确认无错误**

Run: `npx tsc --noEmit 2>&1 | Select-String -Pattern "types/index|ipcTypes" `
Expected: 无匹配输出（无相关错误）

---

## Task 2: configManager — 新增扫描、恢复和标识文件管理函数

**Files:**
- Modify: `src/main/configManager.ts`

- [ ] **Step 1: 扩展 CompanyInfo 和 CompaniesConfig 类型**

在 `CompanyInfo` 接口中添加 `lastAccessedAt` 字段：

```typescript
export interface CompanyInfo {
  id: string;
  name: string;
  industry: string;
  contactPerson: string;
  contactEmail: string;
  basePath: string;
  dataPath: string;
  createdAt: number;
  lastAccessedAt: number;
}
```

在 `CompaniesConfig` 接口中添加 `recentPaths` 字段：

```typescript
interface CompaniesConfig {
  version: number;
  activeCompanyId: string | null;
  companies: CompanyInfo[];
  recentPaths: string[];
}
```

更新 `readConfig()` 中的默认值和解析逻辑：

```typescript
const defaults: CompaniesConfig = { version: 1, activeCompanyId: null, companies: [], recentPaths: [] };
```

在 `readConfig()` 的返回对象中添加：

```typescript
recentPaths: Array.isArray(raw.recentPaths) ? raw.recentPaths : [],
```

- [ ] **Step 2: 更新 createCompany 函数，添加 lastAccessedAt 字段和 .compliance-vault 文件创建**

在 `createCompany` 函数中，`company` 对象添加 `lastAccessedAt`：

```typescript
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
```

在 `fs.ensureDirSync(path.join(dataPath, 'vault'));` 之后添加标识文件创建：

```typescript
const metadata = {
  version: 1,
  companyId: id,
  companyName: info.name,
  industry: info.industry || '',
  createdAt: company.createdAt,
  schemaVersion: 1,
};
fs.writeJsonSync(path.join(dataPath, '.compliance-vault'), metadata, { spaces: 2 });
```

- [ ] **Step 3: 添加 scanForCompanyData 函数**

在 `configManager.ts` 文件末尾（`deleteCompany` 函数之后）添加：

```typescript
export interface VaultMetadata {
  version: number;
  companyId: string;
  companyName: string;
  industry: string;
  createdAt: number;
  schemaVersion: number;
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
      } catch {
        // metadata 文件损坏，尝试从数据库推断
      }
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
```

需要在文件顶部添加 import：

```typescript
import { DiscoveredCompany } from '../types';
```

- [ ] **Step 4: 添加 validateCompanyData 函数**

在 `scanForCompanyData` 函数之后添加：

```typescript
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

  return { valid: false, error: '未在此目录中找到有效的 ComplianceVault 数据' };
}
```

- [ ] **Step 5: 添加 recoverCompany 函数**

在 `validateCompanyData` 函数之后添加：

```typescript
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
```

- [ ] **Step 6: 添加 ensureMetadataFile 函数（一次性迁移）**

在 `recoverCompany` 函数之后添加：

```typescript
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
```

- [ ] **Step 7: 更新 readConfig 中 CompanyInfo 的 lastAccessedAt 兼容处理**

在 `readConfig()` 返回对象中，`companies` 的映射需要添加默认值：

```typescript
companies: Array.isArray(raw.companies) ? raw.companies.map((c: any) => ({
  ...c,
  lastAccessedAt: c.lastAccessedAt ?? c.createdAt ?? 0,
})) : [],
```

---

## Task 3: 数据库 — Schema 版本管理和完整性校验

**Files:**
- Modify: `src/db/init.ts`
- Modify: `src/db/database.ts`

- [ ] **Step 1: 在 `src/db/init.ts` 中添加 schema 版本管理和迁移链**

在文件顶部（`import` 之后、`DEFAULT_CATEGORIES` 之前）添加：

```typescript
const CURRENT_SCHEMA_VERSION = 1;

const MIGRATIONS: Record<number, (db: any) => void> = {
  1: (db) => {
    migrateRegulationFilesTable(db);
  },
};
```

在 `initDatabase` 函数末尾（`seedDefaultCategories(db);` 之后）添加迁移执行和版本写入：

```typescript
  // 确保 settings 表中存在 schema_version
  const existingVersion = db.prepare("SELECT value FROM settings WHERE key = 'schema_version'").get() as any;
  const currentVersion = existingVersion ? parseInt(existingVersion.value, 10) : 0;

  if (currentVersion < CURRENT_SCHEMA_VERSION) {
    for (let v = currentVersion + 1; v <= CURRENT_SCHEMA_VERSION; v++) {
      if (MIGRATIONS[v]) {
        MIGRATIONS[v](db);
      }
    }
    db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('schema_version', ?)")
      .run(String(CURRENT_SCHEMA_VERSION));
  }
```

- [ ] **Step 2: 在 `src/db/database.ts` 中添加完整性校验函数**

在 `isDBReady()` 函数之后添加：

```typescript
export function validateDatabaseIntegrity(dataPath: string): { valid: boolean; error?: string } {
  const dbPath = path.join(dataPath, 'compliance-vault.db');
  if (!fs.existsSync(dbPath)) {
    return { valid: false, error: '数据库文件不存在' };
  }
  try {
    const tempDB = new Database(dbPath, { readonly: true });
    try {
      const result = tempDB.pragma('integrity_check') as any[];
      if (result[0]?.integrity_check !== 'ok') {
        return { valid: false, error: '数据库文件已损坏' };
      }
      const tables = (tempDB.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as any[]).map(r => r.name);
      const required = ['regulation_files', 'articles', 'settings'];
      for (const t of required) {
        if (!tables.includes(t)) {
          return { valid: false, error: `缺少必需表: ${t}` };
        }
      }
      return { valid: true };
    } finally {
      tempDB.close();
    }
  } catch (err: any) {
    return { valid: false, error: `数据库读取失败: ${err.message}` };
  }
}
```

---

## Task 4: 主进程 — 重构启动逻辑和新增 IPC Handler

**Files:**
- Modify: `src/main/main.ts`

- [ ] **Step 1: 更新 import 语句**

将 `configManager` 的 import 行从：

```typescript
import { readConfig, createCompany, switchCompany as configSwitchCompany, deleteCompany, updateCompanyDataPath, getActiveCompany, getActiveCompanyDataPath } from './configManager';
```

改为：

```typescript
import { readConfig, createCompany, switchCompany as configSwitchCompany, deleteCompany, updateCompanyDataPath, getActiveCompany, getActiveCompanyDataPath, scanForCompanyData, recoverCompany, validateCompanyData, ensureMetadataFile } from './configManager';
import { validateDatabaseIntegrity } from '../db/database';
import { DiscoveredCompany } from '../types';
```

- [ ] **Step 2: 将 `needsSetup` 变量替换为 `startupState`**

将 `let needsSetup = false;` 替换为：

```typescript
let startupState: any = { type: 'loading' };
```

- [ ] **Step 3: 重构 `app.whenReady()` 中的启动逻辑**

将整个 `app.whenReady().then(async () => { ... })` 块替换为：

```typescript
app.whenReady().then(async () => {
  try {
    const companyConfig = readConfig();
    if (companyConfig.companies.length > 0 && companyConfig.activeCompanyId) {
      const activePath = getActiveCompanyDataPath();
      if (activePath && fs.existsSync(activePath)) {
        const integrity = validateDatabaseIntegrity(activePath);
        if (integrity.valid) {
          initDatabase(activePath);
          const activeCompany = companyConfig.companies.find(c => c.id === companyConfig.activeCompanyId);
          if (activeCompany) ensureMetadataFile(activePath, activeCompany);
          startupState = { type: 'ready' };
          log.info(`数据库已初始化: ${activePath}`);
        } else {
          log.warn(`活跃公司数据库损坏: ${activePath} - ${integrity.error}`);
          const validCompanies = companyConfig.companies.filter(c => {
            if (!fs.existsSync(c.dataPath)) return false;
            return validateDatabaseIntegrity(c.dataPath).valid;
          });
          if (validCompanies.length > 0) {
            const discovered: DiscoveredCompany[] = validCompanies.map(c => ({
              dataPath: c.dataPath,
              companyName: c.name,
              companyId: c.id,
              industry: c.industry,
              createdAt: c.createdAt,
              schemaVersion: 0,
              source: 'config' as const,
            }));
            startupState = { type: 'company_selection', companies: discovered };
          } else {
            const scanned = scanForCompanyData();
            startupState = scanned.length > 0
              ? { type: 'config_recovery', companies: scanned }
              : { type: 'first_time' };
          }
        }
      } else {
        const validCompanies = companyConfig.companies.filter(c => {
          if (!fs.existsSync(c.dataPath)) return false;
          return validateDatabaseIntegrity(c.dataPath).valid;
        });
        if (validCompanies.length > 0) {
          const discovered: DiscoveredCompany[] = validCompanies.map(c => ({
            dataPath: c.dataPath,
            companyName: c.name,
            companyId: c.id,
            industry: c.industry,
            createdAt: c.createdAt,
            schemaVersion: 0,
            source: 'config' as const,
          }));
          startupState = { type: 'company_selection', companies: discovered };
        } else {
          const scanned = scanForCompanyData();
          startupState = scanned.length > 0
            ? { type: 'config_recovery', companies: scanned }
            : { type: 'first_time' };
        }
      }
    } else if (companyConfig.companies.length > 0) {
      const validCompanies = companyConfig.companies.filter(c => {
        if (!fs.existsSync(c.dataPath)) return false;
        return validateDatabaseIntegrity(c.dataPath).valid;
      });
      if (validCompanies.length > 0) {
        const discovered: DiscoveredCompany[] = validCompanies.map(c => ({
          dataPath: c.dataPath,
          companyName: c.name,
          companyId: c.id,
          industry: c.industry,
          createdAt: c.createdAt,
          schemaVersion: 0,
          source: 'config' as const,
        }));
        startupState = { type: 'company_selection', companies: discovered };
      } else {
        const scanned = scanForCompanyData();
        startupState = scanned.length > 0
          ? { type: 'config_recovery', companies: scanned }
          : { type: 'first_time' };
      }
    } else {
      const scanned = scanForCompanyData();
      startupState = scanned.length > 0
        ? { type: 'config_recovery', companies: scanned }
        : { type: 'first_time' };
    }
  } catch (err) {
    log.error('公司配置读取失败，尝试扫描:', err);
    try {
      const scanned = scanForCompanyData();
      startupState = scanned.length > 0
        ? { type: 'config_recovery', companies: scanned }
        : { type: 'first_time' };
    } catch {
      startupState = { type: 'first_time' };
    }
  }

  createWindow();
  await initModel();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});
```

- [ ] **Step 4: 替换 `needs-setup` IPC handler 并新增其他 handler**

将现有的 `needs-setup` handler：

```typescript
ipcMain.handle('needs-setup', () => {
  return { success: true, data: needsSetup };
});
```

替换为：

```typescript
ipcMain.handle('needs-setup', () => {
  return { success: true, data: startupState.type !== 'ready' };
});

ipcMain.handle('get-startup-state', () => {
  return { success: true, data: startupState };
});

ipcMain.handle('scan-company-data', (_, scanPath?: string) => {
  try {
    const results = scanForCompanyData(scanPath);
    return { success: true, data: results };
  } catch (error: any) {
    log.error('扫描公司数据失败:', error);
    return { success: false, error: error.message };
  }
});

ipcMain.handle('recover-company', (_, dataPath: string) => {
  try {
    const company = recoverCompany(dataPath);
    closeDB();
    initDatabase(company.dataPath);
    startupState = { type: 'ready' };
    return { success: true, data: company };
  } catch (error: any) {
    log.error('恢复公司数据失败:', error);
    return { success: false, error: error.message };
  }
});

ipcMain.handle('validate-company-data', (_, dirPath: string) => {
  try {
    const result = validateCompanyData(dirPath);
    return { success: true, data: result };
  } catch (error: any) {
    log.error('验证公司数据失败:', error);
    return { success: false, error: error.message };
  }
});
```

- [ ] **Step 5: 更新 create-company handler 中的 needsSetup 引用**

将 `create-company` handler 中的 `if (needsSetup)` 和 `needsSetup = false;` 替换为：

```typescript
if (startupState.type !== 'ready') {
  initDatabase(company.dataPath);
  startupState = { type: 'ready' };
}
```

- [ ] **Step 6: 更新 delete-company handler 中的 needsSetup 引用**

将 `delete-company` handler 中的 `needsSetup = true;` 替换为：

```typescript
startupState = { type: 'first_time' };
```

---

## Task 5: Preload — 暴露新 IPC API

**Files:**
- Modify: `src/preload/preload.ts:63-70`

- [ ] **Step 1: 在公司管理区域添加新 API**

在 `updateCompanyDataPath` 行之后添加：

```typescript
  getStartupState: () => ipcRenderer.invoke('get-startup-state'),
  scanCompanyData: (scanPath?: string) => ipcRenderer.invoke('scan-company-data', scanPath),
  recoverCompany: (dataPath: string) => ipcRenderer.invoke('recover-company', dataPath),
  validateCompanyData: (dirPath: string) => ipcRenderer.invoke('validate-company-data', dirPath),
```

- [ ] **Step 2: 更新 regulationStore.ts 中的 window.electronAPI 类型声明**

在 `src/store/regulationStore.ts` 的 `Window` interface 中添加：

```typescript
getStartupState: () => Promise<any>;
scanCompanyData: (scanPath?: string) => Promise<any>;
recoverCompany: (dataPath: string) => Promise<any>;
validateCompanyData: (dirPath: string) => Promise<any>;
```

---

## Task 6: companyStore — 适配新启动状态

**Files:**
- Modify: `src/store/companyStore.ts`

- [ ] **Step 1: 添加 StartupState 到 store 状态**

在 `CompanyState` interface 中替换 `needsSetup: boolean;` 为：

```typescript
startupState: any;
needsSetup: boolean;
```

在 store 初始值中将 `needsSetup: false,` 之后添加 `startupState: { type: 'loading' },`。

- [ ] **Step 2: 重写 loadCompanyConfig 方法**

替换整个 `loadCompanyConfig` 方法：

```typescript
  loadCompanyConfig: async () => {
    set({ isLoading: true });
    try {
      const api = getAPI();
      const stateResult = await api?.getStartupState();
      if (stateResult?.success && stateResult.data) {
        const state = stateResult.data;
        set({
          startupState: state,
          needsSetup: state.type !== 'ready',
          isLoading: false,
        });
        if (state.type === 'company_selection' || state.type === 'config_recovery') {
          const configResult = await api?.getCompanyConfig();
          if (configResult?.success && configResult.data) {
            const config = configResult.data;
            const activeCompany = config.companies.find((c: CompanyInfo) => c.id === config.activeCompanyId) || null;
            set({ companies: config.companies || [], activeCompany });
          }
        } else if (state.type === 'ready') {
          const configResult = await api?.getCompanyConfig();
          if (configResult?.success && configResult.data) {
            const config = configResult.data;
            const activeCompany = config.companies.find((c: CompanyInfo) => c.id === config.activeCompanyId) || null;
            set({
              companies: config.companies || [],
              activeCompany,
            });
          }
        }
      } else {
        set({ startupState: { type: 'first_time' }, needsSetup: true, isLoading: false });
      }
    } catch (error) {
      console.error('加载公司配置失败:', error);
      set({ startupState: { type: 'first_time' }, needsSetup: true, isLoading: false });
    }
  },
```

- [ ] **Step 3: 添加 recoverCompany 和 scanCompanyData 方法**

在 `CompanyState` interface 中添加：

```typescript
recoverCompany: (dataPath: string) => Promise<CompanyInfo | null>;
scanCompanyData: (scanPath?: string) => Promise<any[]>;
validateCompanyData: (dirPath: string) => Promise<any>;
```

在 store 实现中添加（在 `updateCompanyDataPath` 方法之后）：

```typescript
  recoverCompany: async (dataPath) => {
    try {
      const api = getAPI();
      if (!api) throw new Error('Electron API 未加载');
      const result = await api.recoverCompany(dataPath);
      if (result?.success && result.data) {
        const company = result.data as CompanyInfo;
        set(s => ({
          companies: [...s.companies.filter(c => c.id !== company.id), company],
          activeCompany: company,
          startupState: { type: 'ready' },
          needsSetup: false,
        }));
        const { useRegulationStore } = await import('./regulationStore');
        useRegulationStore.setState({ regulationFiles: [], articles: [], articlesMap: {}, currentFile: null });
        useRegulationStore.getState().loadRegulationFiles();
        return company;
      }
      throw new Error(result?.error || '恢复公司数据失败');
    } catch (error: any) {
      console.error('恢复公司数据失败:', error);
      throw error;
    }
  },

  scanCompanyData: async (scanPath) => {
    try {
      const api = getAPI();
      if (!api) return [];
      const result = await api.scanCompanyData(scanPath);
      return result?.success ? (result.data || []) : [];
    } catch (error) {
      console.error('扫描公司数据失败:', error);
      return [];
    }
  },

  validateCompanyData: async (dirPath) => {
    try {
      const api = getAPI();
      if (!api) return { valid: false, error: 'API 未加载' };
      const result = await api.validateCompanyData(dirPath);
      return result?.success ? result.data : { valid: false, error: result?.error };
    } catch (error: any) {
      return { valid: false, error: error.message };
    }
  },
```

- [ ] **Step 4: 更新 createCompany 方法中的 needsSetup 引用**

在 `createCompany` 方法中，将 `needsSetup: false,` 保持不变（它仍然需要被设置），同时在 set 中添加 `startupState: { type: 'ready' },`：

```typescript
set(s => ({
  companies: [...s.companies, company],
  activeCompany: s.needsSetup ? company : s.activeCompany,
  needsSetup: false,
  startupState: { type: 'ready' },
}));
```

- [ ] **Step 5: 更新 deleteCompany 方法中的 needsSetup 引用**

在 `deleteCompany` 方法中，将 `needsSetup: !remainingCompany,` 行后添加：

```typescript
startupState: remainingCompany ? { type: 'ready' } : { type: 'first_time' },
```

---

## Task 7: 前端 — CompanySelectionScreen 新组件

**Files:**
- Create: `src/components/CompanySelectionScreen.tsx`

- [ ] **Step 1: 创建 CompanySelectionScreen 组件**

创建文件 `src/components/CompanySelectionScreen.tsx`：

```tsx
import React, { useState, useCallback } from 'react';
import { useCompanyStore, CompanyInfo } from '../store/companyStore';
import { LoadingSpinner } from './ui';

interface CompanySelectionScreenProps {
  mode?: 'selection' | 'recovery';
}

const CompanySelectionScreen: React.FC<CompanySelectionScreenProps> = ({ mode = 'selection' }) => {
  const { startupState, recoverCompany, validateCompanyData, scanCompanyData, createCompany } = useCompanyStore();
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const [browsePath, setBrowsePath] = useState('');
  const [scannedResults, setScannedResults] = useState<any[]>([]);

  const companies = (startupState?.companies || []) as any[];

  const handleSelectCompany = useCallback(async (dataPath: string) => {
    setImporting(true);
    setImportError(null);
    try {
      await recoverCompany(dataPath);
    } catch (err: any) {
      setImportError(err.message || '进入公司失败');
    } finally {
      setImporting(false);
    }
  }, [recoverCompany]);

  const handleBrowseImport = useCallback(async () => {
    try {
      const result = await window.electronAPI!.showOpenDialog({
        title: '选择公司数据目录',
        properties: ['openDirectory'],
      });
      if (result.canceled || result.filePaths.length === 0) return;

      const selectedPath = result.filePaths[0];
      setBrowsePath(selectedPath);
      setImporting(true);
      setImportError(null);

      const validation = await validateCompanyData(selectedPath);

      if (validation.valid && !validation.hasMultipleCompanies) {
        await recoverCompany(selectedPath);
      } else if (validation.valid && validation.hasMultipleCompanies) {
        const results = await scanCompanyData(selectedPath);
        setScannedResults(results);
      } else {
        setImportError(validation.error || '未找到有效的 ComplianceVault 数据');
      }
    } catch (err: any) {
      setImportError(err.message || '浏览导入失败');
    } finally {
      setImporting(false);
    }
  }, [recoverCompany, validateCompanyData, scanCompanyData]);

  const formatDate = (ts: number) => {
    if (!ts) return '未知';
    return new Date(ts).toLocaleDateString('zh-CN');
  };

  if (showCreateForm) {
    return <CompanySetupWizardEmbedded onClose={() => setShowCreateForm(false)} />;
  }

  return (
    <div className="h-screen w-screen flex items-center justify-center" style={{ backgroundColor: 'var(--bg-dark)' }}>
      <div className="w-full max-w-lg mx-4" style={{ backgroundColor: 'var(--bg-card)', borderRadius: '1rem', border: '1px solid var(--border)', padding: '2rem' }}>
        <div className="text-center mb-6">
          <div className="w-16 h-16 mx-auto mb-4 rounded-2xl flex items-center justify-center" style={{ background: 'var(--brand-gradient)' }}>
            <svg className="w-8 h-8 text-white" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M3 21h18M3 7l9-4 9 4M4 7v10M20 7v10M8 11h8M8 15h5" />
            </svg>
          </div>
          <h1 className="text-xl font-bold" style={{ color: 'var(--text-heading)' }}>
            {mode === 'recovery' ? '发现已有企业数据' : '选择企业工作区'}
          </h1>
          <p className="text-sm mt-2" style={{ color: 'var(--text-secondary)' }}>
            {mode === 'recovery'
              ? '检测到本地存在企业数据，请选择要进入的企业'
              : '请选择要进入的企业工作区'}
          </p>
        </div>

        {importing && (
          <div className="flex items-center justify-center py-4">
            <LoadingSpinner size="md" text="正在加载..." />
          </div>
        )}

        {importError && (
          <div className="rounded-xl p-3 mb-4" style={{ backgroundColor: 'rgba(248,113,113,0.1)', border: '1px solid rgba(248,113,113,0.2)' }}>
            <p className="text-xs" style={{ color: 'var(--danger)' }}>{importError}</p>
          </div>
        )}

        <div className="space-y-2 max-h-[300px] overflow-y-auto mb-4">
          {companies.map((company: any) => (
            <button
              key={company.companyId || company.dataPath}
              onClick={() => handleSelectCompany(company.dataPath)}
              disabled={importing}
              className="w-full text-left p-4 rounded-xl transition-colors"
              style={{
                backgroundColor: 'var(--bg-dark)',
                border: '1px solid var(--border)',
                cursor: importing ? 'not-allowed' : 'pointer',
              }}
            >
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-lg flex items-center justify-center flex-shrink-0" style={{ background: 'var(--brand-gradient)', opacity: 0.8 }}>
                  <svg className="w-5 h-5 text-white" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <path d="M19 21V5a2 2 0 00-2-2H7a2 2 0 00-2 2v16m14 0h2m-2 0h-5m-9 0H3m2 0h5M9 7h1m-1 4h1m4-4h1m-1 4h1m-5 10v-5a1 1 0 011-1h2a1 1 0 011 1v5m-4 0h4" />
                  </svg>
                </div>
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-medium truncate" style={{ color: 'var(--text-primary)' }}>
                    {company.companyName}
                  </p>
                  <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
                    {company.industry || '未设置行业'} · 创建于 {formatDate(company.createdAt)}
                  </p>
                  <p className="text-xs truncate" style={{ color: 'var(--text-muted)', opacity: 0.7 }}>
                    {company.dataPath}
                  </p>
                </div>
              </div>
            </button>
          ))}

          {scannedResults.map((company: any) => (
            <button
              key={company.dataPath}
              onClick={() => handleSelectCompany(company.dataPath)}
              disabled={importing}
              className="w-full text-left p-4 rounded-xl transition-colors"
              style={{
                backgroundColor: 'var(--bg-dark)',
                border: '1px solid var(--border)',
                cursor: importing ? 'not-allowed' : 'pointer',
              }}
            >
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-lg flex items-center justify-center flex-shrink-0" style={{ background: 'var(--brand-gradient)', opacity: 0.6 }}>
                  <svg className="w-5 h-5 text-white" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <path d="M3 7v10a2 2 0 002 2h14a2 2 0 002-2V9a2 2 0 00-2-2h-6l-2-2H5a2 2 0 00-2 2z" />
                  </svg>
                </div>
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-medium truncate" style={{ color: 'var(--text-primary)' }}>
                    {company.companyName}
                  </p>
                  <p className="text-xs mt-0.5 truncate" style={{ color: 'var(--text-muted)' }}>
                    {company.dataPath}
                  </p>
                </div>
              </div>
            </button>
          ))}
        </div>

        <div className="border-t pt-4" style={{ borderColor: 'var(--border)' }}>
          <div className="flex gap-2">
            <button
              onClick={handleBrowseImport}
              disabled={importing}
              className="flex-1 py-2.5 rounded-xl text-sm font-medium transition-colors flex items-center justify-center gap-2"
              style={{
                backgroundColor: 'var(--bg-dark)',
                border: '1px solid var(--border)',
                color: 'var(--text-secondary)',
                cursor: importing ? 'not-allowed' : 'pointer',
              }}
            >
              <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M3 7v10a2 2 0 002 2h14a2 2 0 002-2V9a2 2 0 00-2-2h-6l-2-2H5a2 2 0 00-2 2z" />
              </svg>
              浏览导入
            </button>
            <button
              onClick={() => setShowCreateForm(true)}
              disabled={importing}
              className="flex-1 py-2.5 rounded-xl text-sm font-medium text-white transition-colors flex items-center justify-center gap-2"
              style={{
                background: 'var(--brand-gradient)',
                cursor: importing ? 'not-allowed' : 'pointer',
              }}
            >
              <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M12 5v14M5 12h14" />
              </svg>
              创建新公司
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

const CompanySetupWizardEmbedded: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const { createCompany } = useCompanyStore();
  const [name, setName] = useState('');
  const [industry, setIndustry] = useState('');
  const [contactPerson, setContactPerson] = useState('');
  const [contactEmail, setContactEmail] = useState('');
  const [basePath, setBasePath] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const isValid = name.trim().length >= 2;

  const handleSelectPath = async () => {
    try {
      const result = await window.electronAPI!.showOpenDialog({
        title: '选择数据存储根目录',
        properties: ['openDirectory', 'createDirectory'],
      });
      if (!result.canceled && result.filePaths.length > 0) {
        setBasePath(result.filePaths[0]);
        setError(null);
      }
    } catch (e) {
      console.error('选择路径失败:', e);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isValid || loading) return;
    setLoading(true);
    setError(null);
    try {
      await createCompany({
        name: name.trim(),
        industry: industry.trim(),
        contactPerson: contactPerson.trim(),
        contactEmail: contactEmail.trim(),
        basePath: basePath || undefined,
      });
    } catch (err: any) {
      setError(err.message || '创建公司失败');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="h-screen w-screen flex items-center justify-center" style={{ backgroundColor: 'var(--bg-dark)' }}>
      <div className="w-full max-w-lg mx-4" style={{ backgroundColor: 'var(--bg-card)', borderRadius: '1rem', border: '1px solid var(--border)', padding: '2rem' }}>
        <div className="flex items-center gap-3 mb-6">
          <button onClick={onClose} className="p-1 rounded-lg transition-colors" style={{ color: 'var(--text-secondary)' }}>
            <svg className="w-5 h-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M19 12H5M12 19l-7-7 7-7" />
            </svg>
          </button>
          <h1 className="text-lg font-bold" style={{ color: 'var(--text-heading)' }}>新增公司</h1>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="block text-sm font-medium mb-1.5" style={{ color: 'var(--text-secondary)' }}>
              公司名称 <span style={{ color: 'var(--danger)' }}>*</span>
            </label>
            <input type="text" value={name} onChange={e => { setName(e.target.value); setError(null); }}
              placeholder="如：XX科技有限公司"
              className="w-full px-4 py-2.5 rounded-xl text-sm focus:outline-none"
              style={{ backgroundColor: 'var(--bg-dark)', border: `1px solid ${error ? 'var(--danger)' : 'var(--border)'}`, color: 'var(--text-primary)' }}
              autoFocus />
          </div>

          <div>
            <label className="block text-sm font-medium mb-1.5" style={{ color: 'var(--text-secondary)' }}>所属行业</label>
            <select value={industry} onChange={e => setIndustry(e.target.value)}
              className="w-full px-4 py-2.5 rounded-xl text-sm focus:outline-none"
              style={{ backgroundColor: 'var(--bg-dark)', border: '1px solid var(--border)', color: 'var(--text-primary)' }}>
              <option value="">请选择行业</option>
              <option value="信息技术">信息技术</option>
              <option value="金融">金融</option>
              <option value="制造业">制造业</option>
              <option value="医疗健康">医疗健康</option>
              <option value="教育">教育</option>
              <option value="零售">零售</option>
              <option value="能源">能源</option>
              <option value="建筑">建筑</option>
              <option value="交通运输">交通运输</option>
              <option value="其他">其他</option>
            </select>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-sm font-medium mb-1.5" style={{ color: 'var(--text-secondary)' }}>联系人</label>
              <input type="text" value={contactPerson} onChange={e => setContactPerson(e.target.value)} placeholder="姓名"
                className="w-full px-4 py-2.5 rounded-xl text-sm focus:outline-none"
                style={{ backgroundColor: 'var(--bg-dark)', border: '1px solid var(--border)', color: 'var(--text-primary)' }} />
            </div>
            <div>
              <label className="block text-sm font-medium mb-1.5" style={{ color: 'var(--text-secondary)' }}>联系邮箱</label>
              <input type="email" value={contactEmail} onChange={e => setContactEmail(e.target.value)} placeholder="email@example.com"
                className="w-full px-4 py-2.5 rounded-xl text-sm focus:outline-none"
                style={{ backgroundColor: 'var(--bg-dark)', border: '1px solid var(--border)', color: 'var(--text-primary)' }} />
            </div>
          </div>

          <div>
            <label className="block text-sm font-medium mb-1.5" style={{ color: 'var(--text-secondary)' }}>数据存储路径</label>
            <div className="flex gap-2">
              <input type="text" value={basePath} onChange={e => setBasePath(e.target.value)} placeholder="留空使用默认路径"
                className="flex-1 px-4 py-2.5 rounded-xl text-sm focus:outline-none"
                style={{ backgroundColor: 'var(--bg-dark)', border: '1px solid var(--border)', color: 'var(--text-primary)' }} />
              <button type="button" onClick={handleSelectPath} className="px-4 py-2.5 rounded-xl text-sm border transition-colors"
                style={{ backgroundColor: 'var(--bg-card)', borderColor: 'var(--border)', color: 'var(--text-secondary)' }}>浏览</button>
            </div>
          </div>

          {error && (
            <div className="rounded-xl p-3" style={{ backgroundColor: 'rgba(248,113,113,0.1)', border: '1px solid rgba(248,113,113,0.2)' }}>
              <p className="text-xs" style={{ color: 'var(--danger)' }}>{error}</p>
            </div>
          )}

          <button type="submit" disabled={!isValid || loading}
            className="w-full py-3 rounded-xl text-sm font-medium text-white transition-all"
            style={{ background: isValid ? 'var(--brand-gradient)' : 'var(--bg-hover)', cursor: isValid ? 'pointer' : 'not-allowed', opacity: loading ? 0.7 : 1 }}>
            {loading ? '创建中...' : '创建公司'}
          </button>
        </form>
      </div>
    </div>
  );
};

export default CompanySelectionScreen;
```

---

## Task 8: 前端 — 改造 App.tsx 和 CompanySetupWizard

**Files:**
- Modify: `src/renderer/App.tsx`
- Modify: `src/components/CompanySetupWizard.tsx`

- [ ] **Step 1: 改造 App.tsx 条件渲染逻辑**

替换 `App.tsx` 全部内容：

```tsx
import React, { useEffect } from 'react';
import MainLayout from '../components/MainLayout';
import CompanySetupWizard from '../components/CompanySetupWizard';
import CompanySelectionScreen from '../components/CompanySelectionScreen';
import { ErrorBoundary, LoadingSpinner } from '../components/ui';
import { useThemeStore } from '../store/themeStore';
import { useRegulationStore } from '../store/regulationStore';
import { useSettingsStore } from '../store/settingsStore';
import { useCompanyStore } from '../store/companyStore';
import './index.css';

function App() {
  const { isDarkMode } = useThemeStore();
  const { loadRegulationFiles, refreshModelStatus } = useRegulationStore();
  const { loadSettings } = useSettingsStore();
  const { needsSetup, startupState, loadCompanyConfig, isLoading: companyLoading } = useCompanyStore();

  useEffect(() => {
    if (isDarkMode) {
      document.body.classList.add('dark');
      document.body.classList.remove('light');
    } else {
      document.body.classList.add('light');
      document.body.classList.remove('dark');
    }
  }, [isDarkMode]);

  useEffect(() => {
    loadCompanyConfig();
  }, [loadCompanyConfig]);

  useEffect(() => {
    if (!needsSetup && !companyLoading) {
      loadSettings();
      loadRegulationFiles();
      refreshModelStatus();
    }
  }, [needsSetup, companyLoading, loadSettings, loadRegulationFiles, refreshModelStatus]);

  if (companyLoading) {
    return (
      <div className="h-screen w-screen flex items-center justify-center bg-bg-dark">
        <LoadingSpinner size="lg" text="正在加载企业配置..." />
      </div>
    );
  }

  const stateType = startupState?.type;

  if (stateType === 'first_time') {
    return (
      <ErrorBoundary>
        <CompanySetupWizard />
      </ErrorBoundary>
    );
  }

  if (stateType === 'company_selection') {
    return (
      <ErrorBoundary>
        <CompanySelectionScreen mode="selection" />
      </ErrorBoundary>
    );
  }

  if (stateType === 'config_recovery') {
    return (
      <ErrorBoundary>
        <CompanySelectionScreen mode="recovery" />
      </ErrorBoundary>
    );
  }

  if (!needsSetup) {
    return (
      <ErrorBoundary>
        <MainLayout />
      </ErrorBoundary>
    );
  }

  return (
    <ErrorBoundary>
      <CompanySetupWizard />
    </ErrorBoundary>
  );
}

export default App;
```

- [ ] **Step 2: 在 CompanySetupWizard 底部添加"浏览导入"入口**

在 `CompanySetupWizard.tsx` 的 `<div className="mt-6 text-center text-xs"...>` 之前添加：

```tsx
        <div className="mt-4 pt-4 border-t" style={{ borderColor: 'var(--border)' }}>
          <p className="text-center text-xs mb-2" style={{ color: 'var(--text-muted)' }}>已有数据？</p>
          <button
            type="button"
            onClick={async () => {
              try {
                const result = await window.electronAPI!.showOpenDialog({
                  title: '选择公司数据目录',
                  properties: ['openDirectory'],
                });
                if (result.canceled || result.filePaths.length === 0) return;
                const validation = await window.electronAPI!.validateCompanyData(result.filePaths[0]);
                if (validation?.data?.valid) {
                  await useCompanyStore.getState().recoverCompany(result.filePaths[0]);
                } else {
                  setError(validation?.data?.error || '未在此目录中找到有效的 ComplianceVault 数据');
                }
              } catch (err: any) {
                setError(err.message || '浏览导入失败');
              }
            }}
            className="w-full py-2.5 rounded-xl text-sm font-medium transition-colors flex items-center justify-center gap-2"
            style={{
              backgroundColor: 'transparent',
              border: '1px dashed var(--border)',
              color: 'var(--text-secondary)',
              cursor: 'pointer',
            }}
          >
            <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M3 7v10a2 2 0 002 2h14a2 2 0 002-2V9a2 2 0 00-2-2h-6l-2-2H5a2 2 0 00-2 2z" />
            </svg>
            浏览并导入已有企业数据
          </button>
        </div>
```

需要在文件顶部添加 import：

```typescript
import { useCompanyStore } from '../store/companyStore';
```

注意：`useCompanyStore` 已经在文件中通过 `const { createCompany, needsSetup } = useCompanyStore();` 使用了，只需确保 `useCompanyStore` 本身也被导入即可（已经是了）。

---

## Task 9: 验证与测试

**Files:**
- No new files

- [ ] **Step 1: 运行 TypeScript 类型检查**

Run: `npx tsc --noEmit 2>&1 | Select-String -NotMatch "companyStore.*updateCompanyDataPath"`
Expected: 仅存在预先存在的 `updateCompanyDataPath` 类型错误，无新增错误

- [ ] **Step 2: 运行现有测试**

Run: `npx vitest run --reporter=verbose`
Expected: 所有现有测试通过

- [ ] **Step 3: 启动开发服务器进行手动验证**

Run: `npm run dev`
Expected: 应用启动后，如果存在公司数据目录，应显示公司选择界面而非注册界面

- [ ] **Step 4: 验证首次启动场景**

删除 `companies.json` 和公司数据目录后重启，应显示注册界面（首次设置向导）

- [ ] **Step 5: 验证恢复场景**

删除 `companies.json` 但保留公司数据目录后重启，应显示"发现已有企业数据"界面

- [ ] **Step 6: 验证正常启动场景**

保留完整配置重启，应直接进入主界面
