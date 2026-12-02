# 界面状态变化与验收

工作台沿用同一套节奏。控件反馈为 100 ms，浮层打开为 180 ms、关闭为 120 ms。数据写入、取消、禁用和企业会话隔离立即生效。系统要求减少动态效果时，保留选中边框、文字、数值和键盘焦点。

| 状态变化 | 用户看见的变化，以及中途再次操作的结果 | 核对位置 |
| --- | --- | --- |
| 首次启动、选择企业、切换企业 | 配置未就绪时显示加载或恢复入口。切换时撤下原企业内容，旧请求不得在新企业显示结果。 | `App.tsx`、`companySession.test.ts`、`e2e-c2a.mjs` |
| 三栏重新分配空间 | 点击或用快捷键收展时栏边界连续移动，正文保持原节点。反向从当前画面接续。拖动按指针定位；减少动态或跨断点时终止过渡。 | `workspacePanelMotion.ts`、`e2e-motion-panels.mjs` |
| 窄窗口在导航、工作区、详情间切换 | 显示当前面板，隐藏面板退出键盘导航。返回时保留草稿和滚动容器。模块切换后显示选中模块的工作区。 | `MainLayout.tsx`、`e2e-motion.mjs` |
| 触发、悬停、按下、聚焦、选中 | 控件短时响应。键盘焦点可见；按钮松开恢复。文档标签和普通按钮共用反馈时长。主题切换时由主题色表达状态。 | `index.css`、`documents.css`、`e2e-motion.mjs` 的标签计算样式和主题矩阵 |
| 菜单、确认、设置出现或退出 | 菜单靠近触发位置，模态接管焦点。关闭时立即停止交互；快速重开复用现有节点。Escape 逐层退出，焦点回到触发处。 | `Presence.test.tsx`、`ModalSurface.tsx`、`CompanySwitcher.tsx`、`e2e-motion-panels.mjs` |
| 数值、图标、条款计数更新 | 进度填充跟随真实数值，文本显示当前值。状态徽标、箭头和打勾反馈对应当前选择。编辑法规名称只更新已改字段。 | `DocumentWorkspace.tsx`、`RegulationToolbar.tsx`、`FileInfoEditDialog.test.tsx`、`e2e-motion.mjs` |
| 文件拖入、拖过子项、离开 | 拖入提示覆盖原列表；列表位置稳定。离开边界或放下时撤掉提示。 | `useFileDrop.ts`、`DragOverlay.tsx`、`e2e-motion.mjs` |
| 导入排队、解析、待核对、确认或失败 | 进度和状态随任务回复。核对稿和来源可以来回查看，取消确认保留草稿，成功后打开正式法规。 | `documentImportStore`、`DocumentReview.tsx`、`e2e-ab.mjs`、`e2e-offline-ocr.mjs` |
| 查询返回、换页、定位与展开 | 最新检索与导航意图决定显示对象。虚拟行定位不加动画，仅高亮命中的条款。切换来源页时保留同一文档。 | `DocumentSearchPanel.tsx`、`ArticleTable.tsx`、`DocumentSourcePreview.tsx`、`e2e-regulation-versions.mjs` |
| 输入、编辑与选择 | 光标、输入字符、复选和选中值即时更新。设置保存失败保留草稿，成功后关闭。切换企业会清除原企业的编辑状态。 | `SettingsDialog.tsx`、`settingsStore.ts`、`e2e-motion-workflows.mjs` |
| 报告生成、打开、滚动 | 等待时说明正在读取哪类内容。返回实际报告后显示正文，长报告滚动不逐行播放动效。 | `CenterPanel.tsx`、`ReportRenderer.tsx`、`e2e-ab.mjs`、`e2e-motion.mjs` |
| 评价与 AI 建议运行、采纳或出错 | 正在运行、等待人工确认、已采纳和失败使用各自的文字；晚到结果按企业和条款身份处理。 | `ReasoningPanel.tsx`、`useReasoningState.test.tsx`、`e2e-ab.mjs` |
| 风险步骤、候选选择、批量处理与整改流转 | 步骤和筛选结果原位替换。失败时保留需要重试的输入或选择；删除先确认。关闭工单与条款评价仍是独立操作。 | `ActivityList.tsx`、`RemediationWorkspace.tsx`、风险业务测试、`e2e-risk-followup.mjs` |
| 保存、导入导出完成或失败 | 完成后显示可关闭的通知；失败原因留在操作附近，取消系统文件选择保持静默。企业数据迁移的确认显示企业及目标位置。 | `RiskExportButton.tsx`、`PersonnelManager.tsx`、`SettingsDialog.tsx`、`e2e-risk-upgrade.mjs`、`e2e-c2a.mjs` |
| 作业许可选择、编辑、提交、批准或驳回 | 资料、人员和审核历史可以切换；状态与事件历史跟随已提交的数据库事务。 | `WorkPermitCenterPanel.test.tsx`、`e2e-c2a.mjs`、`e2e-motion-workflows.mjs` |
| 培训创建、生成、失败、恢复与完成 | 主题选择回填输入；运行标记和阶段文本同步；恢复时续写未完成章节。 | `SafetyTrainingCenterPanel.tsx`、`e2e-training-c3.mjs`、`e2e-motion-workflows.mjs` |

## 复测

构建应用后运行 `npm run test:e2e:motion`。复测 Windows 安装包时，给 `node scripts/e2e-motion.mjs` 传入从本次安装包解出的可执行文件绝对路径。脚本校验运行版本、可执行文件和临时企业目录，并将结果写入 `artifacts/motion/run-*/frames.json`。

帧间隔按本机空闲刷新周期比较。条款滚动覆盖开头、中段和近末端，长报告覆盖开头和后段。视口矩阵覆盖 1440×900、1024×700、740×480、390×844，每种组合切换深浅主题和减少动态效果，实际操作文档检索、整改队列、作业许可和培训草稿。390×844 使用 Chromium 触控输入模拟，另将真正的 Electron 窗口收至 390×844 验证原生最小尺寸和横向溢出；业务测试另行检查持久化结果、取消和重试。
