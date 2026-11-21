# A 主进程可靠性与 B 文档 IPC 验证

验证日期：2026-10-01。验证在当前工作区完成；测试使用 Vitest 临时目录和临时 SQLite 数据库，没有启动默认 Electron 应用，也没有对真实公司数据执行恢复。

## 已交付行为

- preload 的首个业务调用先读取公司会话，随后每次业务请求带上 `{ companyId, revision }`。主进程校验 IPC sender、会话快照、请求大小和高风险 mutation schema；切换会话时冻结新请求、取消可取消的网络任务并 drain 在途请求，失败时保留原 revision 与连接。独占备份/迁移操作可排除自己的调用，不会等待自身。
- 活动公司的切换、删除、数据目录移动、配置恢复和备份恢复在文件改动前 flush/cancel Vault 队列并关闭数据库；失败路径恢复旧连接和配置。创建额外的非活动公司、删除/移动非活动公司不会切换当前数据库。启动后按 `initDatabase → seedCompanyProfile → recoverInterruptedDocumentImports` 初始化，未成功时不开放业务 IPC。
- 备份使用当前 SQLite 连接执行一致性备份，包含法规原件、证据与 Vault 文件并生成 SHA-256 manifest。敏感凭据被清除，普通关键词设置保留。恢复先在临时目录安全解包并检查路径、类型、文件数量/大小、manifest、SQLite 完整性和 schema 版本，再由原生对话框确认目标后替换；失败回滚。迁移恢复保留包内公司 ID，并注册到用户明确选择的新位置；与已有公司 ID 冲突时拒绝。
- Vault 同步按公司和文件隔离排队；flush 会持续处理排空期间到达的新任务，错误任务不会静默丢失。退出时先 flush，再关闭数据库。
- B 的文档 handlers 已注册到主进程，复用统一 IPC wrapper、入口 schema 和当前公司 gate。`adoptReasoningSuggestion` 通过单个 handler 调用数据层原子事务。
- 尚无实现的人员 Excel、AI 分析和工厂地图导入 handler 明确返回 `FEATURE_UNAVAILABLE`，不会伪报成功。

## 验证证据

| 检查 | 结果 |
| --- | --- |
| `npx vitest run --config vitest.config.ts src/main/configManager.test.ts src/main/sessionGate.test.ts src/main/vaultSync.test.ts src/main/backupService.test.ts src/main/documentService.test.ts src/main/documentIpc.test.ts src/db/dataFoundation.integration.test.ts src/db/reasoningLogs.test.ts src/domain/compliance.test.ts src/utils/pathSecurity.test.ts src/renderer/api/companySession.test.ts` | 退出码 0；11 个文件、49 个测试通过。覆盖配置写入失败时的公司切换/移动/删除回滚、stale session、transition drain/失败回滚与 exclusive 自身无死锁；两个文件队列 flush；真实临时 WAL 数据库、资产和 hash、敏感设置清理与关键词保留、损坏/路径越界/future schema 拒绝、恢复回滚、legacy ZIP 清理；文档 IPC、reasoning log 与 recovery。 |
| `npm run typecheck -- --pretty false` | A 验收期间曾退出码 0。之后 renderer mock 类型修复期间，全量检查先只报该测试 mock 不兼容；修复后又因 AI worker 正在迁移而暂时找不到 `src/reasoning/ReasoningEngine.ts`，当前错误来自 `src/components/ReasoningTest.tsx` 与 `src/services/ReasoningService.ts` 的导入。该文件不属于 A 所有权，已交 root/AI worker，最终合并后需要重跑全量检查。 |
| `npm run typecheck:contracts` | 退出码 0；contracts 使用单独 strict TypeScript 配置。 |
| `npm run build:app` | 退出码 0；renderer、main、preload 均构建成功。构建保留 PDF worker URL、chunk size、Vite/Zod 注释和旧式动态/静态导入警告。 |

本次 `build:app` 在 AI worker 开始迁移 ReasoningEngine 之前退出码 0；未执行完整 Vitest 全量套件、Playwright Electron E2E、`build:unpacked` 或安装包构建。隔离的打包态 test-mode 和最终 Electron 纵向验收仍需后续验证。测试模式要求显式设置 `COMPLIANCE_VAULT_TEST_MODE=1` 和已验证的临时 `COMPLIANCE_VAULT_TEST_USER_DATA`，不得默认指向用户数据目录。没有重建或安装 native modules。
