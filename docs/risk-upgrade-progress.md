# 风险模块升级恢复记录

## 2026-11-15

- 用户要求继续当前计划：风险 PDF 与危险源人工采纳，不扩展到措施/排查项 AI、培训、天气等。初始 273 文件基线保留在 artifacts/risk-report-candidates（不触真实资料）。
- 恢复前只有 riskCandidates.ts 固定合同和 PDF/共享快照草稿落盘，schema仍9，未确认实现通过。上次backend/UI因额度中断。
- 恢复三个同路由 GPT-6.1 Sol/medium worker：PDF 2文件12项+typecheck，候选后台 3文件26项（真实SQLite/回环HTTP/schema9→10/幂等）+contracts，前端4文件13项+typecheck，各已正式交回。定向数量有重叠，不相加为全套。
- root完成main真实PDF保存（原子写/文件扩展名/对话框取消/发送窗口关闭或会话变化信号）及候选IPC注册。只复用已装依赖，维持C2a Excel临时文件语义；仍不访问真实AI/企业库、不安装发布。
- 三块当前冻结。复用risk_pdf_resume做独立真实Electron流程/多页及空库PDF样张和PNG/回环AI，随后必要A+B/C1/C2a回归与现有一次性本机ElectronDist/prebuilt打包。唯一risk_upgrade_review只读运行，不重复审查。真正端到端与新包还待结果，不把定向通过当已完成。

## 冻结版本验收与打包

- 最终源码应用构建、两套类型检查及全套 52 文件/282 测试已实际通过，日志 freeze-*.log。真实风险 6 组通过，甲 PDF 10 页 A4、乙空库 1 页，两个既有 XLSX 回读、PDF 覆盖/取消、转义、受控模型 3 请求、严格拒绝坏引用/模型评分、人工 D=180 采纳、跨企业/重启/幂等。root 直接读取 e2e-2026-11-15T12-50-46-688Z/result.json 与日志并查看四张代表页 PNG。AB41、C113、C2a7 均通过。
- 唯一只读审查已 FINAL，无生产阻塞；指出 harness PDF 临时文件前缀应为 `.cv-pdf-`，已交 QA 补断言并仅重跑新 risk E2E。主窗口关闭时序只由模拟取消/静态-path验证，不冒充真实E2E。
- 最新 Windows 一次性本地 ElectronDist/prebuilt 打包已获 root 冻结许可，待实际 unpacked/NSIS/packaged 结果。保留历史通过及失败证据，不改生产不重跑旧套件；无实际企业数据/真实模型使用。

## 2026-11-15 正式完成

- 补 `.cv-pdf-` 断言后新风险 E2E 再次 6 组通过，`final-risk.log`，最终 `e2e-2026-11-15T12-58-17-867Z/result.json` exit0、pageErrors/dialogErrors皆空。root查看最新四张代表页，10页与1页样张均保留。两个实际测试进程退出、隔离目录清理。无生产变更，不重复其他已通过测试。
- QA 已 FINAL。最终 unpacked、NSIS 与包内7项 smoke 均 exit0；实测离线探针、本地重载、首启建库、SQLite SELECT1/ONNX加载。包内13个入口/资源与冻结build逐字节一致，SHA清单 final-package-sha256.json；NSIS418353334字节。未安装发布、未访问实企DB/真实provider。
- 最终报告 `docs/risk-upgrade-validation.md`。本轮风险PDF及危险源人工采纳范围完成。措施/排查项建议生成等后续能力没有混入本轮。
