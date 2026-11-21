# A+B 最终集成验收

验收日期：2026-10-01（Asia/Shanghai）。本记录以最后一次真实 Electron 集成运行和最后一次 packaged smoke 为准；较早的失败日志保留在 `artifacts/ab-final-validation/`，不计入通过数。

## 交付范围与最终修复

A+B 的集成范围包括：企业数据库迁移与四态评价、公司会话和 IPC 隔离、法规 PDF/DOCX 导入及可恢复草稿、来源锚点与证据附件、全库搜索、带引用的 AI 候选与人工采纳、报告/Excel、WAL 与资产备份恢复。各块冻结证据见 `ab-data-validation.md`、`ab-main-validation.md`、`ab-renderer-validation.md` 和 `ab-ai-report-validation.md`。

本轮收尾将法规列表统计和批量评价更新对齐四态领域口径，单条/批量评价方法在进入数据库前验证；首次向导恢复 ZIP 时，路径校验仅在数据库就绪后读取当前 Vault 设置，无数据库状态下仍校验允许目录、原生选择授权及符号链接边界。最后这一处修复让空 `userData` 首启恢复能够进入真实恢复流程。

验证脚本现在对真实导出的报告 Markdown 和三份 `.xlsx` 逐项核对条款总数、四态数值和合规率，并把这四个产物随结果保存。`electron-builder.yml` 使用有效的 `directories.buildResources` 配置；缺少品牌图标文件时由 Electron 使用默认图标，`productName` 和 `appId` 保持不变。

## 自动化与真实 Electron 验证

| 检查 | 结果 | 证据 |
|---|---|---|
| `npm run test:run` | 32 个文件、165 个测试通过，退出码 0。此套件在最后的冷启动路径校验修复之前运行；修复之后重新通过类型检查、应用构建和完整真实 E2E。 | `artifacts/ab-final-validation/final-suite-20261001-132240/test-run.log` |
| `npm run typecheck` | 退出码 0；冷启动路径修复后重跑。 | `artifacts/ab-final-validation/cold-restore-fix-20261001/typecheck.log` |
| `npm run typecheck:contracts` | 退出码 0。 | `artifacts/ab-final-validation/final-suite-20261001-132240/typecheck-contracts.log` |
| `npm run build:app` | 退出码 0；冷启动路径修复后重跑。 | `artifacts/ab-final-validation/cold-restore-fix-20261001/build-app.log` |
| `npm run test:e2e:ab` | 最后运行通过 41/41 检查点，退出码 0；全部使用 OS 临时目录下精确指定的隔离 `userData`，没有打开或迁移真实企业数据库。 | `artifacts/ab-final-validation/2026-10-01T06-51-39-677Z/e2e-ab-results.json`、`artifacts/ab-final-validation/report-excel-final-20261001/e2e-ab-report-excel-final-2.log` |

真实 E2E 覆盖了两页中文 PDF 的实际 PDF.js 第 2 页渲染（45,000 与 8,373 个文字像素；页画布 hash 从 `e19e2f15` 变为 `4d62b5b9`），DOCX 离线解析及段落预览，导入草稿在人工确认前不进入正式法规库，取消与重启后的任务恢复，全库检索跳转，证据附件增删读及 SHA-256，A/B 公司切换与延迟响应隔离，坏引用 AI 响应降级，以及真实备份导出、损坏包拒绝和恢复。原生文件/确认对话框只在隔离 E2E runtime 中由测试队列驱动；生产代码没有加入伪造确认开关。

报告与 Excel 统计以条款总数、合规、不合规、不涉及、未判定、合规率顺序记录：

| 实际产物/范围 | 总数 | 合规 | 不合规 | 不涉及 | 未判定 | 合规率 |
|---|---:|---:|---:|---:|---:|---:|
| 企业报告 Markdown（A 全库） | 9 | 3 | 1 | 1 | 4 | 37.5% |
| `single-file.xlsx`（DOCX） | 4 | 1 | 0 | 1 | 2 | 33.3% |
| `inventory.xlsx`（A 全库） | 9 | 3 | 1 | 1 | 4 | 37.5% |
| `all-clauses.xlsx`（A 全库） | 9 | 3 | 1 | 1 | 4 | 37.5% |

这些数值由 E2E 从生成的 Markdown 统计段和 ExcelJS 重开后的“判定统计”sheet 实际读取并逐项断言；各工作簿的“来源与AI建议”sheet 也已核验。产物在 `artifacts/ab-final-validation/2026-10-01T06-51-39-677Z/`：`enterprise-report-snapshot.md`、`single-file.xlsx`、`inventory.xlsx`、`all-clauses.xlsx`。基础数据库统计同时断言 PDF 为 `2/1/0/2`、DOCX 为 `1/0/1/2`、全库 9 条为 `3/1/1/4`。

备份阶段验证了主进程 WAL 导出没有 IPC 自锁、11 个归档成员的长度与哈希、原件/证据/Vault 资产和企业边界；取消确认不覆盖已有数据，损坏 ZIP、未来版本 ZIP 和路径穿越输入被拒绝。A 备份不包含共享 Vault 中 B 的产物。现有 `userData` 中将 A 恢复到空目标后，B 的数据库指纹保持不变。另一个完全新的 `userData` 在首次向导恢复前确认无企业、无活动 session、法规读取返回 `DB_NOT_READY`、尚无业务数据库且目标目录为空；随后通过 UI 选档和确认，恢复保留 A 的 company ID、2 部法规和 9 条款。原件 SHA-256 为 `cfcc71b7fe8a51c456ff1ac6ff904fe1d3f8fe2780289f13567a31619d58b215`，证据 SHA-256 为 `d76b839e1c3247a23217b6cf97300ba8db31def915e16894eb11d6feacd9b96f`，恢复后重新读取均与原值相同。数据库中的非密钥设置键有恢复检查；未声称 Zustand `localStorage` 中的自定义关联关键词会随数据库备份恢复。

AI 使用本机受控 provider stub：有效候选需人工采纳；恶意/不存在的引用得到 `null` 且不自动改变正式四态；第 3 个延迟请求在 A→B 切换时被 abort。此运行没有调用真实供应商或付费 API。

## Windows 打包与 packaged smoke

普通 `npm run build:unpacked` 首次触发 `better-sqlite3` 重编译时因本机没有 Visual Studio C++ 工具链失败。未安装工具链，也未强制 rebuild。随后用仅本次命令行覆盖，复用已存在且经实际 Electron 主进程验证的本机 prebuilt native 文件及 `node_modules/electron/dist`；没有把覆盖写入持久配置：

```powershell
$dist = (Resolve-Path -LiteralPath 'node_modules/electron/dist').Path
npx electron-builder --dir --publish never --config electron-builder.yml --config.npmRebuild=false --config.electronDist=$dist
npx electron-builder --win nsis --publish never --config electron-builder.yml --config.npmRebuild=false --config.electronDist=$dist
```

两条最终命令退出码均为 0。第一条生成 `dist/win-unpacked/EHS management system.exe`（246,033,408 bytes）；第二条生成 `dist/EHS management system Setup 1.0.0.exe`（418,345,397 bytes）。构建日志分别为 `artifacts/ab-final-validation/package-prebuilt-20261001/unpacked.log` 和 `nsis.log`。

实际启动 unpacked exe 的 smoke 通过 7/7 检查，退出码 0，证据位于 `artifacts/ab-final-validation/packaged-2026-10-01T06-43-48-270Z/packaged-smoke-results.json`。程序使用精确隔离的临时 `userData`；首启先确认没有企业，再在该临时目录内完成建库。`file://` renderer 资源在离线上下文重载后正常显示。辅助无 preload、无 Node 集成的隐藏窗口通过同一 Electron session 访问受控 loopback 页面：离线前页面可达，`setOffline(true)` 后 reload 得到 `ERR_INTERNET_DISCONNECTED`，服务端请求数仍为 1；主窗口随后在离线上下文重新加载 `file://` UI。模型资源文件存在，IPC 明确返回 `ready=false` 和 tokenizer/model mapping/pooling 未验证原因。包内主进程通过 `app.getAppPath()/package.json` 创建 `require`，实际从 `app.asar` 加载 `better-sqlite3` 13.0.3 并执行 `SELECT 1`，同时加载 `onnxruntime-node` 1.24.3（10 exports）；运行时为 Electron 44.4.5、Node 24.21.0、ABI 149。该结果验证模块加载，不代表本地 embedding 推理可用。

## 限制与保留的失败记录

- 默认 Electron Builder native rebuild 仍要求兼容的预编译模块或本机 C++ 工具链。成功的打包使用了 `--config.npmRebuild=false` 一次性复用 prebuilt；未来重编译/升级 Electron 时必须重新验证 ABI。首次无本地 `electronDist` 的覆盖构建等待下载 600 秒超时，失败日志保留在 `artifacts/ab-final-validation/final-suite-20261001-132240/build-unpacked-prebuilt-override.log`。
- 本次只验证 Windows x64；没有运行 macOS/Linux 构建。NSIS 安装包已生成，但没有安装、升级或卸载测试，也未验收发布证书信任；没有发布。
- ONNX runtime 可加载，但 tokenizer、输入映射和 pooling 尚未配套验证，所以本地语义 embedding 仍不可用。扫描图片 OCR/本地语言包没有纳入本次验收；没有声称 OCR 或多语 embedding 通过。
- provider 只用受控本地 stub，没有真实服务端/付费调用。
- 首次无 DB 的冷启动恢复在修复前曾因 Vault 路径读取访问未就绪数据库而失败，旧证据保留于 `artifacts/ab-final-validation/final-suite-20261001-132240/e2e-ab-cold-start-db-not-ready-19.log`。路径边界修复后的首轮 UI 等待时序失败记录仍保留在 `artifacts/ab-final-validation/cold-restore-fix-20261001/e2e-ab-cold-recovery-mainfix-20.log`；随后由最新 41/41 运行通过。报告/Excel 数值断言的第一版 harness 正则也曾失败，失败产物在 `artifacts/ab-final-validation/2026-10-01T06-50-02-944Z/`；最终结果以本文件引用的 `06-51-39-677Z` 运行及其四个实际产物为准。

最后一次 E2E 和 packaged smoke 的临时 `userData` 均由脚本在路径确认后清理；loopback 探针服务和 Electron 测试进程已关闭。NSIS、unpacked 程序、测试报告/截图以及所有恢复材料和失败日志均保留。
