# 风险模块下一轮：PDF 与危险源候选

已授权实施，保留 A+B/C1/C2a。范围：风险报告真实 PDF、按单个已确认作业活动生成并人工采纳危险源候选。措施和排查项的 AI 扩展、培训、天气/交叉作业、法规版本与其他依赖升级留后。使用隔离测试库与本地受控 AI 服务，不使用真实密钥/企业库、不安装/发布或 Git 提交。初始基线见 artifacts/risk-report-candidates。

## PDF

- 将风险 Excel 的既有企业隔离查询提取为共享只读快照（同一事务，保留 C2a Excel 表名/列/内容/统计），PDF复用它。报告覆盖全部风险、管控措施及排查模板，不限当前选择；显示企业/生成时间/汇总/来源ID/评价方式、已有LEC及等级、法规依据与岗位。空库真实零统计，旧文本/JSON依据正常显示，0不丢。不要伪造新版本或AI结论。
- Electron主进程使用临时隐藏窗口 printToPDF，无preload/Node/JS、CSP默认拒绝网络、转义所有业务字段、任何失败/取消关闭窗口。A4中文可读、分页正常，不依赖网络字体；超出明确可支持规模时报错，不截断假装完整。允许合理上限（如5000行及总HTML 4MiB）。导出PDF走既有dpExportPdfReport(companyId)，原生保存、同目录临时文件后原子替换，取消不生成不覆盖；root接main.ts。PDF worker导出 `generateRiskPdf(companyId:string, signal?:AbortSignal):Promise<Buffer>`。

## 候选与采纳

- 新共享 `src/contracts/riskCandidates.ts`；ElectronAPI `generateRiskCandidates(activityId:number)`→`{activityId,items:RiskCandidate[]}`；`adoptRiskCandidate(input:{candidateId:string,l:number,e:number,c:number})`→`{riskId:number,activityId:number,lecD:number,riskLevel:'red'|'orange'|'yellow'|'blue'}`。RiskCandidate `{id,activityId,hazardSource,hazardCategory:'energy'|'material'|'behavior'|'environment',accidentType,verification,citations:[{articleId,regulationName,articleNumber,excerpt}]}`。独立IPC模块 `registerRiskCandidateIpc()`由root在main注册。共享纯LEC函数可供现UI同口径复用。
- 仅用户点生成且当前企业已启用API、活动已确认时调用现有main API client。发送范围明确显示：活动名称、类型、少量从当前企业法规库查到的片段；不传公司名/画像/人员/证据文件/整库。以活动名称和有限关键词复用现全文检索，最多6个有界片段，以R1等别名提供。无命中可产待核实候选，明确无引用。没有推断为企业已存在的事实。
- 模型回包使用strict schema，最多6项，只接受危险源、类别、事故类型、现场核实点和供给过的引用别名；不得输出评分/等级或伪造引用。中文错误清楚。外部调用支持公司切换Abort，await后检查会话与活动。候选不写正式库，短期内存缓存绑定企业/会话/活动，有限条数及有效期；跨公司/过期/被改活动不能采纳。
- 用户逐项确认并填写LEC：L 0.1–10，E 0.5–10，C 1–100。后端计算D=L×E×C，阈值与既有一致（>160红，>70橙，>20黄，否则蓝）。采纳前验证活动及已引用条款仍在且内容未变。单事务写风险+采纳记录；新增 schema10 仅加 risk_candidate_adoptions，保存当时来源片段/hash、建议、提示版本/模型、人工参数与时间，不记录凭证。相同token重复采纳不重复入库，参数不同或原风险已删不能无声重建。未采纳不生成正式结论。保留风险现有编辑行为。
- 界面选择活动再生成、明确提示发送范围，预览候选与引用、人工填写三参数才可逐项保存，支持忽略。活动/会话变化或迟到回包不得覆盖当前状态，防双击、失败不丢表单。清除“AI已自动完成LEC”假提示；PDF按钮静默取消、实际路径才报成功。沿用现有三栏/主题。

## 所有权和验收

- PDF owner：riskExcel共享快照提取、新riskPdf及测试；不碰main.ts或前端。
- AI backend owner：新contracts/riskCandidates、专用服务/IPC、schema9→10及测试、preload/electronApi；不改main.ts/renderer/PDF。
- UI owner：RiskEvaluation、新候选组件/必要hook、InspectionTable PDF及dualPreventionStore对应导出/同活动读取栅栏，测试；不改backend/shared合同。
- root接main；稳定后隔离真实Electron验证实际中文PDF（多页、统计、空库、跨企业、取消/覆盖）、受控loopback API真调用/异常/坏引用/手工采纳/重启持久与旧版本迁移、A+B/C1/C2a必要回归、类型及构建。真实数据和付费模型不使用。需要时一次只读审查，最后更新Windows包并实际隔离烟测，不安装发布。
