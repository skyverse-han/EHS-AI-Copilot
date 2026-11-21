# ComplianceVault

**面向企业 EHS 管理的本地桌面工作台。** 将法规原文、条款评价、版本复核、风险分级、隐患整改、危险作业许可和安全培训放在同一个企业资料库中。

[v1.1.0 正式版](https://github.com/skyverse-han/ComplianceVault/releases/tag/v1.1.0) · [快速开始](#快速开始) · [功能说明](#功能说明) · [数据与备份](#数据与备份) · [开发与验证](#开发与验证)

ComplianceVault 使用 Electron、React、TypeScript 和 SQLite。用户在桌面端确认法规入库、采纳建议、复查整改和审核作业票。法规与业务记录按企业保存。日常录入、离线 OCR、检索、人工评价、版本比较和报告导出可以在本机完成。需要外部 AI 的环节由用户在设置中配置并启用。

## 快速开始

### Windows 安装

[下载 ComplianceVault 1.1.0 Windows x64 安装包](https://github.com/skyverse-han/ComplianceVault/releases/download/v1.1.0/ComplianceVault-1.1.0-Windows-x64-Setup.exe)

安装包是 Windows x64 的 NSIS `.exe`，按当前用户安装。登录有该仓库访问权限的 GitHub 账号，下载并运行安装器。安装后从开始菜单打开 **EHS management system**，首次使用时创建企业或选择已有企业。

- 发布源码为 [`v1.1.0` 标签](https://github.com/skyverse-han/ComplianceVault/tree/v1.1.0)，安装器大小为 218,615,731 字节。
- SHA-256 为 `951a3e76d5821bdee5f661141d30db6603c6433494ba5b8b5ca78aa9c07e3f18`。
- 该安装包未作 Authenticode 代码签名。已在 Windows x64 验证安装、首次启动、SQLite 建库及重启后读取企业资料。

### 从源码启动

当前源码主要在 Windows 上验收，验证环境使用 Node.js 24.15.0 和项目锁定的 Electron 44.4.5。先取得该仓库的访问权限，再在 PowerShell 中运行。

```powershell
git clone https://github.com/skyverse-han/ComplianceVault.git
cd ComplianceVault
git checkout v1.1.0
npm ci
npm run dev
```

开发命令会启动 Vite 和 Electron。法规导入、数据库、文件对话框和本地 OCR 通过 Electron 的主进程运行。首次打开时创建企业，填写企业名称和行业，再进入工作台。已有资料时可以选择企业，或按启动界面的提示恢复企业目录。左上角的产品名称打开模块切换菜单。

1. 在 **法规合规智能体检系统** 导入 PDF 或 DOCX。打开 **导入任务与法规搜索**，对照原文核对草稿并确认入库。
2. 打开法规进行人工评价，或查看 AI 候选。把证据挂到对应条款上，必要时从不合规条款发起整改。
3. 法规换版时，在 **法规版本** 关联新旧文件、填写效力信息、逐条复核。出报告时按业务日期确认适用版本。
4. 通过模块切换进入 **风险分级管控**、**危险作业许可管理** 或 **安全培训管理**。也可以从已有风险和整改工单发起培训。

## 功能说明

### 法规导入、离线 OCR 与人工核对

- **法规文件库**支持上传、拖放、多文件导入、EHS 分类、名称搜索、分类筛选和修改元数据。法规名称、发布机构、发布日期、生效日期和来源地址可在核对或编辑时补充。分类建议可以人工调整。
- **导入任务**保留原文件、解析状态和核对草稿。数字 PDF 提取文本，扫描 PDF 使用随源码提供的简体中文和英文 OCR 模型，DOCX 提取段落。通过页码或段落索引在核对面板查看原文。可补录、编辑、拆分、合并条款，确认后再写入正式库。
- **PDF 法条结构**按实际行和法定条号组织正文，保留条内列举和跨页续文。识别稳定的法定条结构后，目录、章标题及页脚不会被当作条款。复杂版式、低质量扫描或部分 OCR 失败时，核对界面提供提示和原文件预览。
- **原文定位**在入库条款记录来源页或段落及相应文本范围。人工重写、拆分或合并后，可重新核对来源定位。应用保存原始文件，可从导入任务或已入库条款打开。

![在源码版中核对《安全生产法》PDF、条款及来源页](docs/screenshots/pdf-import.png)

### 法规检索、评价与证据

| 能力 | 用法 |
| --- | --- |
| 全库检索 | 在法规搜索中用关键字检索条款正文、编号、标题和法规名称。可分页、限定文件并直接打开对应条款。SQLite FTS5 与普通文本检索共同支持本地查找。 |
| 条款关联 | 右侧面板根据当前条款及可配置的关键词查找关联候选。可打开尚未打开的法规并定位到相关条款。 |
| 人工评价 | 支持合规、不合规、不涉及、待确认四态，可逐条或批量处理。可记录条款备注、不合规情况、整改方案、责任人和期限。 |
| 证据附件 | 为条款添加附件和说明，查看原文件名与登记信息。证据以 ID 和哈希关联，在报告中可以回查相关记录。 |
| AI 候选 | 本地模式从现有条款中检索候选并提示复核。外部 API 模式使用已配置的服务生成结构化建议，展示相关条款、证据标识、缺失信息和建议措施。人工采纳、纠正或跳过后留下记录。 |

外部 API 的输入由业务入口决定。条款评价可使用候选条文和人工登记的证据说明，风险候选可以引用匹配条款片段，培训可以使用任务信息及本地法规摘要。使用前可先核对生成界面给出的输入范围。

### 法规版本、适用范围与报告

1. **关联版本。** 在法规版本面板选取旧版和新版，录入版本标签、文号、效力状态、失效日期与适用地区。
2. **核对差异。** 查看新增、删除、修改及待人工辨认的条款，展开新旧条款文本及引用影响。可以打开对应条款、填写复核说明和标记复核结果。
3. **确认本次适用范围。** 报告、风险候选和培训取材使用同一套日期范围规则。界面显示建议纳入、建议排除和待确认的法规。选择非建议版本，或同时选择同系列多个版本时，填写选用理由。
4. **生成并留痕。** 可生成单法规专项报告和企业整体报告。报告列明四态数量、已确认问题、评价覆盖率与计算口径，关联整改进展、来源文件与条款内容哈希，并可导出 Markdown。

法规依据日期决定使用哪个版本。合规结论读自生成报告时已保存的评价记录。历史报告可单独打开和导出。报表支持主题样式预览。

![2021 与 2026 年版《安全生产法》的第八条差异和复核说明](docs/screenshots/regulation-versions.png)

在 **法规文件** 工具栏可下载导入模板、导入 Excel 法规数据、导出法规清单或全部条款。文件快捷菜单提供单份法规的条款表、Markdown 和专项报告入口。设置了 Vault 目录后，可将法规、条款和报告输出为 Markdown 文件，用于本地笔记或文件归档。

### 风险分级管控

风险工作台依次覆盖企业信息、作业活动、危险源与风险评价、管控措施和隐患排查表。

| 环节 | 工作内容 |
| --- | --- |
| 企业画像 | 登记行业、规模、工艺、特种设备、化学品等资料，集中查阅风险标签。 |
| 作业活动 | 维护常规、非常规和应急活动，人工核对草稿并确认后供后续评价使用。 |
| 危险源与评价 | 按活动维护危险源、类别、事故类型和依据。支持人工 LEC 参数及风险分级、历史矩阵评价数据查看、人工调整与理由。启用外部 API 后，可生成候选并查看法规摘录和现场核实点。 |
| 管控措施 | 为具体风险条目维护措施、控制层级和责任角色。选用措施候选后保存其来源与引用记录。 |
| 排查项 | 按风险及选定管控措施维护排查标准、方式、频次和责任角色。可逐项核实候选，采纳后在正式排查表中使用。 |
| 导出 | 输出企业风险清单、隐患排查表 XLSX 和风险分级管控 PDF。 |

已采纳的危险源、措施和排查项可回查采纳时的法规依据日期和版本范围。危险源候选由使用者填写 L、E、C，并以保存的风险分值和等级进入台账。

![风险活动下的危险源候选、法规引用和人工 LEC 录入](docs/screenshots/risk-candidates.png)

### 检查记录与整改闭环

- 检查人员在排查项下记录检查人、结果和发现说明。记录为「发现问题」时，可以据此创建整改工单。
- 法规条款被评为不合规后，也可从条款直接发起工单。工单记录来源快照、责任人、期限、问题说明和方案。
- 工单支持开始整改、上传证据、提交复查、退回整改和通过关闭。当前版本和操作历史用于追溯；对相关条款的重新评价在法规工作台办理。
- **检查与整改**列表提供待复查、即将到期和已逾期筛选。即将到期涵盖本地今天至未来第 7 天，处理后列表与数量即时刷新。工单及附件可随企业资料备份。

![待复查、即将到期和已逾期的整改工单列表](docs/screenshots/remediation-queue.png)

### 危险作业许可和人员资质

在危险作业许可模块中维护作业类型、申请人、地点、时间范围、内容和作业人员。人员页支持维护负责人、监护人、作业人员及证书，可下载 Excel 模板、导入人员和资质，也可导出已录入数据。

作业票支持草稿、提交、人工批准或驳回、开始、暂停、恢复、取消和关闭。关键转换会记录操作人、时间、理由和资质校验快照。资质有效期须覆盖整个作业区间，并在关键状态转换时校验。冻结后的资料与人员修改走相应的生命周期规则。

辅助入口包括区域资料和地图，支持现有 CAD、图片标注和 JSON 入口；设备台账支持 JSON、CSV 及 Excel 导入，以及相应数据接口。当前可用的作业票审核流程是人工流程。作业票综合 AI 分析及通用地图导入仍是预留入口，核心许可验收以已走通的申请、资质校验和状态操作为准。

![已关闭的作业票、资质校验和操作历史](docs/screenshots/work-permit.png)

### 安全培训

从培训模块新建任务，或从风险条目和整改工单带着来源快照发起培训。可设置主题、受众、时长与侧重点。

| 阶段 | 产物 |
| --- | --- |
| 需求解析 | 学习目标、知识点和检索词。 |
| 法规资料 | 按所选日期和版本范围检索本地条款，保留条款 ID、内容哈希和引用片段。 |
| 制定大纲 | 生成可编辑的分章大纲、时长、目标和互动设计。 |
| 逐章生成 | 按章生成内容并保存检查点。任务中断后可从未完成章节继续。 |
| 导出 | ZIP 中包含可编辑的 PowerPoint、Markdown 讲稿和 JSON 题库。 |

本地取材可直接读取企业法规库。内容与题库生成需要已启用的模型服务，生成结果可以人工改稿和确认。

![已完成的安全培训任务及导出状态](docs/screenshots/training.png)

以上截图来自源码版 Electron 的隔离试用，所示企业、工单和人员为演练数据。法规示例使用公开原件。

## 数据与备份

- **企业资料隔离。** 每家企业拥有独立 SQLite 数据库与资料目录。切换企业时重新加载其资料，晚到的请求不会写入新企业界面。首次启动、企业选择与企业配置恢复有独立入口。
- **备份与恢复。** 从设置导出当前企业 ZIP。备份涵盖数据库、法规原件及关联资料，包含用于恢复检查的清单和哈希。恢复时可选择空目标位置，应用校验企业归属、数据库结构与文件内容。迁移资料前保留一份独立备份。
- **API 设置。** 可在 **设置 → API 配置** 中选择 Anthropic、OpenAI、Gemini、DeepSeek、Qwen、GLM、Kimi、MiniMax、MiMo 或自定义通道。按该通道配置支持的 API Key 或 Token Plan、模型及地址，并使用连接测试。备份会清除敏感模型凭据，恢复后应通过设置重新配置。
- **本地依赖。** 中英文 OCR 语言数据及许可随仓库保存，来源见 [OCR 数据清单](src/assets/ocr/sources.json) 和 [Apache 2.0 许可](src/assets/ocr/LICENSE)。可选 ONNX 模型文件在 `models/`，模型可用性由应用读取；本地文本检索和人工工作流可直接使用。
- **界面。** 支持深色和浅色主题、法规和报告标签页、可折叠侧栏及较长条款表的虚拟滚动。使用 `Ctrl+B`、`Ctrl+Shift+B` 控制左右栏，`Ctrl+,` 打开设置。

## 开发与验证

### 常用命令

| 命令 | 用途 |
| --- | --- |
| `npm run dev` | 启动 Vite 与 Electron 开发窗口。 |
| `npm run typecheck` | 检查应用 TypeScript 类型。 |
| `npm run typecheck:contracts` | 严格检查 IPC 契约。 |
| `npm run test:run` | 单次运行 Vitest。可在 `--` 后指定测试文件。 |
| `npm run build:app` | 生成源码版应用至 `dist/`，供 Electron 端到端验证。 |
| `npm run runtime:native` | 检查 Electron 中的 SQLite 和 ONNX 等原生运行时。 |
| `npm run rebuild:native` | 按仓库固定的 Electron 版本重建 `better-sqlite3`。 |

出现 `NODE_MODULE_VERSION` 或 SQLite 原生绑定错误时，运行 `npm run runtime:native` 检查 Electron 运行时，再按需执行 `npm run rebuild:native`。Node 侧测试和 Electron 运行分别需要对应环境的原生绑定。使用锁文件匹配项目依赖，并以 [package.json](package.json) 为版本与命令来源。

### 按业务复验

先运行 `npm run build:app`。端到端脚本会启动隔离的 Electron 窗口和临时企业资料库。

```powershell
npm run test:e2e:ab
npm run test:e2e:regulation-versions
npm run test:e2e:c1
npm run test:e2e:c2a
npm run test:e2e:risk
npm run test:e2e:risk-followup
npm run test:e2e:training-c3
node scripts/e2e-offline-ocr.mjs --source
node scripts/e2e-safety-production-law-pilot.mjs --verify-direct
```

`--verify-direct` 使用 [两版原始 PDF](artifacts/safety-production-law-pilot-20261120) 走上传、核对、入库、关联、选版和报告导出。2021 年版与 2026 年版各识别 119 条，全部 238 条的正文和来源页范围通过独立比对。两版第八条均定位至第 3–4 页，118 条相同、仅第八条有变化。[原件核验](artifacts/safety-production-law-pilot-20261120/source-validation.json) · [复验结果](artifacts/safety-production-law-pilot-20261120/direct-2026-11-21T02-10-49-115Z/result.json)

### 进程与目录

```text
Electron renderer / React / Zustand
          │
          ▼
preload / contextBridge / 类型化 IPC
          │
          ▼
Electron 主进程 / 企业会话门禁 / 业务服务
          ├── 独立企业 SQLite、原文件与证据
          ├── OCR 工作者和本地运行时
          └── 导出、Vault 同步及已配置的外部服务
```

| 目录 | 职责 |
| --- | --- |
| [src/components](src/components) 与 [src/store](src/store) | 工作台、模块界面、导航、导入及各业务状态。 |
| [src/renderer](src/renderer) | 应用入口、公司会话绑定、PDF/DOCX 文本提取与来源定位。 |
| [src/preload](src/preload) 与 [src/contracts](src/contracts) | 从界面到主进程的桥接、运行时参数和类型契约。 |
| [src/main](src/main) 与 [src/db](src/db) | 生命周期、企业切换、SQLite 迁移、检索、文件与业务持久化。 |
| [src/domain](src/domain)、[src/reasoning](src/reasoning)、[src/templates](src/templates) | 评价口径、推理实现、模型接入配置与报告模板。 |
| [scripts](scripts) 与 [docs](docs) | 源码端到端验证、演练样本说明、阶段验收与路线图。 |

更详细的维护说明见 [AGENTS.md](AGENTS.md) 和 [项目升级路线图](docs/upgrade-roadmap.md)。v1.1.0 的源码和 Windows x64 安装包均可从 [GitHub Release](https://github.com/skyverse-han/ComplianceVault/releases/tag/v1.1.0) 获取。
