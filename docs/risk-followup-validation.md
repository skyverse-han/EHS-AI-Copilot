# 风险步骤主流程验收

2026-11-16 在 Windows 启动构建后的 Electron 应用，以一个合成企业和回环 AI 服务执行 `node scripts/e2e-risk-followup.mjs`。退出码为 0，页面错误和对话框错误均为 0。

- 选择已保存风险，生成管控措施候选。界面显示法规摘录，候选生成前后数据库一致。人工采纳后，正式措施关联所选风险，审计保存候选、来源快照、法规引用和哈希。
- 选择刚采纳的措施，生成并采纳排查项。正式排查项显示来源措施，审计保存措施 ID 和来源快照。风险评分保持原值，人工录入前执行记录为零。
- 从该排查项录入一次“发现问题”的检查执行。“检查与整改”显示该发现及创建整改工单入口。执行记录持久化并指向采纳的排查项。

回环服务收到两次预期请求。用只读 SQLite 核对入库结果。Electron 退出后已清理隔离数据目录。验收范围为 Electron 应用构建和上述主流程，整改工单验证到入口显示。

首次运行发现新企业漏建采纳审计表。修复并重新构建后，上述流程通过。

`npm run typecheck` 与 `npm run build:app` 均通过。另基于已验收的应用构建生成 Windows x64 NSIS 安装包；打包退出码 0，未运行安装器。日志见 `artifacts/risk-followup/build-app.log` 和 `artifacts/risk-followup/package-nsis.log`。

- [通过记录](../artifacts/risk-followup/e2e-2026-11-16T09-32-01-346Z/result.json)
- [采纳后的来源措施](../artifacts/risk-followup/e2e-2026-11-16T09-32-01-346Z/04-inspection-adopted.png)
- [检查执行与整改入口](../artifacts/risk-followup/e2e-2026-11-16T09-32-01-346Z/05-inspection-execution.png)
