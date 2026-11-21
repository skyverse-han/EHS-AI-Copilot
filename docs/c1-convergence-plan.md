# 下一轮收敛：C1 整改闭环与全库关联

日期：2026-11-08。用户已要求实施；此文件是接口和恢复记录，不是审批节点。

## 范围

1. 修复许可 AI 失败污染状态，并给已有许可提交/审核添加后端状态门禁。
2. 企业风险画像持久化；检查执行记录与法规不合规均能建立整改工单；附件、提交复查、通过/退回和操作历史形成闭环。
3. 右侧关联使用当前企业全库检索，隔离企业/条款异步请求；搜索索引改为写入增量维护，保留重建与中文短词回退。

不扩展 OCR/embedding、法规版本、培训、多人认证、自动审批，不升级依赖。不修改实际企业数据库、不安装/发布、不提交 Git。

## C1 固定接口（统一 IPCResult，走现有 company session）

新 `src/contracts/remediation.ts` 是唯一 DTO/schema 来源。backend 独占该文件和 ElectronAPI/preload 接线，frontend 仅导入。

- `getRiskCompanyProfile()` / `saveRiskCompanyProfile(profile)`：profile `{id,name,industry,scale,processDesc,specialEquipment:string[],chemicals:string[],riskTags:string[]}`。id 必须是当前公司；专门的持久记录不被启动 seed 覆盖；名称/行业显示沿用公司配置，保存风险资料不偷偷改公司配置。
- `recordInspection(input)`：`{inspectionItemId:number,result:'passed'|'issue',inspector:string,note:string,inspectedAt?:number}`，返回 InspectionExecution。issue 必须描述发现；来源检查项/风险归属当前公司；保存当时来源快照。
- `listInspectionExecutions()`：当前公司执行记录，最新优先，有界列表。
- `createRemediation(input)`：`{requestId:string,sourceKind:'article'|'inspection',sourceId:string,title:string,description:string,responsiblePerson:string,deadline:string,plan:string,actor:string}`。article 必须真实不合规，inspection 必须真实 issue；sourceId 的检查来源是 execution.id，不是模板 id。返回 RemediationOrder。
- `listRemediations()` / `getRemediation(id)`：当前公司工单，明细含 `events`/`evidence`，有界列表；不存在/其他公司 ID 返回业务失败。
- `transitionRemediation(input)`：`{id:string,expectedRevision:number,action:'start'|'submit'|'close'|'return',actor:string,note:string}` 返回新明细。
- `addRemediationEvidence({orderId,expectedRevision,fileName,bytes:Uint8Array,note?})` / `removeRemediationEvidence({id,expectedRevision})` 返回新工单明细；`readRemediationEvidence(id)` 返回 `{fileName,bytes:Uint8Array,sha256}`。20MB 上限、随机 ID、受控 evidence 子目录、SHA-256 校验，不开放任意路径或内嵌执行。

RemediationOrder 基础字段：`id,companyId,sourceKind,sourceId,sourceSnapshot,title,description,responsiblePerson,deadline,plan,status,revision,createdAt,updatedAt`；明细 `events,evidence`。事件 `id,actor,action,note,fromStatus,toStatus,createdAt`；证据 `id,orderId,fileName,sha256,byteSize,note,createdAt`。InspectionExecution 字段 `id,companyId,inspectionItemId,result,inspector,note,inspectedAt,sourceSnapshot`。sourceSnapshot 用可展示的 `{title,content,...}` 保存当时原文，不依赖源记录永远存在。

## 状态与安全规则

状态 `open`（待整改）、`in_progress`（整改中）、`pending_review`（待复查）、`closed`（已关闭）。创建时已指定责任人，故 open 显示待整改。open→start→in_progress→submit→pending_review；pending_review→close→closed 或 return→in_progress。提交必须有非空完成说明与至少一个实际存在且 SHA 匹配的附件；关闭重新校验附件且有复查说明，退回必须有说明。actor 必填，仅表示本机操作记录，不冒充身份认证/电子签名。关闭工单不自动改法规评价。

全部写入验证当前公司并使用 SQLite 事务；revision 乐观锁拒绝并发旧写入。requestId 幂等，同一来源尚未关闭的工单去重。工单、检查执行、来源快照与事件持久化，不硬删历史；附件在待复查/关闭后禁止改动。期限采用真实 YYYY-MM-DD，逾期由本地日期与未关闭状态计算。

新建表随 schema7→8 迁移，包含旧版本副本迁移与回滚测试；附件放在已有备份覆盖的 evidence 目录，验证实际 ZIP/恢复包含新表与附件。

## 界面与分工

保留三栏与现有主题。风险模块增加可直接打开的“检查与整改”工作区；检查模板可记录执行结果；工单可从法规不合规条款创建。支持列表、详情、附件、状态操作、来源快照和历史；切换公司清空，晚到结果拒绝，失败不假报成功。

backend：新 contracts/main service+IPC/db migration、统一 API/preload 接线。frontend：新 workspace/store 与风险模块、InspectionTable、NonComplianceModal/ArticleTable 的最少入口、画像 store。search/permit：search.ts、graphStore/RightPanel 与许可 store/repository/main 对应处理函数。main.ts 最终 C1 注册由主 Agent 在 permit worker 释放文件后接线，避免并行写。

## 验收

实际 SQLite 的状态门禁、幂等、并发、附件篡改/缺失、公司隔离、迁移/重启；前端失败与晚到响应；全库跨法规关联及索引增量；1万/5万条款检索实测；真实隔离 Electron 走两种来源创建、提交、退回、关闭、重启和备份恢复。只调用受控测试服务，不调用真实付费 AI。

初始源文件/配置快照：`artifacts/c1-convergence-20261108/baseline-source.zip`，哈希清单及初始 Git 状态同目录。各块完成后记录实际命令、退出码与限制，不复用旧 A+B 的测试数冒充本轮结果。
