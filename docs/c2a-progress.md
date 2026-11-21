# C2a 恢复点

## 2026-11-11 继续

- 保持 docs/c2a-plan.md 四项范围。初始253文件快照、哈希、Git状态已在 artifacts/c2a-20261109，不覆盖。
- 三个旧实现会话真实查证均 usage_limit_exceeded、无最终交回：backend 01a1bfeb-8242-7003-b952-9145e81c5564，frontend 01a1bfec-290a-71b3-8994-0c1c5d3f5c63，excel 01a1bfec-d801-74a0-9b93-6c83c90b26fe。已有schema9/许可UI/Excel服务和部分测试，未把落盘或上次中断视为验收。
- 本次恢复起点的实际 npm run typecheck exit1，仅 personnelExcel 三处 `.permit` 形状错误；确定仓储快照直接返回 WorkPermit，证书导入日期转换本地午夜number，导出同日文本。后端修事务revision/审核摘要/历史/迁移，frontend接白名单+expectedRevision，Excel同事务导入与真实读回。已分别以gpt-6.1-sol/medium/fork none恢复 c2a_backend_resume、c2a_frontend_resume、c2a_excel_resume，保留原代码不重做。
- backend确认释放main写锁后，root接入人员导入/导出、风险/排查表导出。导出使用原生选择、xlsx后缀、普通文件、当前会话断言及同目录临时文件原子替换；取消/异常不报成功。PDF和AI等非范围保留原状。
- 各块验收、整体验收、唯一必要审查及更新安装包尚待。当前任务未完成，不用旧C1 198项/41/13/7证明C2a通过。严禁真实企业DB、安装发布、依赖升级或Git提交。

## 三块交回，进入整体验收

- 后台正式FINAL：6 files / 40 tests exit0，typecheck:contracts与typecheck均0。真实SQLite验证v3/v8→9、FK子表/索引/自定义列保留、失败rollback、状态/资质日期/revision/事件/同库企业隔离。见c2a-backend-validation.md。
- 界面正式FINAL：3 files / 14 tests exit0，typecheck0。保存失败不推进，迟到/换票/会话隔离、工作簿取消/刷新、readonly，见c2a-frontend-validation.md。
- Excel正式FINAL：3 files / 21 tests exit0，UTC人员19/19，真实xlsx+SQLite幂等/失败回滚/有效日期/全库统计。root已传第4参assertCurrentIpcBusinessRequest，在解析后事务前阻止会话虽未更新但已abort的导入。见c2a-excel-validation.md。
- root已确认三块冻结，保存integration-freeze-source.json和相对初始快照的当前31个src变更。复用c2a_excel_resume接真实验收scripts/日志/后续成品；启动唯一c2a_review（gpt-6.1-sol/max/read-only），只读不重跑测试。当前未见C2a整套或真实桌面通过证据，不打包直到最终冻结。

## 2026-11-12 恢复剩余验收

- root直接核验freeze-full-tests.log：47 files / 238 tests exit0，typecheck/contracts/build均0；冻结版AB41、C1十三组已过（c2a-final-validation.md及freeze日志）。C2a实际前四组通过：双企业、白名单保存/资质门禁、人员XLSX真文件与回滚/读回、许可完整人工流转。未将部分E2E算全过。
- 唯一当前生产失败：风险页选择已有活动后 SQLite legal_basis TEXT 被当成数组调用map，见 e2e-2026-11-11T10-32-41-758Z/failure.txt、freeze-c2a-retry4.log exit1。修复在本次起点尚未落盘。root确认写入也必须把UI依据数组序列化为TEXT，否则仅修读会使回存失败。
- 旧c2a_excel_resume验收turn与c2a_review会话均查证usage_limit_exceeded、last_agent_message=null，前者已有的Excel实现FINAL保留，后者未形成审查结论。仅恢复一次集中只读审查c2a_review_finish，不开启额外review轮次。
- c2a_risk_fix_resume专做风险依据读写兼容与回归；c2a_acceptance_finish接已落e2e-c2a.mjs和最终日志、剩余风险/排查XLSX、重启/隔离/真实ZIP恢复及更新Windows包。先待生产修复完成再重建，不机械重复旧238/AB/C1，不打包未冻结版本。
- 当前未完成。所有恢复工作保留已有源码/失败证据/初始基线，仅隔离tmp，不安装发布、真库或新依赖。

## 三处实质修复已交回，最后冻结

- 风险依据窄修已FINAL，3文件/6定向通过、typecheck0：TEXT/JSON/空值兼容、数组写入序列化、人工调级boolean转0/1、只写实际字段及IPC失败保留。root用本机SQLite :memory:实证boolean不能直接绑。详见c2a-frontend-validation.md。
- 恢复的一次只读审查先发两项P1：ExcelJS加载前行列/合并预检缺口、计划文本日期绕过数值比较。随后受内容筛查中止，无完整FINAL结论；不再启动reviewer。只用正常/小合成用例修复，不运行高资源样本。
- 许可时间修复已FINAL，真实SQLite+IPC 2文件12项/typecheck0：创建/更新严格数值毫秒，旧文本阻断submit/approve/start/resume，状态/版本/历史未改变，草稿可修正。见后台记录。
- 工作簿预检已FINAL，Excel 3文件35项、UTC人员2文件33项/typecheck0。已有真实有界inflate继续生效，ExcelJS.load前同SAX解析验证每表9列/5001行和总范围，拒绝合并、自定义名称/打印范围及不合法结构，保留内置自动筛选和来源表重开。见Excel记录。
- root已确认最后生产freeze，通知c2a_acceptance_finish执行最终完整门禁、C2a/AB/C1真实回归，通过后直接本地prebuilt/ElectronDist打包及实际包烟测，未授权安装发布。旧47/238/AB41/C113及C2前四组为修前证据，保留但不冒充最终结果。

## 2026-11-12 最终完成

- 最终49文件259项、两套类型检查、build:app均exit0；AB41、C113、C2a7均exit0。root读取最终full-tests及e2e-2026-11-12T11-22-13-318Z/result.json（pageErrors/dialogErrors=[]）和04-closed-history.png。真实许可全过程/两企业/重启/ZIP恢复九表逐行、三类XLSX实际重开、风险统计/0值、非法输入与取消/原子覆盖均已验收。
- final-unpacked.log、final-nsis.log、final-packaged-smoke.log均exit0，实际包7/7，离线探针/首启SQLite/ONNX加载通过；app.asar主文件与最终编译逐字节相同。安装包418343378B，SHA-256清单在artifacts/c2a-20261109/final-package-sha256.json；未安装发布、未碰实际企业资料或升级依赖。
- QA正式FINAL。最终成功轮次的temp/PID已清理。一轮Playwright异常退出的PID26412确认已退出；自动审批拒绝删除精确合成temp `C:\Users\Administrator\AppData\Local\Temp\compliancevault-c2a-SvsJR7`（blocked by policy），root只读核实仍存在；不再重试、不绕过。其余验收无未处理失败。
- 最终报告docs/c2a-final-validation.md。原基线和全部失败/成功证据保留。C2a请求范围完成，后续从新的明确需求继续，不重做已通过的验收或扩大至后续AI/天气/培训/法规版本。
