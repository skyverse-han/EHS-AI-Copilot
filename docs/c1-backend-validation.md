# C1 后台验证（2026-11-08）

已实现固定整改契约、专用画像持久化、检查执行与来源快照、法规/检查两来源整改、revision 乐观锁、requestId 幂等、同源未关闭去重、状态与事件事务、20MB 附件校验及 SHA-256 读取/提交/关闭门禁。关闭不改原法规判定。

## 文件

- src/contracts/remediation.ts：唯一 DTO 与 strict 输入 schema；工单明细含 events/evidence。
- src/contracts/electronApi.ts、src/preload/preload.ts：11 个 API 与会话桥接。
- src/main/remediationService.ts、remediationIpc.ts：公司范围服务与统一 IPCResult/companySessionGate 注册（main.ts 最终注册由主 Agent 完成）。
- src/db/remediation.ts、init.ts：schema 8、新库/7→8 迁移沿用事务、VACUUM INTO 备份和失败回滚。
- src/main/remediationService.test.ts、remediationIpc.test.ts、src/db/dataFoundation.integration.test.ts：定向真实 SQLite 与 IPC 测试。

## 存储与恢复输入

新表 risk_company_profiles、inspection_executions、remediation_orders、remediation_requests、remediation_events、remediation_evidence。画像不与 companies 启动 seed 共用字段；名称/行业显示仍取 companies，保存画像不写 companies.json。

附件位于当前公司数据目录 evidence/remediation/<随机UUID>，没有从客户端接受绝对路径。拒绝目录/文件符号链接，校验文件大小及 SHA。移除附件使用 removed_at 软删除，正常明细与读取不可再访问，原文件保留用于审计/恢复；事件与工单不硬删除。已有备份递归打包 evidence，因此无需修改 backupService。真实 Electron、ZIP 备份与恢复验收由主 Agent/验收工作块完成，本文件不宣称已经完成这些验证。

可用测试素材：先 seedCompanyProfile，插入不合规 articles，createRemediation → start → addRemediationEvidence → submit → return → submit → close。检查来源需 dp_activities → dp_risk_items → dp_inspection_items 的同公司链，再 recordInspection(result=issue)；sourceId 使用返回 execution.id。

## 已运行

- `npx vitest run --config vitest.config.ts src/main/remediationService.test.ts src/main/remediationIpc.test.ts src/db/dataFoundation.integration.test.ts`：退出码 0，3 文件、18 测试通过。
- `npm run typecheck:contracts`：退出码 0。

覆盖：新库 schema8；7→8 失败后 schema7 与原数据保持、成功重试与备份；原有 v5 迁移/rollback 用例；画像重启且 seed 不覆盖风险资料；source 缺失、passed/issue、不合规/合规边界、检查项与风险双归属；幂等/重复创建/revision 旧写入；附件缺失/篡改/状态冻结；退回关闭事件；强制事件触发器失败导致整个状态事务回滚；移除附件软删除审计；IPC 全 channel 注册、来源校验、过期会话、strict 参数与数量。

测试仅操作独立临时目录与真实 SQLite；未访问企业生产数据、付费 AI、模型下载、安装发布。未新增依赖。Vite 的 CJS/esbuild 弃用警告不影响测试退出码。没有自行重复完整构建。
