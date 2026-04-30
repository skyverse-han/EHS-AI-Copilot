# ComplianceVault 开发需求文档 v4.0 — Part 1：项目基础与数据层

> 本文档为三份拆分文档之一。完整文档共三部分：
> - Part 1（本文）：项目概述、技术栈、数据流、数据模型、数据库设计
> - Part 2：功能模块详细需求（文件解析、合规评价、报告、推理引擎）
> - Part 3：UI/UX 设计规范、开发指引
>
> 跨文档引用说明：
> - Part 2 依赖本文的第五章数据模型和第七章数据库设计
> - Part 3 依赖本文的第二章技术栈和第五章数据模型
> - 三份文档共享相同的技术栈和数据结构，不可单独修改

---

## 一、项目概述

### 1.1 项目名称
AI 法规合规智能体检系统（ComplianceVault）

### 1.2 项目定位

**核心要求**：必须打包为桌面应用，通过 electron-builder 支持 Windows/macOS/Linux 分发。

借鉴 Obsidian **本地优先**架构，构建 100% 离线运行、零云端交互的企业法规合规智能体检系统。全链路 Markdown 格式存储。

**API 模式**：可选接入 Anthropic/OpenAI，默认禁用。

### 1.3 设计哲学

| Obsidian 理念 | 本系统对应 |
|--------------|----------|
| Vault | ComplianceVault（合规仓库） |
| Markdown 文件即数据 | 法规、条款、判定记录、报告均为 .md |
| 本地优先 | 100% 离线运行 |
| 数据所有权归用户 | 可自主导出、备份、迁移 |
| 插件化扩展 | 推理引擎可插拔（本地模型 / API） |
| 三栏布局 | 左侧法规管理器 + 中间条款操作区 + 右侧关系图谱 |
| 关系图谱 | 法规间引用和条款间语义关联可视化 |
| 飞书多维表格 | 条款表格化交互，行内状态选择、备注、附件 |

### 1.4 核心卖点
100% 本地离线 | Markdown 统一存储 | 双模式智能推理（本地 ONNX / API） | 推理链路可视化 | 企业级合规报告 | 全量数据追溯 | 跨平台桌面应用 | Obsidian 三栏布局 + 深色主题 | 力导向关系图谱 | 飞书多维表格式条款管理

### 1.5 目标用户
- Workshop 现场路演演示
- 中小企业合规自查

---

## 二、技术栈与依赖

### 2.1 技术栈

| 层级 | 技术选型 |
|------|---------|
| 框架 | React 18 + TypeScript（函数组件 + Hooks） |
| 桌面运行时 | Electron 28+ |
| 构建 | Vite 5 + electron-builder + vite-plugin-electron |
| 样式 | Tailwind CSS 3 |
| PDF/Word 解析 | pdfjs-dist 4 / mammoth.js |
| Markdown | markdown-it + remark |
| 本地数据库 | better-sqlite3（SQLite） |
| 文件系统 | Node.js fs/path/fs-extra |
| 本地语义模型 | onnxruntime-node（all-MiniLM-L6-v2，384维向量） |
| 日志 | electron-log |
| 进程通信 | @electron/remote |
| API 模式（可选） | @anthropic-ai/sdk |
| 图谱可视化 | react-force-graph-2d + d3-force |
| 表格组件 | @tanstack/react-table + @tanstack/react-virtual |
| 面板布局 | react-resizable-panels |

### 2.2 依赖包

```json
{
  "dependencies": {
    "react": "^18.2.0",
    "react-dom": "^18.2.0",
    "react-router-dom": "^6.20.0",
    "zustand": "^4.4.0",
    "react-window": "^1.8.0",
    "lucide-react": "^0.300.0",
    "pdfjs-dist": "^4.0.0",
    "mammoth": "^1.6.0",
    "markdown-it": "^14.0.0",
    "remark": "^15.0.0",
    "remark-parse": "^11.0.0",
    "better-sqlite3": "^11.0.0",
    "onnxruntime-node": "^1.17.0",
    "fs-extra": "^11.2.0",
    "electron-log": "^5.0.0",
    "@electron/remote": "^2.1.0",
    "react-force-graph-2d": "^1.25.0",
    "d3-force": "^3.0.0",
    "d3-zoom": "^3.0.0",
    "@tanstack/react-table": "^8.17.0",
    "@tanstack/react-virtual": "^3.5.0",
    "react-resizable-panels": "^2.0.0"
  },
  "optionalDependencies": {
    "@anthropic-ai/sdk": "^0.30.0"
  },
  "devDependencies": {
    "@types/react": "^18.2.0",
    "@types/react-dom": "^18.2.0",
    "@vitejs/plugin-react": "^4.0.0",
    "autoprefixer": "^10.4.0",
    "postcss": "^8.4.0",
    "tailwindcss": "^3.4.0",
    "vite": "^5.0.0",
    "vite-plugin-electron": "^0.28.0",
    "electron": "^28.0.0",
    "electron-builder": "^24.0.0"
  }
}
```

### 2.3 关键技术说明

**ONNX Runtime Node**：主进程运行 `all-MiniLM-L6-v2`（~80MB），生成 384 维语义向量。模型内置打包，路径 `process.resourcesPath/models/all-MiniLM-L6-v2/model.onnx`（开发回退 `app.getAppPath()/models/`），首次推理时加载，无网络依赖。用途：条款语义相似度、分类、关键信息提取。

**文件系统**：`fs`/`path`/`fs-extra` 读写，`dialog.showOpenDialog()` 选择 Vault。

---

## 三、数据流架构

### 3.1 整体数据流

```
┌──────────────────────────────────────────────────────────┐
│                  用户设备（100% 本地）                     │
│  ┌────────┐   ┌────────┐   ┌──────────────────────┐    │
│  │PDF/Word│──→│文件解析 │──→│结构化数据+MD存入Vault │    │
│  └────────┘   └────────┘   └──────────────────────┘    │
│                                │                         │
│                                ▼                         │
│  ┌────────┐   ┌────────┐   ┌──────────────────────┐    │
│  │合规报告 │←──│合规工作流│←──│条款列表+元数据(MD)   │    │
│  └────────┘   └────────┘   └──────────────────────┘    │
│       │          │                │                      │
│       ▼          ▼                ▼                      │
│  ┌──────────────────────────────────────────────────┐   │
│  │  /vault/  regulations/  assessments/             │   │
│  │           reports/       reasoning-logs/          │   │
│  └──────────────────────────────────────────────────┘   │
│       │                                                  │
│       ▼                                                  │
│  ┌──────────────────────────────────────────────────┐   │
│  │  SQLite: 法规元数据索引、条款判定索引、推理缓存    │   │
│  │  路径: app.getPath('userData')/compliance-vault.db│   │
│  └──────────────────────────────────────────────────┘   │
│  ┌──────────────────────────────────────────────────┐   │
│  │  推理引擎: A=本地ONNX模型  B=API(Anthropic/OpenAI)│  │
│  └──────────────────────────────────────────────────┘   │
└──────────────────────────────────────────────────────────┘
```

### 3.2 存储架构：SQLite 为唯一真相源

SQLite 是运行时唯一 Source of Truth，Vault 中 .md 文件仅为异步导出产物。

| 存储层 | 角色 | 用途 |
|-------|------|------|
| **SQLite** | 运行时唯一真相源 | 所有数据读写、查询、状态管理 |
| **Vault** | 异步导出/按需同步层 | 人类可读快照、跨设备迁移、版本控制 |

**写入流程**：`用户操作 → 写入 SQLite（即时） → syncToVault()（防抖 2s） → 生成 .md 写入 Vault`

```typescript
import { debounce } from 'lodash-es';
import path from 'path';
import fs from 'fs-extra';

const syncToVault = debounce(async (regulationFileId: string) => {
  const file = db.prepare('SELECT * FROM regulation_files WHERE id = ?').get(regulationFileId);
  const articles = db.prepare('SELECT * FROM articles WHERE regulation_file_id = ?').all(regulationFileId);
  const md = generateRegulationMarkdown(file, articles);
  if (vaultPath) {
    const dir = path.join(vaultPath, 'regulations');
    await fs.ensureDir(dir);
    await fs.writeFile(path.join(dir, `${file.regulation_name}.md`), md, 'utf-8');
  }
}, 2000);

const syncToVaultImmediate = async (id: string) => {
  syncToVault.cancel();
  await syncToVault(id);
};
```

**废除实时双写**：避免状态分裂；Markdown I/O 密集会阻塞 UI；防抖保证最终一致性。

---

## 四、页面结构与路由

### 4.1 三栏布局组件树

```
App
├── VaultSetup                        — 首次使用
├── MainLayout（三栏布局）
│   ├── LeftPanel (~18%)              — 法规文件管理器
│   │   ├── PanelHeader               — 工具栏
│   │   ├── FileTree (RegulationGroup/Item, StandardGroup/Item)
│   │   └── PanelFooter               — 状态栏
│   ├── CenterPanel (~50%, flex-1)    — 法规详情 + 条款操作
│   │   ├── EmptyState
│   │   └── RegulationDetail (TabBar, Header, ArticleTable, ReasoningPanel)
│   └── RightPanel (~32%)             — 关系图谱
│       └── GraphView (Toolbar, ForceGraph, Legend, StatusBar)
├── SettingsDialog
└── UploadDialog
```

### 4.2 路由设计

| 路由 | 组件 | 说明 |
|------|------|------|
| `/setup` | VaultSetup | 首次使用 |
| `/` | MainLayout | 主工作区（三栏布局） |

v3.0 路由已整合：`/regulations`→左+中面板，`/assessment`→中间面板，`/reports`→标签页/弹窗，`/reasoning`→行展开，`/settings`→SettingsDialog。

### 4.3 三栏布局尺寸规范

| 区域 | 默认宽度 | 最小宽度 | 可折叠 |
|------|---------|---------|--------|
| LeftPanel | 240px | 180px | 是（至 0px） |
| CenterPanel | flex-1 | 600px | 否 |
| RightPanel | 320px | 240px | 是（至 0px） |
| 面板分隔条 | 4px | — | — |
| 标签页栏 | 36px 高 | — | — |
| 最小窗口宽度 | 1024px | — | — |

### 4.4 面板折叠与持久化
- 左右面板一键折叠/展开（`Ctrl+B` / `Ctrl+Shift+B`）
- Zustand store 管理，持久化到 localStorage
- 面板分隔条拖拽使用 react-resizable-panels

---

## 五、数据模型定义

### 5.1 法规文件 (RegulationFile)

```typescript
interface RegulationFile {
  id: string;                    // UUID
  fileName: string;              // 原始文件名（如"网络安全法.pdf"）
  fileType: 'pdf' | 'docx';     // 文件类型
  uploadTime: number;            // 上传时间戳
  vaultFilePath: string;         // Vault 中的 .md 文件相对路径

  // 自动提取的元数据
  regulationName: string;        // 法规名称
  publishOrg: string;            // 发布机构
  publishDate: string;           // 发布日期
  effectiveDate: string;         // 生效日期
  articleCount: number;          // 条款总数

  // 统计信息
  complianceRate: number;        // 合规率（0-100）
  compliantCount: number;        // 合规条款数
  nonCompliantCount: number;     // 不合规条款数
  unjudgedCount: number;         // 未判定条款数
  autoJudgedCount: number;       // 自动判定条款数
  manualJudgedCount: number;     // 人工判定条款数
}
```

### 5.2 法规条款 (RegulationArticle)

```typescript
interface RegulationArticle {
  id: string;                    // UUID
  regulationFileId: string;      // 所属法规 ID
  articleNumber: string;         // 条款编号（如"第一条"）
  title: string;                 // 条款标题/摘要
  content: string;               // 条款正文
  contentHash: string;           // 内容哈希（用于去重和匹配）

  // 判定信息
  isCompliant: boolean | null;   // true=合规, false=不合规, null=未判定
  judgmentMethod: 'manual' | 'auto' | 'pending_review';  // 判定方式
  judgmentTime: number | null;   // 判定时间戳
  judgmentConfidence: number | null;  // 判定置信度（0-100，仅自动判定有值）

  // 不合规详情
  nonComplianceDetail?: {
    description: string;         // 不合规情况描述
    remediationPlan: string;     // 整改方法/措施
    responsiblePerson: string;   // 整改负责人
    deadline: string;            // 计划完成时间
  };

  // 推理关联
  reasoningResult?: {
    sourceArticleId: string;     // 关联的历史条款 ID
    sourceRegulationName: string;// 来源法规名称
    sourceArticleNumber: string; // 来源条款编号
    similarity: number;          // 语义相似度（0-100）
    logicChain: string;          // 推理逻辑链路描述
    confidence: number;          // 推理置信度（0-100）
    modelUsed: 'local' | 'api';  // 使用的推理模式
    timestamp: number;           // 推理时间戳
  };
}
```

### 5.3 推理日志 (ReasoningLog)

```typescript
interface ReasoningLog {
  id: string;                    // UUID
  timestamp: number;             // 推理时间戳
  targetArticleId: string;       // 目标条款 ID
  targetArticleContent: string;  // 目标条款内容摘要
  modelUsed: 'local' | 'api';   // 推理模式

  // 匹配结果
  matchedArticles: {
    articleId: string;
    regulationName: string;
    articleNumber: string;
    content: string;
    similarity: number;
    isCompliant: boolean | null;
  }[];

  // 推理结论
  conclusion: string;            // 推理结论描述
  confidence: number;            // 置信度
  logicChain: string[];          // 推理步骤列表（有序）
  requiresManualReview: boolean; // 是否需要人工复核

  // 用户操作
  userAction: 'accepted' | 'overridden' | 'skipped' | null;
  overrideValue?: boolean;       // 用户覆盖的判定值
  overrideReason?: string;       // 用户覆盖原因
}
```

### 5.4 企业信息 (EnterpriseInfo)

```typescript
interface EnterpriseInfo {
  name: string;                  // 企业名称
  industry: string;              // 所属行业
  scale: string;                 // 企业规模
  contactPerson: string;         // 联系人
  contactEmail: string;          // 联系邮箱
}
```

### 5.5 图谱节点 (GraphNode)

```typescript
interface GraphNode {
  id: string;
  label: string;
  type: 'regulation' | 'standard' | 'article' | 'keyword';
  // 法规/标准节点属性
  regulationId?: string;
  articleCount?: number;
  complianceRate?: number;
  // 条款节点属性
  articleId?: string;
  articleNumber?: string;
  status?: 'compliant' | 'non_compliant' | 'pending';
  // 关键词节点属性
  keyword?: string;
  frequency?: number;
  // 力导向布局属性
  x?: number;
  y?: number;
  fx?: number;  // 固定 x 坐标（拖拽后锁定）
  fy?: number;  // 固定 y 坐标（拖拽后锁定）
  // 视觉属性
  size: number;       // 节点大小（根据重要性动态计算）
  color: string;      // 节点颜色（根据类型和状态）
  val?: number;       // 重要性权重（影响力导向布局的引力）
}
```

### 5.6 图谱边 (GraphEdge)

```typescript
interface GraphEdge {
  source: string;     // 源节点 ID
  target: string;     // 目标节点 ID
  type: 'reference' | 'similarity' | 'keyword' | 'hierarchy';
  // reference: 法规间引用关系
  // similarity: 条款间语义相似关系（推理引擎计算）
  // keyword: 条款包含关键词关系
  // hierarchy: 法规包含条款的层级关系
  weight: number;     // 边权重（0-1，影响线条粗细和透明度）
  label?: string;     // 边标签（如"相似度 89%"）
}
```

### 5.7 图谱过滤条件 (GraphFilter)

```typescript
interface GraphFilter {
  searchText: string;                                           // 搜索文本
  nodeTypes: ('regulation' | 'standard' | 'article' | 'keyword')[];  // 节点类型过滤
  statusFilter: ('compliant' | 'non_compliant' | 'pending' | 'unjudged')[];  // 状态过滤
  minSimilarity: number;                                       // 最低相似度阈值（0-1）
  focusNodeId: string | null;                                  // 聚焦节点 ID（局部图谱模式）
  depth: number;                                               // 局部图谱展开深度（1-3）
}
```

---

## 六、Markdown 存储规范

> 本章仅保留模板结构骨架，示例内容已删除。生成 Markdown 时需严格遵循以下 frontmatter 和标题层级。

### 6.1 法规文件模板

```markdown
---
id: "uuid-xxx"
fileName: "文件名.pdf"
fileType: "pdf"
uploadTime: 1713379200000
regulationName: "法规全称"
publishOrg: "发布机构"
publishDate: "YYYY-MM-DD"
effectiveDate: "YYYY-MM-DD"
---

# 法规全称

> 发布机构：[发布机构] | 发布日期：[发布日期] | 生效日期：[生效日期]

---

## 第X条

[条款正文]
```

### 6.2 合规评价记录模板

```markdown
---
id: "uuid-xxx"
regulationFileId: "uuid-yyy"
regulationName: "法规名称"
assessmentTime: 1713379200000
enterpriseName: "企业名称"
complianceRate: 0
totalArticles: 0
compliantCount: 0
nonCompliantCount: 0
unjudgedCount: 0
---

# 合规评价记录：[法规名称]

> 评价时间：[日期] | 企业：[企业名称] | 合规率：[X]%

---

## ✅ 第X条 — 合规

**判定方式**：[manual/auto]  **判定时间**：[时间]
**推理依据**：相似条款 / 逻辑链路 / 来源

---

## ❌ 第X条 — 不合规

**判定方式**：[manual/auto]  **判定时间**：[时间]
**不合规情况**：[描述]
**整改措施**：1. [措施] 2. [措施]
**整改负责人**：[姓名]  **计划完成时间**：[日期]

---

## ⏳ 第X条 — 待人工复核

**判定方式**：auto（置信度低于阈值）  **判定时间**：[时间]
**推理依据**：[说明]
**系统推荐**：建议人工复核
```

### 6.3 合规报告模板

```markdown
---
id: "uuid-xxx"
type: "single" | "enterprise"
generatedTime: 1713379200000
---

# 合规体检报告

## 基本信息

| 项目 | 内容 |
|------|------|
| 法规名称 | [名称] |
| 发布机构 | [机构] |
| 生效日期 | [日期] |
| 评价企业 | [企业] |
| 报告生成时间 | [时间] |

## 合规总览

| 指标 | 数值 |
|------|------|
| 总条款数 | [N] |
| ✅ 合规 | [N]（[X]%） |
| ❌ 不合规 | [N]（[X]%） |
| ⏳ 未判定 | [N]（[X]%） |
| 🤖 自动判定 | [N]（[X]%） |
| 👤 人工判定 | [N]（[X]%） |

## 不合规项汇总

### 1. [条款编号] — [标题]

| 项目 | 内容 |
|------|------|
| 不合规情况 | [描述] |
| 整改措施 | [措施] |
| 负责人 | [姓名] |
| 完成时间 | [日期] |

## 整改时间线

- [ ] [日期]：[条款编号]整改（[负责人]）
```

### 6.4 推理日志模板

```markdown
---
id: "uuid-xxx"
timestamp: 1713379200000
modelUsed: "local"
targetArticleId: "uuid-aaa"
---

# 推理日志

## 基本信息

| 项目 | 内容 |
|------|------|
| 推理时间 | [时间] |
| 推理模式 | [模式] |
| 目标条款 | [法规] [条款编号] |

## 推理过程

### Step 1：语义向量计算
### Step 2：历史条款检索
### Step 3：逻辑推理
### Step 4：置信度评估

## 推理结论

> **判定结果**：[结果]（置信度 [X]%）
> **依据**：[依据]
> **来源**：[来源条款]（相似度 [X]%）

## 用户操作

- [ ] [用户操作记录]
```

---

## 七、SQLite 数据库设计

### 7.1 数据库文件位置
`app.getPath('userData')/compliance-vault.db`

### 7.2 表结构与索引

| 表名 | 主键 | 索引 |
|-------|---------|------|
| regulation_files | id | upload_time, regulation_name, compliance_rate |
| articles | id | regulation_file_id, is_compliant, judgment_method, content_hash |
| reasoning_logs | id | timestamp, target_article_id, model_used |
| reports | id | regulation_file_id, generated_time, type |
| settings | key | — |

### 7.3 数据库初始化

```typescript
import Database from 'better-sqlite3';
import path from 'path';
import { app } from 'electron';

const DB_PATH = path.join(app.getPath('userData'), 'compliance-vault.db');

// 初始化数据库
function initDB(): Database.Database {
  const db = new Database(DB_PATH);
  db.pragma('journal_mode = WAL');  // WAL 模式，提升并发读写

  // 创建法规文件表
  db.exec(`
    CREATE TABLE IF NOT EXISTS regulation_files (
      id TEXT PRIMARY KEY,
      file_name TEXT NOT NULL,
      file_type TEXT NOT NULL CHECK(file_type IN ('pdf', 'docx')),
      upload_time INTEGER NOT NULL,
      vault_file_path TEXT,
      regulation_name TEXT NOT NULL,
      publish_org TEXT,
      publish_date TEXT,
      effective_date TEXT,
      article_count INTEGER DEFAULT 0,
      compliance_rate REAL DEFAULT 0,
      compliant_count INTEGER DEFAULT 0,
      non_compliant_count INTEGER DEFAULT 0,
      unjudged_count INTEGER DEFAULT 0,
      auto_judged_count INTEGER DEFAULT 0,
      manual_judged_count INTEGER DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_reg_files_upload_time ON regulation_files(upload_time);
    CREATE INDEX IF NOT EXISTS idx_reg_files_name ON regulation_files(regulation_name);
    CREATE INDEX IF NOT EXISTS idx_reg_files_compliance ON regulation_files(compliance_rate);
  `);

  // 创建条款表
  db.exec(`
    CREATE TABLE IF NOT EXISTS articles (
      id TEXT PRIMARY KEY,
      regulation_file_id TEXT NOT NULL,
      article_number TEXT NOT NULL,
      title TEXT,
      content TEXT NOT NULL,
      content_hash TEXT,
      is_compliant INTEGER,  -- 1=合规, 0=不合规, NULL=未判定
      judgment_method TEXT CHECK(judgment_method IN ('manual', 'auto', 'pending_review')),
      judgment_time INTEGER,
      judgment_confidence REAL,
      non_compliance_description TEXT,
      non_compliance_remediation_plan TEXT,
      non_compliance_responsible_person TEXT,
      non_compliance_deadline TEXT,
      reasoning_source_article_id TEXT,
      reasoning_source_regulation_name TEXT,
      reasoning_source_article_number TEXT,
      reasoning_similarity REAL,
      reasoning_logic_chain TEXT,
      reasoning_confidence REAL,
      reasoning_model_used TEXT,
      reasoning_timestamp INTEGER,
      FOREIGN KEY (regulation_file_id) REFERENCES regulation_files(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_articles_reg_id ON articles(regulation_file_id);
    CREATE INDEX IF NOT EXISTS idx_articles_compliant ON articles(is_compliant);
    CREATE INDEX IF NOT EXISTS idx_articles_method ON articles(judgment_method);
    CREATE INDEX IF NOT EXISTS idx_articles_hash ON articles(content_hash);
  `);

  // 创建推理日志表
  db.exec(`
    CREATE TABLE IF NOT EXISTS reasoning_logs (
      id TEXT PRIMARY KEY,
      timestamp INTEGER NOT NULL,
      target_article_id TEXT NOT NULL,
      target_article_content TEXT,
      model_used TEXT NOT NULL,
      matched_articles TEXT,  -- JSON 数组
      conclusion TEXT,
      confidence REAL,
      logic_chain TEXT,  -- JSON 数组
      requires_manual_review INTEGER DEFAULT 0,
      user_action TEXT,
      override_value INTEGER,
      override_reason TEXT,
      FOREIGN KEY (target_article_id) REFERENCES articles(id) ON DELETE SET NULL
    );
    CREATE INDEX IF NOT EXISTS idx_reasoning_timestamp ON reasoning_logs(timestamp);
    CREATE INDEX IF NOT EXISTS idx_reasoning_target ON reasoning_logs(target_article_id);
    CREATE INDEX IF NOT EXISTS idx_reasoning_model ON reasoning_logs(model_used);
  `);

  // 创建报告表
  db.exec(`
    CREATE TABLE IF NOT EXISTS reports (
      id TEXT PRIMARY KEY,
      regulation_file_id TEXT,
      generated_time INTEGER NOT NULL,
      type TEXT NOT NULL CHECK(type IN ('single', 'enterprise')),
      content TEXT NOT NULL,
      FOREIGN KEY (regulation_file_id) REFERENCES regulation_files(id) ON DELETE SET NULL
    );
    CREATE INDEX IF NOT EXISTS idx_reports_reg_id ON reports(regulation_file_id);
    CREATE INDEX IF NOT EXISTS idx_reports_time ON reports(generated_time);
    CREATE INDEX IF NOT EXISTS idx_reports_type ON reports(type);
  `);

  // 创建设置表
  db.exec(`
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT
    );
  `);

  return db;
}
```
