# C1 全库关联、增量索引与许可验证

2026-11-08。本块仅使用测试创建的系统临时目录；测试后关闭连接并清除临时库，未连接真实企业数据。

## 实现

- FTS5 每个新 SQLite connection 首次使用时事务修复历史索引并安装四个持久触发器，直接 SQL insert/update/delete、法规改名和外键级联删除同步。后续搜索仅查询。原 refresh API 幂等覆盖，保留显式 rebuild；中文/标点走参数化 LIKE，保留分页。
- graphStore 调现有 searchArticles 检索当前企业全库，不依赖 renderer 条款缓存作为候选集合。当前条款仅用于提取最多8个关键词，每词200条、合并去重并排除自己、稳定排序展示100条；关键词修改立即重算，request identity 与 company session 双重隔离，失败单独显示。
- 关联点击先加载目标法规，确认目标条款存在，再切换法规并发出定位。
- AI 请求不再预写 ai_analyzing，失败不变更许可；成功只接受后端持久的 ai_completed 与匹配 report id。提交/审核由 repository 事务检查当前状态，提交验证作业类型、地点、内容、申请人及起止时间，驳回需原因；通用更新拒绝状态变更与 AI/审核字段，同状态与普通字段保存保留。

## 运行证据

- `npx vitest run src/db/dataFoundation.integration.test.ts`：exit 0，10 tests passed。
- `npx vitest run src/db/c1-search-permit.test.ts`：exit 0，4 tests passed；真实 SQLite 旧索引修复、直接写删改名、级联、同路径重开、公司换库、中文2字/分页/特殊字符、refresh幂等；许可非法转换与失败不污染。
- `npx vitest run src/store/c1-graph-permit.test.ts`：exit 0，3 tests passed；远端未缓存法规、关键词重算、条款晚到、公司晚到、服务失败与不可用AI。
- `npm run typecheck`：exit 0。

## 隔离基准

方法：真实 initDatabase 临时SQLite，事务装入相同正文的10,000或50,000条款；首次英文搜索触发一次修复；之后英文 emergency、中文 消防 各10次查询，limit50/page2，包含计数及排序。SQLite total_changes 在20次热查询前后完全相等，证明热检索未逐次重写全量索引。样本为全部命中，英文排序代价偏高；非业务分布或硬性性能承诺。

环境：Windows，Node v24.15.0，13th Gen Intel Core i7-13700KF，31.84GiB RAM。进程内高精度计时，未排除系统负载影响。

|条款数|装载ms|首次修复+查询ms|英文热查询范围ms|中文热查询范围ms|热查询次数|额外写入|
|---|---:|---:|---:|---:|---:|---:|
|10,000|66.60|37.40|17.87–18.58|1.67–1.98|20|0|
|50,000|345.90|193.98|90.83–92.87|7.36–7.75|20|0|

限制：此记录是 repository/store 与真实SQLite验证，不代表已完成真实 Electron UI 端到端或付费AI验证。全库关联是有界候选，界面明确数量上限。
