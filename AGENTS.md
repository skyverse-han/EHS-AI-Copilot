# AGENTS.md

## 项目与命令

ComplianceVault 是面向企业 EHS 管理的桌面应用。技术栈为 Electron、React、TypeScript、Zustand 和 better-sqlite3。依赖版本、构建脚本和 Electron 原生模块重建命令以 [package.json](package.json) 为准。

```bash
npm run dev                 # Vite（默认端口 3000）与 Electron
npm run typecheck           # 应用 TypeScript 检查
npm run typecheck:contracts # IPC 契约的严格类型检查
npm run test:run            # Vitest 单次执行
npm run test:run -- src/db/workPermits.integration.test.ts
npm run build:app           # 构建应用，供 Electron E2E 加载
npm run build               # 构建应用和安装包
```

Vitest 使用 [vitest.config.ts](vitest.config.ts) 和 [src/test/setup.ts](src/test/setup.ts)。Electron E2E 通过 [scripts/e2e-entry.cjs](scripts/e2e-entry.cjs) 加载 `dist`，先运行 `npm run build:app`。作业许可的生命周期验收用 `npm run test:e2e:c2a`，旧审批 IPC 的兼容回归在 `npm run test:e2e:c1` 中。这两套脚本都使用临时企业和隔离的 Electron `userData`。

根目录的 `prd-part*.md` 记录早期产品设计，`docs/` 记录分阶段计划和验收。当前入口和行为以源码和相应测试为准。

## 进程与数据边界

- [src/renderer/App.tsx](src/renderer/App.tsx) 加载企业会话和启动状态。首次配置用 `CompanySetupWizard`，企业选择和配置恢复用 `CompanySelectionScreen`，就绪后由 [MainLayout](src/components/MainLayout.tsx) 根据 [uiStore](src/store/uiStore.ts) 的 `activeModule` 装配三栏界面。
- renderer 通过 [preload](src/preload/preload.ts) 暴露的 `window.electronAPI` 调用主进程。查方法签名看 [ElectronAPI](src/contracts/electronApi.ts)，查参数校验和会话门禁看 [ipcWrapper](src/main/ipcWrapper.ts)，查通道实现从 [main.ts](src/main/main.ts) 及其注册的业务 IPC 模块找起。
- 企业选择由 [companyStore](src/store/companyStore.ts) 经 preload 调用 [companyIpc](src/main/companyIpc.ts)。[主进程会话门禁](src/main/sessionGate.ts) 阻止新业务请求并等待已受理请求退出。切换依次等待 Vault 同步、取消待执行同步、关闭原库、写入目标配置并打开目标库。目标库打开失败时恢复 [企业配置](src/main/configManager.ts) 并重开原库。切换成功后才递增会话版本并通知 [renderer 会话管理](src/renderer/api/companySession.ts)，由它重置企业状态并丢弃晚到结果。回归入口是 [会话隔离测试](src/renderer/api/companySession.test.ts) 和 [目标库打开失败的 Electron E2E](scripts/e2e-c2a.mjs)。
- [initDatabase](src/db/init.ts) 负责建库、迁移和当前版本库的兼容修复。`CURRENT_SCHEMA_VERSION` 和迁移步骤都从该文件确认。修改迁移时检查备份、事务及外键行为，参考 [旧库迁移测试](src/db/dataFoundation.integration.test.ts)。

## 按业务操作找入口

| 用户操作 | 源码入口与关键行为 | 验证入口 |
| --- | --- | --- |
| 导入法规、确认入库 | [useFileUpload](src/hooks/useFileUpload.ts) 接收文件和展示进度，[documentImportStore](src/store/documentImportStore.ts) 管理队列、草稿和重试，[documentService](src/main/documentService.ts) 保存原件并提交确认结果。PDF 的离线 OCR 通过主进程 [ocrService](src/main/ocrService.ts) 执行。解析完成先进入待复核状态，确认提交后才写入正式法规与条款。[法规导入状态转换表](src/contracts/document-import-states.md) | [导入服务测试](src/main/documentService.test.ts) |
| 评价条款、生成 AI 建议 | [CenterPanel](src/components/CenterPanel.tsx) 和 [regulationStore](src/store/regulationStore.ts) 处理人工评价。[compliance.ts](src/domain/compliance.ts) 统一四态和统计，`assessment_status` 是权威字段。`is_compliant` 保留兼容投影。[ReasoningPanel](src/components/ReasoningPanel.tsx) 使用 [GroundedReasoningService](src/services/ReasoningService.ts) 生成建议，本地模式提供关键词候选与复核提示。采纳时由 [reasoningLogs](src/db/reasoningLogs.ts) 原子写入评价及采纳记录。 | [评价状态测试](src/store/regulationStore.assessmentStatus.test.tsx)、[建议生成测试](src/services/reasoningService.test.ts) |
| 搜索、查看版本、生成报告 | 全文入口是 [DocumentSearchPanel](src/components/documents/DocumentSearchPanel.tsx)，条款关联入口是 [RightPanel](src/components/RightPanel.tsx) 与 [graphStore](src/store/graphStore.ts)。[search.ts](src/db/search.ts) 提供分页检索。[regulationVersions.ts](src/db/regulationVersions.ts) 管理法规版本，[regulationScope.ts](src/db/regulationScope.ts) 计算指定日期的法规范围，[reportService](src/main/reportService.ts) 构建报告及导出快照。 | [搜索与许可集成测试](src/db/c1-search-permit.test.ts)、[法规范围测试](src/db/regulationScope.test.ts)、[报告快照测试](src/main/reportService.test.ts) |
| 风险分级、检查与整改 | [RiskControlModule](src/components/RiskControlModule.tsx) 使用 [dualPreventionStore](src/store/dualPreventionStore.ts) 管理风险资料，`dp*` IPC 是同一模块的数据入口。[RemediationWorkspace](src/components/remediation/RemediationWorkspace.tsx) 和 [remediationService](src/main/remediationService.ts) 管理检查与整改。关闭工单只推进工单状态，条款重新评价走评价入口。 | [风险资料测试](src/store/dualPreventionProfile.test.ts)、[整改流转测试](src/main/remediationService.test.ts) |
| 提交、批准或驳回作业票 | [WorkPermitCenterPanel](src/components/workpermit/WorkPermitCenterPanel.tsx) 调 [workPermitStore.transitionPermit](src/store/workPermitStore.ts)，经 `transitionWorkPermitLifecycle` IPC 进入 [workPermits.ts](src/db/workPermits.ts)。提交时携带票据 ID、操作、`expectedRevision`、操作人和说明。状态、版本和事件历史由数据库事务更新。 | [面板测试](src/components/workpermit/WorkPermitCenterPanel.test.tsx)、[IPC 参数测试](src/main/workPermitIpc.test.ts)、[生命周期集成测试](src/db/workPermits.integration.test.ts) |
| 生成安全培训内容 | [SafetyTrainingCenterPanel](src/components/safety-training/SafetyTrainingCenterPanel.tsx) 使用 [safetyTrainingStore](src/store/safetyTrainingStore.ts) 编排五个生成阶段。[trainingC3Ipc](src/main/trainingC3Ipc.ts) 提供法规来源采集和章节保存入口，[safetyTraining.ts](src/db/safetyTraining.ts) 持久化任务。章节检查点用于中断后的恢复。 | [培训 Store 测试](src/store/safetyTrainingStore.test.ts)、`npm run test:e2e:training-c3` |

作业票的旧 `submitWorkPermit`、`approveWorkPermit`、`rejectWorkPermit` 桥接方法及对应 IPC 通道保留弃用错误响应。业务代码统一调用 `transitionWorkPermitLifecycle`。基本资料修改走 `updateWorkPermit`，审批状态变更走生命周期操作。

## 开发约定

- UI 文案和代码注释使用简体中文。继续沿用 Tailwind 和 [src/renderer/index.css](src/renderer/index.css) 中的主题变量。
- `@/` 指向 `src/`。应用 TypeScript 配置允许非严格模式，IPC 严格检查使用 [tsconfig.contracts.json](tsconfig.contracts.json)。
- 主进程和 preload 构建入口以及原生依赖的 external 配置见 [vite.config.ts](vite.config.ts)。
- 新增企业数据操作时沿用现有 IPC 校验和会话边界。跨异步等待后更新界面前核对请求所属企业。主进程文件操作沿用现有路径校验。
