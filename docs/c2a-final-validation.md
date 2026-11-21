# C2a 整体验收记录

最终验收日期：2026-11-12。C2a 四项已交付：人工许可全流程、计划期间资质校验、人员 XLSX 导入导出、风险清单及隐患排查表 XLSX 导出。

**最终冻结版本：49 文件 / 259 项测试通过；两套类型检查及应用构建均通过；A+B 41 项、C1 13 组、C2a 7 组真实 Electron 检查均通过；Windows 解包版 7 项实测通过，NSIS 已生成。** 下方第一轮 238 项为修复前归档，以最终冻结复验为准。root 已直接核对最终日志、结果 JSON、安装包大小/哈希清单及许可关闭历史界面截图。

测试环境为 Windows、Node 24.15.0，真实 Electron 通过 Playwright 启动。E2E 为每轮创建独立临时 userData 与合成企业，保存与打开路径限制在该目录内。备份和工作簿证据使用合成数据。

## 修复前的第一轮冻结门禁（历史归档）

| 命令 | 实际结果 | 日志 |
| --- | --- | --- |
| `npm run test:run` | 47 个文件、238 项通过，退出码 0 | `freeze-full-tests.log` |
| `npm run typecheck` | 退出码 0 | `freeze-typecheck.log` |
| `npm run typecheck:contracts` | 退出码 0 | `freeze-contracts.log` |
| `npm run build:app` | 退出码 0 | `freeze-build.log` |
| `npm run test:e2e:ab` | 41 个检查点通过，退出码 0 | `freeze-ab.log` |
| `npm run test:e2e:c1` | 13 组通过，退出码 0 | `freeze-c1.log` |

日志位于 `artifacts/c2a-20261109/`。A+B 原始证据位于 `artifacts/ab-final-validation/2026-11-11T10-30-59-148Z/`，C1 原始证据位于 `artifacts/c1-convergence-20261108/e2e-1794393059103/`。

## C2a 实际界面验证

`npm run test:e2e:c2a` 复用应用隔离入口和原生对话框队列，通过实际 React 界面和 preload/main IPC 操作。危险作业类型、草稿和风险模板通过业务 IPC 预置，人员 Excel 使用实际文件，审批和后续流转由 Playwright 点击实际界面。

初期脚本修订有首启按钮可访问名称中的动态计数、第二个企业建立后还需切换、严格 IPC 校验实际返回的错误文本，以及风险侧栏与下一步按钮名称重合。原日志和失败截图保留。修订定位后，四组验证已通过：

- 首次使用及新增公司创建两个隔离企业。
- 真实许可 UI 选择和保存白名单字段，资质为空阻断提交，伪造审核、旧版本和非法批准拒绝。
- 真实 XLSX 导入、重复幂等、非法日期和冲突批次全量回滚、资质验证及实际导出逐格复读。
- 提交、驳回、修正再提交、批准、开始、暂停、恢复、关闭全程使用实际 UI，逐步复读版本、操作事件、资质快照和人工审核摘要，拒绝冻结后和关闭后的非法操作。

第一轮风险导出前发现风险评价界面读取 SQLite 中的法规依据文本时抛出 `legalBasis.map is not a function`。失败证据位于 `artifacts/c2a-20261109/e2e-2026-11-11T10-32-41-758Z/`，命令日志 `freeze-c2a-retry4.log`，退出码 1。

## 2026-11-12 最终冻结复验

最终冻结纳入风险法规依据读取修复、许可计划时间数值校验和人员工作簿加载前的结构校验。以下日志位于 `artifacts/c2a-20261109/`。

| 命令 | 实际结果 | 日志 |
| --- | --- | --- |
| `npm run test:run` | 49 个文件、259 项通过，退出码 0 | `final-full-tests.log` |
| `npm run typecheck` | 退出码 0 | `final-typecheck.log` |
| `npm run typecheck:contracts` | 退出码 0 | `final-contracts.log` |
| `npm run build:app` | 退出码 0 | `final-build.log` |
| `npm run test:e2e:ab` | 41 个检查点通过，退出码 0 | `final-ab.log` |
| `npm run test:e2e:c1` | 13 组通过，退出码 0 | `final-c1.log` |
| `npm run test:e2e:c2a` | 7 组通过，退出码 0 | `final-c2a-retry2.log` |

A+B 原始证据位于 `artifacts/ab-final-validation/2026-11-12T11-22-13-234Z/`，C1 原始证据位于 `artifacts/c1-convergence-20261108/e2e-1794482533187/`。C2a 原始证据位于 `artifacts/c2a-20261109/e2e-2026-11-12T11-22-13-318Z/`，包括逐组结果、界面截图、真实 XLSX、备份 ZIP 和恢复核对状态。

- 创建与更新许可的数字字符串日期经 preload 和主进程校验拒绝，许可列表保持一致。实际人员导入按钮拒绝小型合并单元格工作簿，许可版本、事件、人员及证书保持原值。
- 风险评价实际显示历史文本法规依据。界面分别选中单个活动和风险，导出的两张工作簿均含当前企业的两项明细。表头、明细和统计逐格回读通过，零 LEC 保持数值零。确认覆盖普通文件后生成有效 XLSX，取消保留原字节，错误扩展名和目录目标均拒绝并保留原内容，隔离目录内无残留写入临时文件。
- 乙企业不能读取或修改甲企业许可。重启后甲企业许可的关闭状态、人员证书和历史完整。通过设置页导出真实 ZIP 并恢复到空目录，恢复后界面切回甲企业且关闭历史仍可见，九张业务表逐行相同，乙企业指纹保持一致。

`final-c2a.log` 记录 Playwright 接收 Electron 已关闭的提示时抛出协议错误。后续脚本保留提示文本断言并只处理已关闭提示的协议错误。该次进程 26412 已退出，未完成断言的风险工作簿已保留。自动审查拒绝清理这次异常退出留下的合成测试目录 `C:\Users\Administrator\AppData\Local\Temp\compliancevault-c2a-SvsJR7`，目录仍在。`final-c2a-retry1.log` 记录恢复后已切回甲企业，但测试等候的提示未捕获。最终以企业界面切换、恢复路径、数据和关闭历史验证恢复完成。

最终 C2a 运行的两个进程 24024、2212 均确认退出，隔离目录 `compliancevault-c2a-6WvuD3` 已清理。

## Windows 成品

使用本机 `node_modules/electron/dist` 和一次性的 `--config.npmRebuild=false` 参数复用预编译原生模块。解包版与 NSIS 构建分别见 `final-unpacked.log`、`final-nsis.log`，均退出码 0。包内 `app.asar` 的 `main.js`、`preload.js` 和 `index.html` 与最终构建输出逐字节一致。

| 成品 | 大小 |
| --- | --- |
| `dist/win-unpacked/EHS management system.exe` | 246,033,408 字节 |
| `dist/EHS management system Setup 1.0.0.exe` | 418,343,378 字节 |

SHA-256 清单位于 `artifacts/c2a-20261109/final-package-sha256.json`。最终 Windows 解包版 smoke 通过 7 个检查点，退出码 0。证据位于 `artifacts/c2a-20261109/packaged-2026-11-12T11-24-11-566Z/`，日志为 `final-packaged-smoke.log`。首次向导在隔离目录建库，Chromium 断网后 loopback 被阻断，`file://` 界面和本地资源可重载。Electron 44.4.5 / ABI 149 下，包内 SQLite 13.0.3 实际执行 `SELECT 1`，ONNX Runtime 1.24.3 实际加载并公开 10 个导出。应用报告本地 embedding 所需的 tokenizer、输入映射和 pooling 仍未验证。测试目录 `compliancevault-packaged-rurDtI` 已由脚本清理。

NSIS 交付验证限于 Windows x64 构建。未执行安装、发布或生产企业数据库操作。
