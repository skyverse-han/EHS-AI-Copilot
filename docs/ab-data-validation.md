# A6 数据基础与 B7 文档持久化验证

更新时间：2026-10-01。以下记录本工作块实际运行的命令与结果。

## 交付范围

- A6：`src/db/init.ts` 为事务化、带备份的 schema 迁移和未来版本拒绝提供实现；保留法规父子历史行；四态评价与统计分离；迁移后企业 profile 绑定会处理唯一可确认的旧数字 company owner，并执行最终外键检查；搜索索引支持参数化短词回退并跨法规更新/删除；推理日志引用保留。
- A6 后续：`src/db/reasoningLogs.ts` 保存可选 provenance；新增原子 `adoptReasoningSuggestion(logId)`，核验目标/引用快照及当前企业证据文件 hash 后，在一个事务内写人工四态、引用、accepted audit 和法规统计。
- B7：`src/contracts/documents.ts` 冻结文档、任务、来源锚点、原文、证据、搜索 DTO 及 IPC 签名；`src/main/documentService.ts` 实现带原文 hash 的幂等导入、独立草稿/检查点、attempt fencing、恢复/取消/重试、事务化 commit 和证据资产；`src/main/documentIpc.ts` 通过 session gate 与 `wrapIpcHandler` 注册 handler，并包含结构化建议采纳入口。
- `src/db/reasoningLogs.test.ts` 覆盖成功及幂等采纳、旧/空/过期引用拒绝、附件篡改拒绝和统计失败回滚。

## 实际验证

- `npx vitest run --config vitest.config.ts src/main/documentService.test.ts src/main/documentIpc.test.ts src/db/dataFoundation.integration.test.ts src/db/reasoningLogs.test.ts src/domain/compliance.test.ts`：退出码 0；5 个测试文件、24 个测试通过。包括真实临时 SQLite 的 v1/v5 迁移、失败回滚/未来版本、旧数字 owner 三表保留、四态与旧待评估统计、跨法规短词搜索增删、文档重启/取消/retry/重复 commit、公司隔离、资产 hash/path、结构化建议原子采纳与回滚。
- `npm run typecheck:contracts`：退出码 0，使用 `tsconfig.contracts.json` 的 `strict: true` 实查 `src/contracts/**/*.ts`。`documents.ts` 不再导入 `src/types/index.ts`，DTO 编译边界保持独立。
- `npx tsc --noEmit --pretty false`：最近一次退出码 1，报告两处 renderer worker 文件错误：`src/components/CenterPanel.tsx:6` 找不到 `./EmptyState`，以及 `src/store/documentImportStore.ts:131` 的 `Uint8Array<ArrayBufferLike>` 不能作为 `BlobPart`。此前 main listener 类型错误已消失；这两处已通知 renderer worker。本工作块文件没有报告类型错误。

## 尚待处理

- 剩余完整工程 typecheck 错误位于 renderer worker 的 `CenterPanel.tsx` 和 `documentImportStore.ts`，已通知对应 worker；本工作块的 targeted tests、strict DTO 检查和主进程 document/reasoning handler 已交付主代理最终整合。

## 法规删除后同原文重新导入回归（2026-10-01）

- 正式法规删除现在与关联 `completed` 导入任务的恢复状态在同一 SQLite 事务中写入：任务回到 `needs_review`、`regulation_file_id` 清空且 `attempt` 增加；原文、草稿和完成的解析检查点保留。摘要因此不再将“法规已删除”的任务报告为已入库。
- 对旧版本 `ON DELETE SET NULL` 已留下的孤立 `completed` 任务，`getDocumentImports`、`getDocumentImport`、同 hash `beginDocumentImport`、`retryDocumentImport` 和 commit 入口会按保留的合法草稿/解析状态恢复并提升 attempt。旧 attempt 的保存与 commit 回调会被拒绝。原法规仍存在时，同 hash 上传继续返回原 completed job/file，不生成第二份法规。
- 新增临时 SQLite 回归覆盖当前删除事务路径与旧孤立任务兼容路径，包括初次人工确认、删除、同 bytes 重传、保留草稿/解析 checkpoint/原文 hash、旧 attempt 拒绝、再次确认只生成一份法规，以及仍存在法规时 completed 去重。
- `npx vitest run --config vitest.config.ts src/main/documentService.test.ts`：退出码 0；1 个测试文件、8 个测试通过。
