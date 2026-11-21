# LeftPanel 组件职责过重重构计划

## Context

`src/components/LeftPanel.tsx`（981 行）是典型的"上帝组件"，承担了法规文件管理、报告管理、文件上传、Excel 导入导出、公司管理、UI 交互等 6 类不相关的职责，内部维护 13 个 useState、16 个 useCallback。这导致组件难以理解、测试和维护，多人协作时易产生冲突。

本次重构目标：**将 LeftPanel 拆分为职责单一的小组件 + 自定义 Hooks，保持所有现有功能与行为完全不变**（硬约束）。预期将主组件从 981 行降至 200 行左右，提升可维护性。

## 关键决策

1. **`reports` 状态保留在 `useReportOperations` hook 内**，不进 regulationStore。理由：reports 仅在"合规报告"tab 按需加载，是 LeftPanel 局部关注点；与现有 `uploadProgress` 留在 `useFileUpload` 而非 store 的模式一致；避免 CenterPanel 等订阅 store 的面板无谓重渲染。
2. **`confirmState` 保留在 LeftPanel 父组件**，通过 `requestConfirm(config)` 回调下传给 hooks。避免多个子组件各自持有确认状态导致同步问题；`ConfirmDialog` 只在 LeftPanel 渲染一次。
3. **使用 `@/` 路径别名**（tsconfig 已配置 `@/* → ./src/*`）统一引用，避免子目录相对路径层级混乱。
4. **子组件目录**：新建 `src/components/leftpanel/`（遵循现有 `components/reasoning/` 子目录模式）。
5. **`ReportItem` 类型提升**到 `src/types/index.ts`，供多子组件共享；`ConfirmState` 含函数保留在 LeftPanel 本地。

## 实施步骤

### 步骤 1：类型提升
- 修改 `src/types/index.ts`：新增 `interface ReportItem { id; regulation_file_id; generated_time; type; title; content }`，加入末尾 `export type { ... }` 列表。
- 验证：`tsc --noEmit` 通过。

### 步骤 2：创建 3 个自定义 Hooks（`src/hooks/`）
按依赖顺序创建，逻辑从 LeftPanel.tsx 原样搬迁，**不改任何 IPC 调用与错误处理**。

**`useImportExport.ts`**（无外部依赖，先建）
- 返回：`exporting, isImporting, importResult, showImportResult, setShowImportResult, handleExportInventory, handleExportFileClauses, handleImportExcel, handleDownloadTemplate`
- opts：`{ regulationFilesCount, onImported }`
- 内部 useState 管理 4 个状态；搬迁行 84-152 的 4 个 handle 函数原样逻辑。

**`useReportOperations.ts`**
- 返回：`reports, loadReports, handleGenerateSingleReport, handleGenerateEnterpriseReport, handleExportReport, handleDeleteReport`
- opts：`{ requestConfirm }`
- 内部 `useState<ReportItem[]>`；搬迁行 162-176 的 `loadReports`、行 240-252 的 `handleGenerateReport`、行 254-267 的 `handleExportMarkdown`（报告导出部分）、行 780-810 的报告删除逻辑。
- `handleDeleteReport` 调用 `requestConfirm`，确认回调内执行 IPC `deleteReport` + `loadReports`。
- 依赖 uiStore 的 `openReportTab`、`toast`。

**`useRegulationFileOperations.ts`**
- 返回：`selectedFileIds, contextMenu, editingFile, setEditingFile, toggleSelect, toggleSelectAll, handleFileClick, handleContextMenu, handleCloseContextMenu, handleDeleteFile, handleBatchDelete, handleBatchReport, handleExportMarkdown, handleGenerateReport`
- opts：`{ filteredFiles, requestConfirm, onGenerateSingleReport, onBatchReport }`
- 内部 useState 管理 `selectedFileIds`(Set)、`contextMenu`、`editingFile`。
- 搬迁行 154-160（toggleSelect/toggleSelectAll，保持函数式 `setSelectedFileIds(prev => ...)`）、行 178-186（handleFileClick）、行 188-192（handleContextMenu）、行 194-210（handleDeleteFile，调 requestConfirm）、行 212-237（handleBatchDelete，调 requestConfirm）、行 239-252（handleBatchReport，调 onBatchReport）。
- **关键风险**：`selectedFileIds` 必须放入 useCallback 依赖数组；批量删除成功后必须 `setSelectedFileIds(new Set())`。

更新 `src/hooks/index.ts` 桶导出 3 个新 hook。

### 步骤 3：创建子组件（`src/components/leftpanel/`）
按"叶子 → 容器"顺序创建，每个组件只搬 JSX，props 纯展示 + 回调。统一使用 `@/` 别名引用。

**叶子组件**：
- `BrandHeader.tsx` — props: `{ onOpenSettings }`。搬迁行 364-374。
- `TabSwitcher.tsx` — props: `{ activeGroup, onChange }`。搬迁行 377-398。
- `DragOverlay.tsx` — props: `{ show }`。搬迁行 632-636。
- `RegulationFileCard.tsx` — props: `{ file, isSelected, isActive, isOpen, onClick, onContextMenu, onToggleSelect }`。用 `React.memo` 包裹，比较 `file.id + isSelected + isActive`。搬迁单文件卡片 JSX。
- `ReportCard.tsx` — props: `{ report, onOpen, onExport, onDelete }`。搬迁行 760-810 的单报告卡片。

**工具栏组件**：
- `RegulationToolbar.tsx` — props: `{ isUploading, uploadProgress, importing 状态..., fileInputRef, onFileSelect, onImport, onDownloadTemplate, onExportInventory, onExportFileClauses }`。搬迁行 401-580（上传按钮 + 进度 + Excel 导入 + 导入结果 + 导出按钮）。
- `SearchAndFilter.tsx` — props: `{ searchTerm, onSearchChange, parentCategories, childCategories, selectedCategoryId, onSelectCategory, categoryCountMap }`。搬迁行 582-609（搜索框 + 分类筛选 chips）。
- `ReportsToolbar.tsx` — props: `{ onGenerateEnterpriseReport, disabled }`。搬迁行 611-626。

**列表组件**：
- `RegulationList.tsx` — props: `{ files, currentFile, selectedFileIds, isTabOpen, isLoading, onFileClick, onContextMenu, onToggleSelect, onToggleSelectAll, onBatchDelete, onBatchReport, hasSelection }`。搬迁行 638-757（批量操作栏 + 文件列表 + 空状态）。内部 map 渲染 `RegulationFileCard`。
- `ReportList.tsx` — props: `{ reports, onOpenReport, onExportReport, onDeleteReport }`。搬迁行 758-821。

**底部组件**：
- `CompanySwitcher.tsx` — props: `{ activeCompany, companies, showMenu, onToggleMenu, onSwitch, onDeleteCompany, onAddCompany }`。搬迁行 826-892 的公司菜单部分。
- `StatusBar.tsx` — props: `{ modelStatus, dataPath, onOpenSettings }`。搬迁行 893-902 的模型状态 + 数据存储路径。
- `FileContextMenu.tsx` — props: `{ menu, onOpen, onEdit, onGenerateReport, onExportMarkdown, onDelete, onClose }`。搬迁行 905-953。

### 步骤 4：重写 LeftPanel.tsx
保留状态：`searchTerm, activeGroup, isDragging, confirmState`。
保留 hooks：`useFileUpload`、`useDeferredValue(searchTerm)`、`filteredFiles` useMemo、`categoryCountMap` useMemo、`parentCategories/childCategories` 派生、`useEffect`（初始化加载 + reports 切换加载）、拖拽 handlers（`handleDragOver/handleDragLeave/handleDropFiles`，因为 onDrop 绑在最外层 div）、`handleDeleteCompany`（涉及 showMessageBox，留在父组件）。

新增组合：`useReportOperations`、`useRegulationFileOperations`、`useImportExport`。

JSX 骨架（约 80 行）：
```tsx
<div onDragOver onDragLeave onDrop>
  <BrandHeader onOpenSettings={...} />
  <TabSwitcher activeGroup={activeGroup} onChange={setActiveGroup} />
  {activeGroup === 'regulations' ? (
    <>
      <RegulationToolbar {...importExport} ... />
      <SearchAndFilter ... />
    </>
  ) : (
    <ReportsToolbar onGenerateEnterpriseReport={() => reportOps.handleGenerateEnterpriseReport()} />
  )}
  <div className="flex-1 overflow-y-auto px-2 pb-2">
    {isDragging && <DragOverlay show />}
    {activeGroup === 'regulations'
      ? <RegulationList {...fileOps} files={filteredFiles} ... />
      : <ReportList reports={reportOps.reports} onOpenReport={openReportTab} ... />
    }
  </div>
  <CompanySwitcher ... onDeleteCompany={handleDeleteCompany} />
  <StatusBar modelStatus={modelStatus} dataPath={activeCompany?.dataPath} ... />
  <FileContextMenu menu={fileOps.contextMenu} ... />
  <ConfirmDialog open={confirmState.open} ... />
  {fileOps.editingFile && <FileInfoEditDialog file={fileOps.editingFile} ... />}
</div>
```

## 关键文件
- 修改：`src/types/index.ts`、`src/hooks/index.ts`、`src/components/LeftPanel.tsx`
- 新建 hooks：`src/hooks/useImportExport.ts`、`src/hooks/useReportOperations.ts`、`src/hooks/useRegulationFileOperations.ts`
- 新建子组件：`src/components/leftpanel/{BrandHeader,TabSwitcher,DragOverlay,RegulationFileCard,ReportCard,RegulationToolbar,SearchAndFilter,ReportsToolbar,RegulationList,ReportList,CompanySwitcher,StatusBar,FileContextMenu}.tsx`

## 复用的现有模式
- `getAPI()` 安全获取 electronAPI（regulationStore.ts 模式）
- try/catch + `console.error('中文描述:', error)` 错误处理
- IPC 调用 `const result = await getAPI()?.xxx(); if (result?.success) {...}`
- `useRegulationStore.getState()` 在回调内取最新状态避免闭包陈旧
- `React.memo` 包裹列表项组件优化渲染

## 风险点
1. **闭包陈旧**：`selectedFileIds` 是 Set，`handleBatchDelete` 的 onConfirm 闭包捕获旧值。保持原代码用 `setConfirmState` 闭包捕获当时快照的模式；`toggleSelect` 用函数式 `setSelectedFileIds(prev => ...)`。
2. **import 路径**：子目录引用改用 `@/` 别名（`@/types`、`@/store/regulationStore`、`@/hooks`、`@/components/ui`、`@/components/CategoryBadge`）。
3. **跨 hook 依赖**：`useRegulationFileOperations` 依赖 `useReportOperations` 的方法，通过 opts 注入保持单向数据流，不相互 import。
4. **重渲染**：`selectedFileIds` 变化让 LeftPanel 重渲染；用 `React.memo` 包裹 `RegulationFileCard`，比较 `file.id + isSelected + isActive` 减少 list 重渲染。

## 验证方式
1. **类型检查**：`npx tsc --noEmit` 无报错。
2. **开发服务器**：`npm run dev` 启动后人工测试以下场景：
   - 法规文件：上传 PDF/DOCX → 进度显示 → 列表刷新 → 搜索过滤 → 分类筛选 → 点击打开 → 右键菜单（打开/编辑/生成报告/导出MD/删除）→ 单选/全选 → 批量删除 → 批量生成报告 → 编辑文件信息对话框
   - 报告：切换到 reports tab → 列表加载 → 生成企业报告 → 点击打开 → 导出 → 删除（含确认弹窗）
   - Excel：导入 Excel → 显示结果 → 下载模板 → 导出清单 → 导出条款
   - 公司：切换公司 → 删除公司（含确认弹窗）→ 新增公司入口
   - 拖拽：拖拽文件到面板 → 显示遮罩 → 上传
   - 状态栏：模型状态指示灯 → 数据存储路径显示 → 设置入口
3. **回归对照**：逐项对照重构文档第 4 节"回归范围"清单，确保所有行为与重构前完全一致。
