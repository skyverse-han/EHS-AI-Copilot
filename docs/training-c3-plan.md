# C3 安全培训：来源、续写和课件

现有风险、整改可发起培训，由培训表单预填主题，带后台读取的来源快照。保留培训需求→本地资料→大纲→章节→导出五阶段。跑通功能，仅执行类型、构建与一条真实 Electron 主线。测试使用合成企业和回环模型。初始源码基线在 `artifacts/training-c3/`。

## 固定接口

- 原 `createTrainingJob({input,sourceRiskItemId?})` 兼容，新增 `source?: {kind:'risk';id:number}|{kind:'remediation';id:string}`。持久 DTO `sourceSnapshot?: {kind:'risk'|'remediation';id:number|string;title:string;description:string}`，仅查询当前企业已保存风险或整改，不收客户端快照、不取附件/姓名等额外字段。已存在旧任务照常读取。新入口通过 store `setPrefill` + 清空 currentJob + 切换模块，创建后任务能显示来源。
- `TrainingJob` 新增可选 `outlineRevision?:number`（真实后台总返回，旧模拟/历史读可按0），`chapterCheckpoints?:Record<number,ChapterContent>`。SQLite schema 11→12 仅加 st_training_jobs 的 source_snapshot、outline_revision、chapter_checkpoints。新库和旧库都走现有迁移；修复意图为旧数据库备份兼容，不覆盖历史已完成成果。初始化把遗留 running 任务改为 paused（主进程每次初始化或切换恢复）。
- 原 `updateTrainingJob(id, updates)` 增 `expectedOutlineRevision?:number`（新 store 传值，旧调用兼容；如传则校验）；任何阶段1/2/3输出实质改变，原子清理依赖的输出/检查点/导出记录并增 outlineRevision；同一大纲未改不清。重做旧大纲需真实提交新大纲；旧报表文件保留，仅清任务里的引用。`saveTrainingChapter(jobId,{outlineRevision,index,content})` 返回最新 TrainingJob；同一大纲该章写后立刻持久，完整时生成正式 Stage4Output 并暂停等用户导出。优先顺序逐章而非改并发；失败可继续已保存章，无网络自动调用。旧完整 stage4Output 仍可直接使用。
- `collectTrainingSources(jobId)` 返回 Stage2Output，由后台对标题和有限结构化关键词检索当前企业本地法规，最多6项，以 articleId、名称、条号、摘录、内容哈希记录。无命中明确；不合成真实法规/案例或宣称联网。界面阶段名改本地资料。生成提示要求基于核实资料；案例如果提供应标作情景题。任务来源快照拼入提示作为用户材料，严禁仿冒来源。
- `exportTrainingPackage(jobId,{outlineRevision,quiz})` 返回最新 TrainingJob。实际原生保存选择一个 `.zip`，取消由 `USER_CANCELED` 保持待导出。内容：可编辑 `课件.pptx`、UTF-8 `讲稿.md`、结构化 `题库.json`（正式生成结果必须是有效、有题的 JSON）。Stage5Outputs 新增 `packagePath`；旧字段保留只读历史。版式以中文易读为先：浅底、主题与章节、小批要点拆页、讲者备注、资料页；不输出伪图或截图堆叠。只加固定版 PptxGenJS 4.0.1，复用 archiver；安装依赖由主 Agent。导出使用当前 job 持久快照，校验大纲版本和章节完整，用已有原生原子写，完成后保存包路径并更新阶段。

## 分工

- 后台：training contract、types、db/safetyTraining、schema12 迁移、创建/本地资料/检查点后台通过 `registerTrainingC3Ipc()` 注册两个新端点，ElectronAPI/preload 为本轮接口全部接线。主 Agent 改现 main 的训练 create/_update 与注册/导出（后台须报告准确函数名、参数）。
- 界面/store：培训页面、生成步骤与两个发起入口。由主 Agent 提供固定先进发布的契约，按用户每次手动继续原流程，不引入学习管理系统。
- 导出：提供 `generateTrainingPackage(job:TrainingJob, quiz:unknown): Promise<Buffer>`，纯本机文档组装，不改 IPC/DB/依赖，主 Agent负责编织。
- 验收：真实桌面至少一个来源发起、生成需求/本地资料/大纲，模拟第二章失败后读出第一章，续写仅请求缺失章，从同一个完成任务导出，解开 ZIP 核对 PPTX 文本和备注、讲稿和题库。必要时补大纲失效一项，不复跑历史套件。Windows 包在功能通过后生成。
