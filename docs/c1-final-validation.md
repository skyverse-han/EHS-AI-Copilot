# C1 最终验证（2026-11-09）

## 结论与范围

C1 收敛实施与最终验收已完成：企业风险画像持久化、检查执行记录、法规不合规/检查发现两来源整改工单、附件与复查历史、全库关联与增量索引、许可状态门禁及 AI 失败状态保护均已交付。工单关闭不自动改变原法规评价。

最终冻结版本：**41 个测试文件 / 198 项测试通过；类型/契约/应用构建均退出0；A+B 41 项真实回归、C1 13 组真实检查、打包后离线与原生模块 7 项检查均通过；Windows unpacked 与 NSIS 构建成功。** root 已直接核对最终日志、结果 JSON 和虚拟行卸载后的表单截图。最终命令与证据见下文“唯一审查修复后的最终冻结复验”和“最终Windows成品与实际包验证”。

新增 `scripts/e2e-c1.mjs` 与 `npm run test:e2e:c1`。验收脚本仅操作精确系统临时子目录，不通过测试脚本修改生产代码、不访问实际用户库、不调用付费AI；安装包仅生成，未安装或发布。

## 修前恢复验收归档（保留历史，非最终结果）

本次续验沿用旧验收已完成的全套结果：`artifacts/c1-convergence-20261108/full-tests.log` 为39文件/188测试且 EXIT_CODE=0，`typecheck.log`、`contracts.log`、`build.log` 均 EXIT_CODE=0。没有为流程重复全套。backend/frontend/search-permit 定向测试详情见对应验证文档。

## 实际运行

- `npm run test:e2e:ab`：退出0，41 checkpoints通过，schema8/新增索引下A+B回归无失败。日志 `artifacts/c1-convergence-20261108/ab-regression-resumed.log`，截图和产物 `artifacts/ab-final-validation/2026-11-09T09-25-35-230Z`。
- `npm run test:e2e:c1`：退出0，10组真实检查通过。最终日志 `artifacts/c1-convergence-20261108/c1-e2e-final.log`；截图、DOM文本、实际备份ZIP及状态详情 `artifacts/c1-convergence-20261108/e2e-1794216862132/`。

C1 验收步骤：

1. 真实首启向导建立甲、乙企业；通过业务IPC装入不合规法规与风险模板fixture。
2. 真实法规条款UI打开创建表单，填写问题、负责人、期限、方案和记录人；开始整改。无附件时提交按钮禁用，强行调用业务IPC也返回失败。
3. 真实file input上传36字节测试证据；提交复查→退回整改→再次提交→通过关闭。API复读状态closed、revision和事件顺序create/start/add_evidence/submit/return/submit/close；读取实际附件字节并核对SHA。关闭后非法start失败且整个明细/历史不变。
4. 关闭重启保留画像、工单、事件和附件。画像使用专用持久API，UI显示专属风险标签。
5. 检查模板UI分别保存passed和issue执行记录；仅issue显示创建工单入口，填写表单后得到第二来源工单。
6. 许可AI返回FEATURE_UNAVAILABLE且许可仍draft；通用update修改status/aiReportId/reviewStatus及draft直接审核均失败。
7. 企业切换后乙无甲工单且getRemediation拒绝跨公司ID；乙无甲关联条款。晚到响应的可控竞态验证沿用frontend/search-permit定向测试，不声称此真实UI运行注入了响应延迟。
8. 甲企业新增未打开的另一法规；展开当前条款，通过关键词设置UI增加“消防”后立即检索出现关联，点击打开正确目标法规与第二条。截图06/07保留。
9. 再次关闭重启，检查执行与两来源工单均保留。
10. 真实exportData生成ZIP，经restoreBackupAsCompany恢复至空目标。比较risk_company_profiles、inspection_executions、remediation_orders、remediation_requests、remediation_events、remediation_evidence全部行逐项一致；复读附件实际字节SHA。乙六表及画像/工单/执行/法规业务指纹不变。

最终C1测试精确临时目录 `C:\Users\Administrator\AppData\Local\Temp\compliancevault-c1-IouzCN` 已删除并检查不存在；本次启动的Electron PID 12176、21808、2108均检查已退出。C1无HTTP服务。AB自身的本地stub服务及临时目录由其finally清理。未按exe名称终止进程。

## 失败证据与限制

前几轮脚本定位/fixture修订日志c1-e2e-first到sixth保留，各轮failure截图/DOM保留。原因：初始fixture需业务updateArticleStatus写入规范评价状态；风险保存IPC使用存储格式legalBasis字符串/aiAdjusted数字；许可受保护审批字段为reviewStatus；默认40关键词没有单独“消防”，故改为实际关键词设置UI添加。不掩盖失败，也不将这些harness修订记为生产缺陷。

截图已查看工单关闭详情、附件与操作历史；完整历史在可滚动中栏，未做新UI重设计。未验收OCR/本地embedding、真实付费provider、多人认证或电子签名。最终freeze后的Windows打包结果见文末。

## 唯一审查修复后的最终冻结复验（2026-11-09 17:50）

上述最初188测试/10组C1属于修前版本记录，保留原始日志。唯一审查指出并已窄修：虚拟行内表单卸载/裁切、RightPanel旧点击覆盖新导航、外层rollback撤销FTS triggers后连接cache误判。另完善工作区标题、历史动作中文及closed详情输入语义。修复责任与修前失败证据由root和c1_review_fixes记录；FTS新测试已实际修前exit1、修后通过，不声称初次流畅E2E能够发现这些边界。

最终源码freeze后统一复验结果：

|命令|结果|日志|
|---|---|---|
|npm run test:run|41 files / 198 tests，exit0|frozen-full-tests.log|
|npm run typecheck|exit0|frozen-typecheck.log|
|npm run typecheck:contracts|exit0|frozen-contracts.log|
|npm run build:app|exit0|frozen-build.log|
|npm run test:e2e:ab|41 checkpoints，exit0|frozen-ab.log|
|npm run test:e2e:c1|13组，exit0|frozen-c1.log|

日志均位于 `artifacts/c1-convergence-20261108/`。最终AB证据 `artifacts/ab-final-validation/2026-11-09T09-50-56-486Z`；最终C1证据 `artifacts/c1-convergence-20261108/e2e-1794217856444`。

C1新增真实边界验证：业务IPC加入120条fixture，普通折叠虚拟行打开表单，填写字段后滚动至底部，确认源行DOM确实卸载，标题/负责人仍保留；断言form直接挂document.body且矩形完整位于viewport，截图00已查看。法规切换通过后台真实导航元素dispatch click事件验证旧来源表单关闭；公司切换通过真实switchCompany IPC与session通知验证关闭。此两项准确称为应用导航/session边界验证，未伪称pointer能穿透modal或用户正常点击了被遮挡背景。

最终C1精确temp `C:\Users\Administrator\AppData\Local\Temp\compliancevault-c1-DWpcBT` 已删除，测试PID 26704、11156、20112均检查退出。最新AB精确temp `compliancevault-ab-final-XeMGAA` 已删除。所有核心闭环和ZIP六表/附件SHA复验仍通过。

## 最终Windows成品与实际包验证

最终freeze构建后采用已验证的本地Electron分发目录和一次性prebuilt选项，未修改永久npmRebuild配置：

```powershell
$c1ElectronDist=(Resolve-Path -LiteralPath 'node_modules/electron/dist').Path
npx electron-builder --dir --publish never --config electron-builder.yml --config.npmRebuild=false "--config.electronDist=$c1ElectronDist"
npx electron-builder --win nsis --publish never --config electron-builder.yml --config.npmRebuild=false "--config.electronDist=$c1ElectronDist"
npm run test:e2e:packaged
```

三条命令均exit0，日志分别为frozen-unpacked.log、frozen-nsis.log、frozen-packaged-smoke.log。最终产物：

- `dist/win-unpacked/EHS management system.exe`：246,033,408 bytes。
- `dist/EHS management system Setup 1.0.0.exe`：418,321,315 bytes。
- SHA256清单：`artifacts/c1-convergence-20261108/frozen-package-sha256.json`。

实际packaged smoke通过7 checkpoints，证据 `artifacts/ab-final-validation/packaged-2026-11-09T09-53-42-923Z`。全新隔离userData首次向导建库；断网后file://资源/UI仍可重载，loopback已确认被阻断且请求计数保持1；包内better-sqlite3 13.0.3实际SELECT 1，onnxruntime-node 1.24.3实际加载10 exports，Electron44.4.5/ABI149。模型资产存在，界面与API明确声明tokenizer/输入映射/pooling尚未验证，未伪称embedding可用。

测试temp `C:\Users\Administrator\AppData\Local\Temp\compliancevault-packaged-zuKlL1` 已由finally清理，测试Electron与loopback服务已关闭。不安装NSIS、不升级/卸载用户程序、不发布；未验收macOS/Linux或发布证书信任。打包使用默认Electron图标、重复依赖提示保留于日志，未导致构建失败。

本轮验收交付完成，未发现尚未交回root处理的具体失败。旧基线ZIP/清单/状态及全部修前失败记录保留。未stage/commit、未改真实企业数据。

