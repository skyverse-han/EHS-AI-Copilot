# EHS AI Copilot

**面向中国大陆企业的本地 EHS 管理工作台。** 把法规原文、条款评价、版本复核、风险分级、隐患整改、危险作业许可和安全培训放在同一套企业资料里。界面可以在简体中文和英文之间切换。

[English](README.en.md) · [v1.1.3 安装包](https://github.com/skyverse-han/EHS-AI-Copilot/releases/tag/v1.1.3) · [快速开始](#快速开始) · [功能说明](#功能说明) · [数据与备份](#数据与备份) · [开发与验证](#开发与验证)

EHS AI Copilot 使用 Electron、React、TypeScript 和 SQLite。用户在桌面端确认法规入库、采纳建议、复查整改和审核作业票。资料按企业分开保存。录入、离线 OCR、检索、人工评价、版本比较和报告导出可以在本机完成。需要外部 AI 时，在设置里配置并启用。

已发布的 1.1.3 安装包仍使用较早的产品标题。当前源码中的产品名称是 **EHS AI Copilot**，并包含界面语言切换。

## 快速开始

### Windows 安装

[下载 1.1.3 Windows x64 安装包](https://github.com/skyverse-han/EHS-AI-Copilot/releases/download/v1.1.3/ComplianceVault-1.1.3-Windows-x64-Setup.exe)

安装包是 Windows x64 的 NSIS `.exe`，按当前用户安装。安装后从开始菜单打开 **EHS management system**。首次使用时创建企业，或选择已有企业。

- 该安装包未作 Authenticode 代码签名。
- 安装包文件名仍为 ComplianceVault 1.1.3。大小和 SHA-256 见对应的 GitHub Release。

### 从源码启动

当前源码主要在 Windows 上验收。验证环境使用 Node.js 24.15.0 和仓库锁定的 Electron 44.4.5。

```powershell
git clone https://github.com/skyverse-han/EHS-AI-Copilot.git
cd EHS-AI-Copilot
npm ci
npm run dev
```

开发命令会启动 Vite 和 Electron。法规导入、数据库、文件对话框和本地 OCR 由主进程处理。左上角打开模块菜单。窄窗口用顶部的「导航」「工作区」和「详情」切换面板。

1. 在 **法规合规** 中导入 PDF 或 DOCX。打开导入任务，对照原文核对草稿后再入库。
2. 对条款做人工评价，或查看 AI 候选。证据挂到条款上；不合规条款可以发起整改。
3. 换版时在 **法规版本** 中关联新旧文件并逐条复核。出报告时按业务日期确认适用版本。
4. 从模块菜单进入 **风险分级管控**、**危险作业许可** 或 **安全培训**。
5. 在 **设置 → 通用 → 界面语言** 中选择简体中文或 English。语言立即生效，并保存在本机，不写入某一家企业的数据库。

![简体中文工作台：法规文件、上传入口和分类筛选](docs/screenshots/workspace-zh.png)

## 功能说明

### 法规导入、检索与评价

- 法规库支持上传、拖放、多文件导入、EHS 分类、搜索和元数据修改。分类包括安全、环保和职业健康。
- 导入任务保留原件和核对草稿。数字 PDF 提取文本，扫描件使用随仓库提供的中英文 OCR 模型，DOCX 提取段落。确认后才写入正式法规和条款。
- 检索支持条款正文、编号、标题和法规名称，并可打开对应条款。
- 评价有合规、不合规、不涉及、待确认四态，可逐条或批量处理。
- 右侧面板按关键词查找关联条款。AI 候选需要人工采纳后才成为评价记录。

### 版本、报告与语言

1. 关联新旧版本，查看新增、删除、修改和待人工辨认的条款。
2. 报告、风险候选和培训取材使用同一套日期范围规则。
3. 可生成单份法规报告和企业整体报告，并导出 Markdown。
4. 界面语言切换后，按钮、分类、标准作业类型、状态和说明使用对应语言。企业名称、人员姓名、电话和已经保存的自由文本保持原样。

![英文设置：外观、界面语言、数据路径和置信度阈值](docs/screenshots/settings-language-en.png)

### 风险分级管控

风险工作台依次为企业资料、作业活动、危险源与风险评价、管控措施和隐患排查表。评价使用已保存的 LEC 参数。检查发现或不合规条款可以生成整改工单。工单可以开始整改、提交复查、退回和关闭。关闭工单不会自动改写条款评价。

![英文风险工作台：企业资料步骤和右侧风险信息](docs/screenshots/risk-en.png)

### 危险作业许可

模块内维护作业申请、标准作业类型、人员、证书、区域和设备。标准类型包括动火、受限空间、高处、吊装、临时用电、动土、盲板抽堵和断路，并带有风险等级说明。作业票可以草稿、提交、批准或驳回、开始、暂停、恢复、取消和关闭。证书有效期需要覆盖整个作业区间。

![英文作业类型：标准危险作业及其风险等级](docs/screenshots/permit-types-en.png)

### 安全培训

可以从培训模块新建任务，或从风险条目和整改工单带入来源。表单包括主题、受众、时长、行业和侧重点。五个阶段依次为需求解析、法规取材、大纲、分章生成和导出。导出包可以包含可编辑的 PowerPoint、讲稿和题库。内容生成依赖已启用的模型服务。

![英文培训表单：主题、受众、时长和行业](docs/screenshots/training-en.png)

以上新截图来自当前源码启动的隔离试用企业，不含真实生产数据。

## 数据与备份

- **企业隔离。** 每家企业有独立的 SQLite 数据库和资料目录。切换企业时重新加载资料，晚到的请求不会写入另一家企业。
- **备份。** 设置中可以导出当前企业的 ZIP。备份包含数据库、法规原件和关联资料。恢复前保留一份独立备份。备份会去掉模型凭据，恢复后需要重新配置。
- **API。** 设置中可选 Anthropic、OpenAI、Gemini、DeepSeek、Qwen、GLM、Kimi、MiniMax、MiMo 或自定义通道，并测试连接。
- **界面。** 支持深色和浅色主题，以及简体中文和英文。`Ctrl+B`、`Ctrl+Shift+B` 控制左右栏，`Ctrl+,` 打开设置。

## 开发与验证

| 命令 | 用途 |
| --- | --- |
| `npm run dev` | 启动 Vite 与 Electron。 |
| `npm run typecheck` | 检查应用 TypeScript。 |
| `npm run typecheck:contracts` | 严格检查 IPC 契约。 |
| `npm run test:run` | 单次运行 Vitest。 |
| `npm run build:app` | 生成供 Electron 端到端验证的 `dist/`。 |
| `npm run build` | 构建应用和安装包。 |

```text
Electron renderer / React / Zustand
          │
          ▼
preload / contextBridge
          │
          ▼
Electron 主进程 / 企业会话 / SQLite
```

维护约定见 [AGENTS.md](AGENTS.md)，排期见 [项目升级路线图](docs/upgrade-roadmap.md)。
