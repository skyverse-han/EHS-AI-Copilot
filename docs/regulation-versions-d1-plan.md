# D1 法规版本管理

范围：导入并核对后关联已有法规为新旧版本；查阅版本资料和并排条款差异；对条款变动及实际引用建立复核记录；新生成报告标明所依据的版本。保留旧版原文、评价及已存报告。法律效力由用户注明，版本顺序不推断效力。只做必要的类型检查、构建和一条真实桌面流程。初始基线在 artifacts/regulation-versions-d1。

## 固定接口

`src/contracts/regulationVersions.ts` 由主 Agent 先落盘独立类型，后端和界面按同一形状实现。`
getRegulationVersionOverview()` → `{files:RegulationVersionFile[], comparisons:RegulationVersionComparison[]}`；`linkRegulationVersions({olderFileId,newerFileId,olderLabel?,newerLabel?})` → 比较列表项；`updateRegulationVersionMetadata({fileId,label,legalStatus,expiresOn?,documentNumber?,jurisdiction?})` → 版本；`getRegulationVersionComparison(comparisonId)` → `{comparison,changes}`，变化摘要不含文本；`getRegulationVersionChange(changeId)` → `{change,before,after,impacts}`；`setRegulationVersionReview({changeId,status,note})` → 已更新变化摘要。所有通过现有 preload 及 IPCResult、公司会话门禁。不自动改法规判定。

## 数据与功能

- 每个企业已有独立 DB；schema 12→13 新增版本成员、比较和变化记录三表（系列 ID 作为成员的稳定分组，不另建空实体）。成员 `{file_id,series_id,sequence,label,legal_status,expires_on,document_number,jurisdiction}`，`sequence >=1`、`UNIQUE(series_id,sequence)`；链只能从最新成员追加未关联文件，不自动合并两个链，重复关联同一旧→新返回已有比较。数据库 FK 阻止已关联文档/原文被普通删除；root 给现有删除路径加明示错误。现有文档照常导入/阅读；不按标题自动配对，也不复制旧判定。
- 关联事务内保存比较和变化快照。按明确且唯一的规范化条款号匹配；比较题名和正文（忽略排版空白），保持编号一致且文本实际变化为 changed，单侧为 added/removed；编号空白或重复为 ambiguous，不靠相似度套配。纯移号出现删除和新增，界面注明需人工识别；不要求额外编辑映射系统。保留历史比较在关联时的正文、ID、原状态，条款可继续独立核对。差异列表显示待复核/已复核、说明和时间。复核是处理记录，不等于评价变合规。相同旧版的未变条款保持历史评价，不自动继承。
- 影响通过旧变动条款的实际关联：已评价旧条款、reasoning_logs 引用、risk_candidate_adoptions.citations_json、risk_followup_adoptions.citations_json 及 st_training_jobs.stage2_output.regulations[].articleId。只列有结构化关系的现有内容，按变化快照保存；不搜索自由文本猜影响。优先尚存在的目标。输出 entityId 和可读标题。
- 界面在文档工作区新增“法规版本”入口（保留导入与检索）。两份已入库文件可选旧/新版，关联后选择版本差异，查看左右条款、关联影响及复核备注。版本记录可编辑版本标签、文号、地区、效力、失效日；读取原文件发文机构/日期/来源。支持从版本位置打开对应法规或旧/新条款（如当前仍存在）。适用既有 React 样式和请求隔离。
- 新生成单份及企业报告注明版本标签、文号/发布日期/效力信息、文件 ID（能精确追溯），旧文件继续纳入既有全库/汇总口径，不改变搜索统计。对未关联文件保留原展示口径。

## 分工

- 主 Agent：固定合同、接 main/preload/ElectronAPI、旧版删除提示、报告版本注记及最终验收/打包。数据库/服务 worker 不写这些文件。
- 后台：schema13、`db/regulationVersions.ts`（版本、比较、影响、复核和数据查询）、`main/regulationVersionIpc.ts` 导出 `registerRegulationVersionIpc()`。与 root 明确 SQL 表字段和报告获取函数，保留现有业务文件。
- 界面：`DocumentWorkspace.tsx` 与新增文档法规版本组件；不修改全库搜索或其它模块。遵循既有 React 实践。
- 验收：一个隔离企业导入/准备两份真实业务法规，旧条款已评价且被一个培训或风险明确引用，从工作区关联并对比，标记复核，重读旧判定和持久差异，验证报告版本标注。仅此一条主线，证据保存后生成新版 Windows 包，不安装。
