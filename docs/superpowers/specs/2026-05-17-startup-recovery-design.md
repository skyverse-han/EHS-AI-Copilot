# ComplianceVault 启动恢复与公司数据自动发现设计

## 问题背景

应用在开发阶段经历较大重构后，重新启动时会直接回退到初始注册界面，而非默认登录到已创建公司的主界面。根本原因：

1. `needsSetup` 布尔值无法表达"配置丢失但数据存在"的中间状态
2. 公司数据目录没有标识文件，完全依赖 `companies.json` 映射
3. `CompanySetupWizard` 只提供创建新公司入口，没有恢复已有数据的途径
4. 没有数据库 schema 版本管理机制，重构后可能无法正确读取旧数据

## 设计目标

- 启动时自动检测本地是否存在已创建的公司数据
- 若存在历史数据，提供选择已有公司或创建新公司的选项
- 支持手动浏览导入已有公司数据
- 实现数据迁移机制，确保版本更新后兼容历史数据
- 保留路径记忆功能，避免重复选择

---

## 1. 数据目录标识：`.compliance-vault` 元数据文件

### 1.1 文件格式

在每个公司数据目录根目录下创建 `.compliance-vault` 标识文件：

```json
{
  "version": 1,
  "companyId": "company-1700000000-a1b2c3d4",
  "companyName": "XX科技有限公司",
  "industry": "信息技术",
  "createdAt": 1700000000000,
  "schemaVersion": 1
}
```

| 字段 | 类型 | 说明 |
|------|------|------|
| `version` | number | 标识文件自身格式版本，当前为 1 |
| `companyId` | string | 公司唯一 ID，与 `companies.json` 中一致 |
| `companyName` | string | 公司名称，用于恢复时展示 |
| `industry` | string | 行业信息 |
| `createdAt` | number | 创建时间戳（毫秒） |
| `schemaVersion` | number | 数据库 schema 版本号，用于迁移判断 |

### 1.2 自动发现机制

主进程启动时，若 `companies.json` 读取失败或为空，执行扫描：

1. 扫描默认路径 `{userData}/companies/` 下所有子目录
2. 检查每个子目录是否包含 `compliance-vault.db` + `.compliance-vault`
3. 收集有效目录，解析 `.compliance-vault` 获取公司元数据
4. 返回发现结果给渲染进程

### 1.3 一次性迁移

对已有公司数据目录（缺少 `.compliance-vault`），在 `initDatabase` 时自动补充创建：

- 优先从 `companies.json` 中读取对应公司信息写入标识文件
- 若 `companies.json` 不可用，从数据库 `settings` 表推断信息，`companyId` 使用目录名哈希生成

---

## 2. 主进程增强启动逻辑

### 2.1 启动状态枚举

将 `needsSetup: boolean` 扩展为丰富的启动状态：

```typescript
type StartupState =
  | { type: 'loading' }
  | { type: 'ready' }
  | { type: 'first_time' }
  | { type: 'company_selection'; companies: DiscoveredCompany[] }
  | { type: 'config_recovery'; companies: DiscoveredCompany[] }
```

### 2.2 发现公司数据类型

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
```

### 2.3 新启动流程

```
app.whenReady()
  │
  ├─ 1. 尝试 readConfig()
  │   ├─ 成功且有活跃公司 → 检查 dataPath 有效性
  │   │   ├─ 有效 → initDatabase() → StartupState = 'ready'
  │   │   └─ 无效 → 从公司列表中筛选有效公司
  │   │       ├─ 有其他有效公司 → StartupState = 'company_selection'
  │   │       └─ 无有效公司 → 进入步骤 2
  │   ├─ 成功但无活跃公司（有公司列表）→ StartupState = 'company_selection'
  │   └─ 失败或为空 → 进入步骤 2
  │
  ├─ 2. scanForCompanyData() 扫描默认路径
  │   ├─ 发现有效目录 → StartupState = 'config_recovery'
  │   └─ 未发现 → StartupState = 'first_time'
  │
  └─ 3. createWindow() → 将 StartupState 传给渲染进程
```

### 2.4 新增 IPC Handler

| Channel | 功能 |
|---------|------|
| `get-startup-state` | 返回当前启动状态（替代 `needs-setup`） |
| `scan-company-data` | 手动触发扫描指定路径，返回 `DiscoveredCompany[]` |
| `recover-company` | 从已发现的公司数据恢复到 `companies.json` 并初始化数据库 |
| `validate-company-data` | 验证指定目录是否包含有效的公司数据，返回校验结果 |

### 2.5 恢复配置流程

1. 验证数据目录完整性（`compliance-vault.db` 存在且可读）
2. 检查 `schemaVersion`，必要时执行迁移
3. 重建 `companies.json` 条目（从 `.compliance-vault` 读取元数据）
4. 设置为活跃公司
5. `initDatabase(dataPath)` 初始化数据库
6. 返回 `StartupState = 'ready'`

---

## 3. 前端启动界面改造

### 3.1 App.tsx 条件渲染

```
App.tsx
  │
  ├─ companyLoading → <LoadingSpinner />
  │
  ├─ startupState === 'first_time'
  │   → <CompanySetupWizard mode="create" />
  │     底部有"浏览导入已有数据"链接
  │
  ├─ startupState === 'company_selection'
  │   → <CompanySelectionScreen />
  │     显示已注册公司列表 + 创建新公司入口
  │
  ├─ startupState === 'config_recovery'
  │   → <CompanySelectionScreen mode="recovery" />
  │     显示已发现的公司数据 + 创建新公司 + 浏览导入
  │
  └─ startupState === 'ready' → <MainLayout />
```

### 3.2 CompanySelectionScreen 组件

新增核心组件，用于展示已发现的公司列表：

- 公司卡片列表：显示公司名称、行业、创建时间、数据路径
- 点击卡片直接进入该公司主界面
- "浏览导入已有数据"按钮：打开文件选择器选择数据目录
- "创建新公司"按钮：切换到 `CompanySetupWizard`
- "记住选择"复选框：下次自动进入该公司

### 3.3 CompanySetupWizard 改造

在现有向导底部添加"已有数据？"区域：

- "浏览并导入已有企业数据"链接
- 点击后打开文件选择器，选择数据目录
- 验证目录有效性后进入导入流程

### 3.4 浏览导入流程

1. 用户点击"浏览导入" → `showOpenDialog({ properties: ['openDirectory'] })`
2. 选择目录后 → IPC 调用 `validate-company-data` 验证目录
3. 目录本身是有效公司数据 → 显示确认对话框
4. 目录下有多个公司子目录 → IPC 调用 `scan-company-data` 扫描子目录 → 显示列表供选择
5. 目录无效 → 显示"未找到有效数据"错误提示
6. 确认导入 → IPC 调用 `recover-company` → 重建配置 → 进入主界面

---

## 4. 数据迁移与版本兼容

### 4.1 数据库 Schema 版本管理

在 `settings` 表中新增 `schema_version` 键值对：

```sql
INSERT OR REPLACE INTO settings (key, value) VALUES ('schema_version', '2');
```

### 4.2 迁移链机制

```typescript
const CURRENT_SCHEMA_VERSION = 2;

const MIGRATIONS: Record<number, (db: Database) => void> = {
  1: (db) => {
    // v0 → v1: 添加分类列（现有逻辑）
  },
  2: (db) => {
    // v1 → v2: 未来的迁移
  },
};

function runMigrations(db: Database): void {
  const current = db.prepare("SELECT value FROM settings WHERE key = 'schema_version'")
    .get()?.value ?? '0';
  const version = parseInt(current, 10);
  for (let v = version + 1; v <= CURRENT_SCHEMA_VERSION; v++) {
    MIGRATIONS[v](db);
  }
  db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('schema_version', ?)")
    .run(String(CURRENT_SCHEMA_VERSION));
}
```

### 4.3 配置文件版本兼容

`readConfig()` 增加版本迁移链：

```typescript
function readConfig(): CompaniesConfig {
  const configVersion = raw.version ?? 1;
  if (configVersion < CURRENT_CONFIG_VERSION) {
    // 按版本号顺序执行迁移
  }
  raw.version = CURRENT_CONFIG_VERSION;
  return raw;
}
```

### 4.4 数据完整性校验

在 `initDatabase()` 和 `recoverCompany()` 中增加：

1. `PRAGMA integrity_check` 校验数据库文件
2. 必需表存在性检查（`regulation_files`、`articles`、`settings`）
3. Schema 版本号范围校验

---

## 5. 路径记忆与错误处理

### 5.1 CompanyInfo 扩展

```typescript
interface CompanyInfo {
  // ... 现有字段
  lastAccessedAt: number;  // 最后访问时间戳
}
```

- 每次成功进入公司主界面时更新 `lastAccessedAt`
- 启动时优先选择最近访问的公司

### 5.2 CompaniesConfig 扩展

```typescript
interface CompaniesConfig {
  version: number;
  activeCompanyId: string | null;
  companies: CompanyInfo[];
  recentPaths: string[];  // 最近使用的数据路径（最多 5 条）
}
```

- 用户通过"浏览导入"选择的路径会被记录
- 在"浏览导入"界面下方展示最近路径供快速选择

### 5.3 错误处理策略

| 场景 | 处理方式 |
|------|----------|
| `companies.json` 不存在 | 扫描默认路径 → 有数据则恢复模式，无数据则首次设置 |
| `companies.json` JSON 损坏 | 尝试从 `.tmp` 备份恢复 → 失败则扫描默认路径 |
| 活跃公司 dataPath 无效 | 移除该条目 → 扫描路径是否被移动 → 提示重新选择 |
| 数据库文件损坏 | `PRAGMA integrity_check` 失败 → 提示从备份恢复 |
| Schema 版本过旧 | 自动执行迁移链 → 迁移失败则提示版本不兼容 |
| `.compliance-vault` 缺失 | 从数据库推断信息 → 自动补充创建标识文件 |
| 用户选择目录无有效数据 | 显示"未找到有效数据" → 引导选择正确目录 |

---

## 6. 涉及文件清单

### 主进程（Main Process）

| 文件 | 改动类型 | 说明 |
|------|----------|------|
| `src/main/main.ts` | 修改 | 重构启动逻辑，新增 IPC handler |
| `src/main/configManager.ts` | 修改 | 新增扫描、恢复、标识文件管理函数 |
| `src/db/init.ts` | 修改 | 新增 schema 版本管理和迁移链 |
| `src/db/database.ts` | 修改 | 新增完整性校验函数 |

### 预加载（Preload）

| 文件 | 改动类型 | 说明 |
|------|----------|------|
| `src/preload/preload.ts` | 修改 | 暴露新 IPC API |

### 渲染进程（Renderer）

| 文件 | 改动类型 | 说明 |
|------|----------|------|
| `src/renderer/App.tsx` | 修改 | 重构条件渲染逻辑 |
| `src/store/companyStore.ts` | 修改 | 适配新启动状态，新增恢复/导入方法 |
| `src/components/CompanySetupWizard.tsx` | 修改 | 添加"浏览导入"入口 |
| `src/components/CompanySelectionScreen.tsx` | 新增 | 公司选择界面组件 |

### 类型定义

| 文件 | 改动类型 | 说明 |
|------|----------|------|
| `src/types/index.ts` | 修改 | 新增 `DiscoveredCompany`、`StartupState` 类型 |
| `src/ipc/ipcTypes.ts` | 修改 | 新增 IPC channel 常量和类型 |
