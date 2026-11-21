# Renderer A/B 验证记录

更新时间：2026-10-01。这里只记录本工作块实际运行的命令及结果。

## A：企业会话隔离与 IPC 消费

- `npx vitest run --config vitest.config.ts src/renderer/api/companySession.test.ts`：退出码 0；1 个测试文件、8 个测试通过。覆盖八个业务 store 的真实数据重置、法规读取和失败更新跨企业延迟返回、切换失败保留原公司、两个直接 hook 的延迟回调、培训包装结果/取消/旧阶段回调，以及 App A→B 会话事件后的加载次数。
- `node --check scripts/e2e-smoke.mjs` 与 `node --check scripts/e2e-entry.cjs`：均退出码 0。这里只验证脚本语法；本次没有运行 Electron E2E。
- `npm run typecheck -- --pretty false`：最新结果退出码 1。仅剩 `src/components/ReasoningTest.tsx:2` 和 `src/services/ReasoningService.ts:7` 找不到 `../reasoning/ReasoningEngine`；检查时该 AI 所有权文件处于删除/迁移状态。本工作块没有修改这些文件，root 已通知 AI owner 处理。

## B：文档上传、来源定位与核对

- `npx vitest run --config vitest.config.ts src/renderer/api/companySession.test.ts src/store/documentImportStore.test.tsx src/renderer/utils/documentImportParser.test.ts src/renderer/utils/parsers/source-span.test.ts`：退出码 0；4 个测试文件、25 个测试通过。覆盖真实 parser 的 PDF 跨页条款/DOCX 段定位、重复文本按偏移定位、已中止解析停止后续页、两种上传入口共用 staged pipeline、checkpoint retry 和 attempt、企业 A 延迟解析完成后不写入 B、取消实际 abort、无确认不 commit、commit 失败保留草稿、并发重复 commit、跨文件搜索分页并定位、证据写入失败不留假成功、人工新增条款无 anchor 以及手工改文清除旧 anchor。
- 解析器/来源：上传入口 `EmptyState`、`FileUpload`、`LeftPanel` 拖放/选择和任务中心都转入同一持久导入队列。PDF/DOCX 检查点使用共享 `PARSED_DOCUMENT_CHECKPOINT_STAGE` 与 `ParsedDocumentCheckpoint` schema；range 是 `normalizedText` 上的半开区间，PDF 页码与 DOCX 提取段号从 1 开始。任务只保存可编辑草稿；正式法规仅通过显式确认后的 IPC commit 入库。原文预览使用本地 PDF.js 受控 canvas 或 DOCX 提取文本，不插入可执行 HTML。已入库条款可读取关联的原文与解析检查点；无历史定位时明确提示。
- UI 入口：左侧“导入任务与法规搜索”打开全局任务中心；展开条款可查看、添加、下载与删除企业证据。任务中心支持状态/进度/失败信息、取消、重试和继续核对；审核区可编辑元数据与条款，人工新增/拆分/合并或改文不会伪造旧来源定位。全库搜索有分页，可打开目标法规并滚动到目标条款。无 active company 时首次设置向导和企业选择/恢复页可从 ZIP 恢复企业；设置数据页也可恢复为独立企业。
- `npm run build:app`：退出码 1。main 与 preload bundle 先完成；renderer 构建的 dynamic import 因当前缺失的 `src/reasoning/ReasoningEngine.ts` 在 `src/services/ReasoningService.ts` 处失败。该 AI 所有权文件处于并行迁移中，不属于本工作块。
- Electron E2E 未运行：本工作块的 `build:app` 未通过；main worker 负责在 AI 引用修复后统一运行最终隔离打包/E2E。当前 A 脚本只做过 `node --check` 语法检查，没有把它记作端到端通过。

本工作块不运行默认 app、不触碰真实企业数据库，也没有安装依赖或重建 native 模块。

## B 静态验收跟进：同企业请求隔离、核对详情与 OCR 取消

- `npx vitest run --config vitest.config.ts src/components/documents/DocumentWorkspace.test.tsx src/store/documentImportStore.requestScope.test.tsx src/renderer/utils/parsers/ocr-processor-abort.test.ts src/components/documents/ArticleEvidencePanel.test.tsx src/components/documents/DocumentReview.requestIdentity.test.tsx`：退出码 0；5 个测试文件、11 个测试通过。覆盖任务摘要后加载完整详情并显示持久草稿/来源、保存与显式确认；同企业任务详情/原文/证据/搜索的逆序成功和失败响应；条款 A 的晚到证据添加不能污染条款 B；旧任务提交完成不抢占新选择；证据面板仅展示/删除当前条款证据；公司切换中的保存不发成功提示、IPC 保存失败保留错误；OCR 识别中止释放 Tesseract worker。
- OCR 实现依据本机安装的 `tesseract.js 5.1.1` 类型 API 使用 `createWorker`、`recognize` 和 `terminate`，中止与 finally 都会释放 worker。没有下载模型或语言包。
- 本跟进没有重跑既有 25 项套件，也没有重跑 typecheck、build 或 Electron E2E；最终打包和真实 Electron E2E 由 main worker 统一验证。

## A 冻结 contextBridge 回归跟进

- `npx vitest run --config vitest.config.ts src/renderer/api/companySession.test.ts`：退出码 0；1 个测试文件、12 个测试通过（含原有 8 项）。新增冻结、不可配置 contextBridge facade 回归，验证启动状态读取与业务 IPC 调用不会触发 Proxy invariant，并保留 this、参数、返回值、方法枚举、IPC 业务错误及显式允许的 `USER_CANCELED` 行为；A 企业延迟成功和失败结果在切换到 B 后都被拒绝，过期 token 也不会再发起 IPC。
- 本项仅为 renderer 单测，没有运行真实 Electron E2E，也不代表桌面启动已通过；真实隔离 Electron 验证仍由 main worker 汇总执行。

## A 手工评价四态的 renderer store 落盘跟进

- `npx vitest run --config vitest.config.ts src/store/regulationStore.assessmentStatus.test.tsx`：退出码 0；1 个测试文件、2 个测试通过。测试实际调用单条和批量 Zustand store action，确认 IPC 收到原始 `not_applicable`/`null` 与 `manual`；本地 `assessmentStatus`、legacy 值、method、时间、articlesMap 及法规文件四态统计保持一致；模拟持久响应后重载仍区分“不涉及”和“未判定”；单条和批量 IPC 失败不写入假状态。
- 持久化契约中 `null` 会保留 `pending_review` 来源和评价时间；renderer 的本地更新与 fake 持久层现按此口径同步。`not_applicable`、`true`、`false` 的人工评价来源为 `manual`。
- 同企业切换回归复现并修复了两处缓存串写：A 的迟到读取只填充 A cache，不改变当前 B 的 articles/loading；A 的迟到状态写入按请求开始时识别的法规更新 A cache 和文件统计，仅当前仍显示 A 时才替换可见列表/currentFile。手工状态 patch 也会清空旧自动置信度，与未传 confidence 的持久化行为一致。
- `null` 来源修正后的复验再次运行 `npx vitest run --config vitest.config.ts src/store/regulationStore.assessmentStatus.test.tsx`：退出码 0；1 个测试文件、2 个测试通过。复验断言本地及重载后 `null` 均为 `pending_review`，`not_applicable` 均为 `manual`，三种评价记录的时间戳都为正数。

## A 同企业文件切换竞态跟进

- 修复前运行 `npx vitest run --config vitest.config.ts src/store/regulationStore.assessmentStatus.test.tsx`：退出码 1；1 个测试文件，原有 2 项通过、新增 2 项失败。A 的晚到读取覆盖了当前 B 的条款并清除了 B 的 loading；A 的晚到状态写入重算了 B 文件而未更新 A 缓存。
- 修复后重跑同一命令：退出码 0；1 个测试文件、4 个测试通过。新增真实 store 延迟读取和状态写入回归：A 响应仅更新 A 缓存，B 的可见条款/loading/统计保持不变，随后切回 A 能读到更新后的状态和文件统计。手工状态更新也会清空旧 AI 置信度，持久模拟及重载断言与之同步。
- 本跟进仅运行该新增测试文件；未重跑其他测试、typecheck、build 或 Electron E2E。

## A 延迟批量评价文件归属补齐

- 修复前同文件命令复现：`npx vitest run --config vitest.config.ts src/store/regulationStore.assessmentStatus.test.tsx` 退出码 1；1 个测试文件、4 项通过、延迟批量评价 1 项失败。A 的 IPC 返回后，store 按响应时的 B 文件重算统计，且 A cache 未更新。
- 批量 action 现按请求开始时识别的目标法规更新该法规 cache 与列表统计；只有目标仍显示时才更新 current articles/currentFile。A→B 延迟批量用例验证 B 状态不变，A cache 的 `not_applicable/manual` 与既有 `null/pending_review` 保留，并在切回 A 后可见。
- 修复后仅运行同一新增文件命令：退出码 0；1 个测试文件、5 个测试通过，覆盖 load、单条和批量三个延迟竞态以及此前四态/失败用例。本次未运行其他测试、typecheck、build 或 Electron E2E。
- renderer store 按 domain 的 `assessmentStatus` 明确更新目标条款，避免已有旧字段遮蔽新状态；文件统计同时更新自动/人工判定数。`RegulationArticle` 类型声明尚未包含该可选运行时字段，本块按范围未修改 types 或 domain 文件。
- session guard 原样保留，没有在本项重复运行旧 companySession 套件；此前该套件 1 个文件、12 项通过，包含 A 企业写入迟到及旧会话结果拒绝覆盖的证据。此次未运行其他测试、typecheck、build 或 Electron E2E。
