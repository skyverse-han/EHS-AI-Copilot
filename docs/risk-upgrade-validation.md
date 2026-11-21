# 风险报告及危险源候选验收

2026-11-15，Windows、Node 24.15.0、Electron 44.4.5。验收使用隔离 userData、合成企业和本机 HTTP 模拟服务。风险功能通过实际 Electron 页面、preload 和主进程 IPC 测试。测试入口将保存对话框的返回值限制到隔离目录内。

## 实际 Electron 结果

风险 E2E 通过 6 组测试。最终证据位于 `artifacts/risk-report-candidates/e2e-2026-11-15T12-58-17-867Z/`。

- 在仅选一个风险时通过页面导出甲企业全库报告，核对 3 个活动、2 条风险、14 条措施和 18 条排查项。接受覆盖后写出有效 PDF，取消时保留原文件字节且没有成功提示。两种既有 XLSX 逐列复读保留明细、零值和统计。两个导出流程均无同目录写入临时文件残留。
- 使用 PyMuPDF 1.28.0 提取实际 PDF，甲企业报告为 10 页 A4，保留 LEC 零值、旧文本和 JSON 数组依据、责任岗位、转义文本以及末页排查项。本机服务器未收到转义文本所含图片路径的请求。乙企业空库报告为 1 页 A4，四项计数为零且无甲企业数据，使用甲企业 ID 的异企导出请求遭拒。
- 核对甲企业首、中、末页和乙企业空库页 PNG，中文清晰，未观察到缺字或裁切。明细过页时连续显示，最后一项排查和报告页脚可见。原始 PDF、四张代表页和 `pdf-inspection.json` 随记录保留。
- 草稿活动和关闭 API 都阻止调用。实测 3 次回环 POST，输入中的活动数据仅含名称、类型及当前企业检索命中的一个条款片段。模拟响应包含未提供的法规引用或自带评分时拒绝，正式风险与审计记录保持原值。
- 正常候选在页面显示现场核实点与法规引用，生成时不写正式库，缺少任一 LEC 参数时采纳按钮保持禁用。填入 3、6、10 后保存为红色重大风险（D=180），立即刷新列表。实际 IPC 相同参数重复采纳返回同一风险，改参数或跨企业调用拒绝。重启后风险、审计快照、幂等结果及页面显示一致。

首轮脚本跳过乙企业的风险向导中间步骤而超时，保留 `freeze-risk.log` 和失败证据。随后按向导顺序点击通过，日志为 `freeze-risk-retry1.log`。最终版本增加 PDF 目标临时文件前缀核对，复验日志为 `final-risk.log`。最终运行的两个 Electron 进程均确认退出，隔离目录已删除。

## 冻结回归

下表日志均位于 `artifacts/risk-report-candidates/`。

| 命令 | 通过结果 | 日志 |
| --- | --- | --- |
| `npm run test:run` | 52 个文件、282 项 | `freeze-full-tests.log` |
| `npm run typecheck` | 退出码 0 | `freeze-typecheck.log` |
| `npm run typecheck:contracts` | 退出码 0 | `freeze-contracts.log` |
| `npm run build:app` | 退出码 0 | `freeze-build.log` |
| `npm run test:e2e:risk` | 6 组 | `final-risk.log` |
| `npm run test:e2e:ab` | 41 个检查点 | `freeze-ab.log` |
| `npm run test:e2e:c1` | 13 组 | `freeze-c1.log` |
| `npm run test:e2e:c2a` | 7 组 | `freeze-c2a.log` |

A+B 证据位于 `artifacts/ab-final-validation/2026-11-15T12-51-15-373Z/`，C1 位于 `artifacts/c1-convergence-20261108/e2e-1794747086552/`，C2a 位于 `artifacts/c2a-20261109/e2e-2026-11-15T12-51-31-451Z/`。

## Windows 成品

使用本机 Electron 44.4.5 分发和一次性 `npmRebuild=false` 参数构建 Windows x64 解包版和 NSIS，两个命令退出码均为 0。日志为 `final-unpacked.log` 和 `final-nsis.log`。包内入口及渲染资源共 13 个文件与冻结构建逐字节一致。

| 成品 | 大小 |
| --- | --- |
| `dist/win-unpacked/EHS management system.exe` | 246,033,408 字节 |
| `dist/EHS management system Setup 1.0.0.exe` | 418,353,334 字节 |

SHA-256 位于 `artifacts/risk-report-candidates/final-package-sha256.json`。真实解包版的 7 项检查通过，证据位于 `artifacts/ab-final-validation/packaged-2026-11-15T13-01-14-490Z/`，日志为 `artifacts/risk-report-candidates/final-packaged-smoke.log`。应用在独立目录首启建库，Chromium 启用离线模式后回环探针失联，应用可重载本地界面。SQLite 13.0.3 实际执行 `SELECT 1`，ONNX Runtime 1.24.3 实际加载，Electron ABI 为 149。离线向量推理所需的 tokenizer、输入映射及 pooling 未验证，界面提示回退到关键词检索。测试临时目录已清理。

本轮没有访问实际企业、调用真实模型、安装或发布应用。候选迟到响应的会话取消由定向集成测试覆盖。原风险评价表单对历史 L=0 的显示为空，PDF 和 Excel 均已验证保留数值零。
