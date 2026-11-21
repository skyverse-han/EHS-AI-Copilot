# 法规导入状态转换

状态取值见 [`importJobStatusSchema`](documents.ts#L27)。下表以主进程允许的转换为准。界面入口由 [文档工作区](../components/documents/DocumentWorkspace.tsx) 和 [核对页](../components/documents/DocumentReview.tsx) 提供，异步任务由 [documentImportStore](../store/documentImportStore.ts) 编排，持久化由 [documentService](../main/documentService.ts) 执行。

表中的任务、草稿、检查点和正式法规表均位于当前企业的 `compliance-vault.db`。原件位于同一企业数据目录的 `originals/`。

| 原状态 | 新状态 | 触发者与条件 | 持久化位置及效果 |
| --- | --- | --- | --- |
| 无 | `pending` | 用户上传 PDF 或 DOCX，`beginDocumentImport` 校验原件并按企业和内容哈希查重。 | 先保存 `originals/<任务ID>.<扩展名>`，再插入 `document_import_jobs`，`attempt` 从 1 开始。 |
| `pending`、`parsing` | `parsing` | Store 上报进度或保存检查点，调用 `updateDocumentImportProgress` 或 `saveDocumentCheckpoint`，须匹配当前 `attempt`。 | 更新 `document_import_jobs` 的状态和进度或阶段。保存检查点时，在同一事务中写入 `document_import_checkpoints`。 |
| `pending`、`parsing`、`needs_review` | `needs_review` | Store 保存解析结果，或用户点击「保存核对稿」，调用 `saveDocumentDraft`，须匹配当前 `attempt`。 | 在同一事务中写入 `document_import_drafts`，并将 `document_import_jobs` 的进度设为 1。正式法规和条款要等人工确认才写入。 |
| `pending`、`parsing` | `failed` | 当前解析尝试失败，Store 调用 `failDocumentImport`。 | 在 `document_import_jobs` 记录错误并清除阶段。 |
| `pending`、`parsing`、`needs_review`、`failed`、`interrupted` | `cancelled` | 用户点击「取消」或调用方请求 `cancelDocumentImport`。任务卡片只为 `pending` 和 `parsing` 提供取消按钮。 | 通过 Store 取消时会中止本地解析或移出队列。主进程在 `document_import_jobs` 更新状态并清除阶段和错误，保留原件、草稿和检查点。 |
| `failed`、`cancelled`、`interrupted` | `pending` 或 `needs_review` | 用户点击「重试」，调用 `retryDocumentImport`。有草稿记录时直接回到待核对，否则排队解析并可复用已完成的检查点。 | 同一事务更新 `document_import_jobs`、递增 `attempt`，并从 `document_import_checkpoints` 删除未完成的记录。 |
| `needs_review` | `committing` | 用户确认入库，`commitDocumentImport` 验证当前 `attempt`、草稿及原件完整性。 | 准备事务将提交使用的草稿存入 `document_import_drafts`，并更新 `document_import_jobs`。 |
| `committing` | `completed` | 主进程正式入库事务成功。 | 同一事务写入 `regulation_files` 和 `articles`，更新检索索引和统计，并在 `document_import_jobs` 写入 `regulation_file_id` 和完成状态。 |
| `committing` | `failed` | 正式入库事务失败。 | 正式事务回滚，随后在 `document_import_jobs` 记录错误。准备事务保存的草稿保留供重试。 |
| `pending`、`parsing`、`committing` | `interrupted` | 主进程初始化企业数据库时，`recoverInterruptedDocumentImports` 恢复遗留的在途任务。 | 更新 `document_import_jobs` 的状态和错误，保留原件、草稿和检查点。 |
| `completed` | `needs_review` | 用户删除关联法规，单条删除和批量删除均走 [法规删除事务](../db/regulationFiles.ts)。 | 与删除法规同一事务更新 `document_import_jobs`，清空 `regulation_file_id`，递增 `attempt`，保留原件、草稿和检查点。 |
| `completed` | `needs_review` 或 `interrupted` | 主进程在读取、重复上传、重试或确认时发现历史任务的关联法规已不存在。有有效草稿时回到待核对，否则标记中断。 | 在 `document_import_jobs` 清空 `regulation_file_id` 并递增 `attempt`，保留已有原件、草稿和检查点。 |

- 同一企业重复上传相同内容会返回已有任务。重复取消已取消的任务，或重试仍处于待核对、已入库的任务，也会返回当前任务。重复确认仍关联正式法规的已完成任务会返回同一份法规。
- `stage` 表示细分进度。上报 `stage = 'needs_review'` 时，任务仍处于 `parsing`，直到保存草稿事务成功才进入 `needs_review`。
- 切换企业时，renderer 中止本地解析并清空工作区。主进程按企业会话限定访问范围，并对进度、检查点、草稿、解析失败和确认入库请求校验 `attempt`。旧会话或旧尝试的回调不能覆盖新状态。

行为回归见 [导入持久化测试](../main/documentService.test.ts) 和 [导入 Store 测试](../store/documentImportStore.test.tsx)。
