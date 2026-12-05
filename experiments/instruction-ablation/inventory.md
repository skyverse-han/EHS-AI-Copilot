# 说明文本盘点

仓库内没有 Cursor rules，也没有 skills。真正每次进入上下文的是 `AGENTS.md` 与 `CLAUDE.md`。其余 Markdown 只有被打开才占上下文。

分类：R 复述代码或类型；E 可以改成测试或检查；J 只能靠判断，且应保持很短；H 给人看的产品说明，不当作代理规则。

| 字节 | 文件 | 分类 |
| --- | --- | --- |
| 7623 | AGENTS.md | 命令、路径表、状态机均为 R；弃用桥、原生 external、关单不改评价为 E，已有或新增测试。保留候选只剩中文文案和“以源码为准”。 |
| 9084 | CLAUDE.md | R，且多处过时：Electron 28、6 张表、`VaultSetup.tsx`、只有两个模块。过时复述会误导。 |
| 4840 | src/contracts/document-import-states.md | R。转换已由 `documentService.test.ts` 覆盖。 |
| 16312 | README.md | H |
| 12856 | docs/upgrade-roadmap.md | H，排期给负责人。其中已完成阶段为 R。 |
| 约 16 万 | docs 下验收、进度、计划、superpowers | R。记录某日测试通过，行为已在测试和源码里。 |
| 约 8 万 | prd-part1/2/3 | R，且早于当前四模块和导入复核流程。 |
| 约 6 万 | .trae/specs 与 .trae/documents | R。已完成的代理任务单。 |
| 9679 | tasks/dual-prevention-plan.md | R |
| 9169 | optimization-log.md | H |
| 18590 | react_best_practices_report.md | H |
| 14562 | security_best_practices_report.md | H |
| 13371 | dogfood-output/report.md | H，生成物 |

`AGENTS.md` 逐条：

| 说法 | 分类 |
| --- | --- |
| 技术栈和 npm 脚本 | R，以 package.json 为准 |
| 启动分流、IPC 文件位置、业务入口表 | R，文件名本身可搜索 |
| 切企业顺序、晚到结果作废 | E，`companySession.test.ts` 与 e2e 已覆盖 |
| 导入先复核再入库 | E，`documentService.test.ts` 已覆盖 |
| `assessment_status` 为权威字段 | E，评价测试已覆盖；关单不改评价已补上 `assessment_status` 断言 |
| 三个旧作业票桥只能拒绝 | E，`executableInvariants.test.ts` 禁止业务代码调用 |
| 原生模块不要打进包 | E，同一测试检查 vite external |
| 界面用简体中文 | J |
| 非严格 TypeScript 要自己看空值 | R，tsconfig 已是事实；空值判断无法靠一条禁令替代 |

`CLAUDE.md` 没有单独的 J。过时事实按 R 删除，不改写成新的说明。
