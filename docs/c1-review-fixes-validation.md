# C1 唯一审查后窄修复验证

日期：2026-11-09。保留原有 C1 成果；本块无依赖、后台契约、许可及画像逻辑修改，无真实用户数据库访问、安装、发布或 Git 提交。

## 修复

- ArticleTable 将唯一 CreateOrder 挂载提升到稳定列表节点，通过 body portal 显示；虚拟行卸载不影响字段、来源及 requestId。换法规/企业清理表单。CreateOrder 卸载后晚回的提交结果不会关闭新表单。
- RightPanel 给每次点击分配请求序号；订阅文件、tab/module、active article 导航变化，卸载失效；loadArticles 后校验企业会话、请求序号和开始时导航上下文，随后同步执行合法导航。
- search 热路径检查四个持久触发器，避免 JS 缓存越过 SQLite rollback；正常热查询仍只读，不因外层事务对每条写入重建全库。
- 工作区中栏显示“检查与整改”，隐藏步骤计数；操作历史使用中文，关闭工单隐藏操作人/说明输入。

## 复现与验证

1. 修复前：`npx vitest run src/db/c1-search-permit.test.ts -t '旧FTS首次'`，exit 1。真实 SQLite 旧 FTS 无触发器，在外层事务首次初始化后抛错回滚，普通 SQL 更新新英文内容，另一个 FTS 英文命中避免 LIKE 兜底；实际仅返回 id=1，缺少 id=0。
2. 最终：`npx vitest run src/components/RightPanel.navigation.test.tsx src/components/table/ArticleTable.remediation.test.tsx src/db/c1-search-permit.test.ts`，exit 0，3 文件 / 14 tests passed。
3. 最终：`npm run typecheck`，exit 0。

Table 的3个挂载测试覆盖折叠行打开、body DOM、虚拟行卸载保留字段和来源、相同 requestId 重试、换公司新表单空白、旧提交晚回不关闭新表单。虚拟器在测试中控制可见行集合，实际 CreateOrder 与 store 被挂载。
RightPanel 的6个挂载测试覆盖未缓存 B → 缓存 C 正常导航 → B 晚回不会拉回，以及等待时换文件、tab、条款、企业、卸载。实际 store 订阅及 click handler 执行；仅 loadArticles 被延迟替身控制。
SQLite 5 tests 包括新增 rollback 回归、直接 SQL 增删改/rename/cascade、同路径重连、企业隔离与 10k/50k 热查询无写入检查。

未重跑全量188、AB、C1或打包；build:app 与真实 Electron UI 增补验收交 QA。UI 语义变更已 typecheck，本块不声称其真实 UI 验收。
