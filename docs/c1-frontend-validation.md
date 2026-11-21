# C1 前端验证记录

日期：2026-11-08。

## 已交付路径

- 风险模块中栏“检查与整改”直接进入工单工作区，不扩大五步步骤类型；排查表每条“记录执行”填写检查人、结果和发现；工作区展示执行记录，issue 可创建工单。
- 法规条款当前不合规时，在状态旁“创建整改工单”；保留原备注/状态保存路径。新建表单独立收集标题、发现、负责人、期限、方案、记录人，并沿用一次表单的 requestId 重试。
- 工作区可查看列表、状态、逾期、负责人/期限/方案、来源快照、事件历史；可上传/移除证据、下载读取的附件；按后端状态操作开始、提交、退回、通过关闭。附件和完成说明缺失时禁止提交，复查需要操作人及说明。关闭不写条款状态。
- 企业风险画像使用专用 get/save API。保存失败返回 false 且界面保留输入、不进入下一步；生成失败也不推进。跨公司生成晚到不得推进新公司步骤。
- 所有新 store API 均通过 companySession helper 包装；企业切换清空状态。同公司详情选择使用 identity generation，写入还核对 revision，附件读取同时验证选择和 revision。列表加载使用独立 generation。

## 实际验证

`npx vitest run src/store/remediationStore.test.ts src/components/remediation/remediation.test.tsx src/store/dualPreventionProfile.test.ts`

退出码 0；3 files / 8 tests passed。覆盖跨公司晚到列表、同公司晚到详情/提交/附件读取、后端失败不假成功、真实表单失败输入保留与同 requestId 重试、检查执行失败发现保留、画像字段读取及保存失败。

`npx tsc --noEmit --pretty false`

退出码 0（最后一次为本块最终代码与已落后端共享 API 接口）。未运行全套测试；不重复其他 worker 的后端验证。

## 限制

以上为前端测试及静态类型检查，不代表真实 Electron 端到端闭环、实际附件下载落盘、真实迁移/备份恢复已验证。全应用隔离 Electron 验收由主 Agent 继续；未访问真实用户数据库、未安装发布、未 stage/commit。
