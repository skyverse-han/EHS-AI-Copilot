# C2a 实施与恢复约定

日期：2026-11-09。用户已要求实施上一轮收敛的四项工作。保留 A+B/C1，当前 baseline 在 artifacts/c2a-20261109，禁止碰真实企业数据、安装/发布、提交Git或升级依赖。

## 固定范围

许可人工审核、执行/暂停/恢复/关闭；按计划期间校验录入资质；人员及证书 XLSX 导入导出；风险清单/排查表真实 XLSX 导出。不实现 AI/天气/交叉作业/复杂地图/培训/法规版本/多人认证。

## 状态与后端规则

保留 draft/submitted/approved/rejected/cancelled 及历史 ai_analyzing/ai_completed；新增 executing/suspended/closed。主要转换：draft/rejected→submit→submitted；submitted（含历史ai_completed）→approve/reject；approved→start→executing；executing→suspend→suspended；suspended→resume→executing；executing/suspended→close→closed。开始前 draft/rejected/submitted/approved 可cancel→cancelled。所有转换要求操作人和说明，revision乐观锁，事务写状态和不可伪造的操作事件。关闭保留完成说明，不自动改变其他业务结论。

正式提交后基本资料、人员、证书不可通用修改；驳回回到 rejected 后允许修正。通用更新不得改审核/执行/状态/版本/历史字段。关闭/已发生正式流转的记录不允许通过删除接口丢失历史。新增人员/证书及导入只允许 draft/rejected，校验所属公司与父对象。创建必须当前公司，读取/写入不得返回其他公司遗留记录。

提交/批准/开始/恢复均检查必填计划、至少一名录入人员及所有人员的匹配证书。沿用现有软件规则：证书类型与作业类型名称匹配；不是法定证书分类认证。每人至少一张匹配证书覆盖整个计划开始日至结束日；需要有效的发证日/到期日和证书编号，缺失、日期颠倒、尚未生效或计划中途到期明确失败。多张证书取存在有效匹配者，其他无关过期证书不应误阻断。不要信任保存时计算的 is_valid 标志。

证书日期为自然日，按录入YYYY-MM-DD解释，覆盖到到期当天结束；计划时间是本地时刻对应毫秒，界限包含等于。开始/恢复还要求当前时刻在计划区间内。验证结果给出逐人原因及计划时间，不宣称检查了证书真实性。人工姓名只用于本机记录。

schema8→9 持久新增 revision 与事件历史（业务DTO可包含 events）；work_permits 原 status CHECK 必须真实支持新增状态，禁止仅内存状态或存成 approved 冒充执行/关闭。迁移事务/备份/回滚及 personnel/certificates/ai_reports 全部保留；已有v3/8数据库变体按实际字段迁移，旧记录保留原状态，不捏造历史审批。

## 共享接口

backend先产 src/contracts/workPermits.ts（strict，无legacy renderer依赖）。WorkPermit DTO 保持原字段，新增 revision、events（事件 id/permitId/actor/action/fromStatus/toStatus/note/createdAt，资质快照可附加）。新增 ElectronAPI `transitionWorkPermitLifecycle({id,expectedRevision,action:'submit'|'approve'|'reject'|'start'|'suspend'|'resume'|'close'|'cancel',actor,note})` 返回最新WorkPermit。现有get/create/update/人员/证书API沿用；更新/人员修改的失败要真正返错，前端不假保存/推进。新API走companySession与IPCResult；旧提交/审核接口不能成为缺少前置条件/操作人/并发检查的后门，必要时明确提示改用新流程。

Excel使用既有 `importPersonnelExcel(permitId,filePath)` 与 `exportPersonnelExcel(permitId)`，导入返回 `{addedPersonnel,addedCertificates,skippedDuplicates}`；导出返回实际路径。另两个既有风险导出API签名不变。main.ts写入仅backend拥有，Excel owner只提交独立服务及函数名，root在backend释放main后完成原placeholder接线。

## Excel约定

人员工作表“人员与资质”，列：姓名、工号、电话、角色、证书类型、证书编号、发证日期、到期日期、发证机关。一人多证多行；无证书人员可在草稿录入但不可通过资质校验。日期标准YYYY-MM-DD，可兼容真实Excel日期单元格；姓名/工号/电话/编号按文本保持前导零。仅xlsx，20MB/5000数据行上限，检查ZIP解压规模，拒绝公式/外部引用当作人员数据。

按工号（有值）识别人，否则姓名+电话+角色；同工号但姓名/角色冲突必须报错。已有人员相同才合并，证书按类型+编号并校验日期一致；同一文件重复与再次导入幂等，不覆盖不同数据。全文件验证通过再同事务写入；有错误给出行号和字段，不留半批数据。整个导入也必须受后端草稿/公司/人员锁保护。Excel owner与backend协调同一个 roster revision/event 写入入口，不绕过状态保护直写。

风险清单按当前企业全部活动/风险导出，排查表按当前企业全部检查项及其风险/活动关联导出，不限 renderer 当前选中项。包括企业、导出时间、来源ID、风险等级/评分参数、管控措施/责任岗位/频次等实际字段。统计数字从同一快照计算，与明细一致。没有数据也输出真实表头/零统计；不得虚构AI内容/法规版本。

## 分工与完成判据

backend：db/workPermits.ts、schema/init与专用migration、contracts/types/preload/electronApi、main对应许可处理函数、新service/IPC、测试。
frontend：workpermit组件与workPermitStore、risk-control中仅导出按钮的失败/取消体验及dualPreventionStore对应导出方法、测试。
excel：新 main/personnelExcel.ts、riskExcel.ts 与对应测试，仅读后端接口，不改共享db/前端/main总入口。

随后统一 tests/types/build，真实隔离Electron验证人工申请→资质阻断→修正→提交→驳回/再提交→批准→执行/暂停/恢复/关闭、重启与公司隔离、失败无假成功；真实xlsx导入/幂等/错误回滚、导出重开逐格核对；迁移/备份恢复后新历史保留。完整块后至多一次必要只读review。最后生成更新Windows包并实际隔离运行，不安装发布。
