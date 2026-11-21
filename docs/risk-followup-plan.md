# 风险链下一轮：管控措施和排查项候选

沿用已验收的危险源人工采纳、企业隔离、现有风险数据/三栏界面。完成已保存风险→措施候选→人工采纳→从指定已保存措施生成排查模板→人工采纳→既有记录执行/整改。只用本地受控网络服务及合成测试企业，不修改真实数据、不安装或发布、不引入新依赖。培训/天气/交叉作业等留在原路线后续。

## 固定跨层契约

统一 `src/contracts/riskFollowup.ts`。

- `generateRiskFollowupCandidates(input)` 接收 `{kind:'control',riskId}` 或 `{kind:'inspection',riskId,controlMeasureId}`。返回 `{items:RiskFollowupCandidate[]}`。
- `adoptRiskFollowupCandidate({candidateId})` 返回 `{kind:'control'|'inspection',riskId,itemId}`。候选共用 `{id,kind,riskId,verification,citations:RiskCandidateCitation[]}`，管控另含 `{hierarchy,controlLevel,content,responsibleRole}`，排查另含 `{controlMeasureId,frequency,controlLevel,content,standard,method,responsibleRole}`。枚举与现 SQLite 约束一致。
- 模型返回严格 JSON `{items:[...]}`，仅候选具体字段、verification 及 `citations`（R1..R6），不允许模型自定 ID、改变风险分值、声称已执行。建议逐条复核、采纳，或忽略并保持手工创建入口。一次最多六项；空为真实空。
- Main 新模块 `registerRiskFollowupIpc()`，由 root 在 main 注册；preload/电子合同走现有 session gate。后台负责相应 strict 输入/输出，UI 不伪造来源或流程结果。

## 业务边界

- 生成显式点击且 API 必须启用。验证活动已确认、风险属于当前公司及该活动；排查措施必须由所选风险拥有。请求只发活动名称/类型、风险描述和事故类型、指定措施的内容（排查时）与有限法规摘录，不传整个企业、画像、人员、证据附件或凭证内容。可复用危险源的检索/哈希工具但不破坏已有危险源合同；无匹配可生成待核实候选，明示无引用。字段有长度限制、网络取消及会话复核。
- 候选有界内存、绑定公司/session/来源快照、15分钟有效。采纳事务再次验证风险/活动/措施及引用，写正式表和一条审计，保存原始建议/模型/规则版本/从属来源和引用哈希，不存密钥。相同ID重试不重复写；已删除正式行不复活。手工现有项继续可用。Schema 10→11 只新建 risk_followup_adoptions（保留已删记录审计/防重复）。新增风险链采用 audit 保存来源快照，避免在旧数据强填关系。
- 管控与排查页保留原导出/检查执行入口，增加活动和风险选择、排查措施选择，纠正虚假AI完成提示。切换选择/企业/同公司恢复时旧请求和表单不可覆盖。成功采纳刷新选中风险列表，明确无依据、空结果、失败；禁止自动写候选。原保存读写在接触范围内只作必要公司、风险、返回失败与异步隔离修正。

## 分工与验收

- 后台独占新 contracts/riskFollowup.ts、db迁移/init、专用风险followup service/IPC、preload/ElectronAPI，必要复用检索工具及定向测试。root独占 main.ts 接入口，核验现措施/排查读写边界。
- UI 独占 ControlMeasures/InspectionTable、新共享选择/候选面板、dualPreventionStore 中对应加载/保存与测试；不改其它模块。沿用 React 技能、现有主题。
- 2026-11-16 按用户最新要求，以功能完成为主。验收收敛为类型检查、应用构建和一条真实 Electron 主链（隔离企业和本机模拟接口）：生成并采纳措施、根据该措施生成并采纳排查模板，然后记录一次执行。核对正式条目与来源记录。保留实际结果，不重跑历史大套件或扩大测试矩阵。初始基线见 artifacts/risk-followup。
