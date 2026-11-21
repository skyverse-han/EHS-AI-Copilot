# LeftPanel 重构收尾：类型修复与验证

## Summary

LeftPanel 职责过重重构已基本完成（13 个子组件 + 3 个自定义 hooks + 主容器重写），仅剩 1 个 TypeScript 类型错误需要修复。本计划聚焦于修复该错误并完成最终验证，关闭重构任务。

## Current State Analysis

### 已完成（TaskList #1-#10 全部 completed）
- `src/types/index.ts`：新增 `ReportItem` 接口并导出
- `src/hooks/useImportExport.ts`、`useReportOperations.ts`、`useRegulationFileOperations.ts`：3 个自定义 hooks 已创建
- `src/hooks/index.ts`：桶导出已更新
- `src/components/leftpanel/`：13 个子组件全部创建（BrandHeader、TabSwitcher、DragOverlay、RegulationFileCard、ReportCard、RegulationToolbar、SearchAndFilter、ReportsToolbar、RegulationList、ReportList、CompanySwitcher、StatusBar、FileContextMenu）
- `src/components/LeftPanel.tsx`：从 981 行重写为约 325 行

### 待解决（TaskList #11 in_progress：类型检查验证）
运行 `npx tsc --noEmit` 时发现 1 个类型错误：

```
src/components/LeftPanel.tsx(248,13): error TS2322:
  Type '(regulationFileId: string) => string' is not assignable to type '(id: string) => boolean'.
    Type 'string' is not assignable to type 'boolean'.
```

**根因**：`uiStore.isTabOpen` 的返回类型是 `string | null`（返回 tab id 或 null），但子组件 props 类型错误标注为 `boolean`。

- [uiStore.ts:37](file:///d:/Trae%20Project/ComplianceVault/src/store/uiStore.ts#L37)：`isTabOpen: (regulationFileId: string) => string | null;`
- [uiStore.ts:121-124](file:///d:/Trae%20Project/ComplianceVault/src/store/uiStore.ts#L121-L124)：实现返回 `tab ? tab.id : null`
- [RegulationList.tsx:10](file:///d:/Trae%20Project/ComplianceVault/src/components/leftpanel/RegulationList.tsx#L10)：`isTabOpen: (id: string) => boolean;` ← 错误
- [RegulationFileCard.tsx:9](file:///d:/Trae%20Project/ComplianceVault/src/components/leftpanel/RegulationFileCard.tsx#L9)：`isOpen: boolean;` ← 错误

## Proposed Changes

### 修改 1：`src/components/leftpanel/RegulationList.tsx`
**What**：将 `isTabOpen` prop 类型从 `(id: string) => boolean` 改为 `(id: string) => string | null`
**Why**：与 `uiStore.isTabOpen` 的实际返回类型对齐
**How**：修改第 10 行类型声明

```typescript
// Before
isTabOpen: (id: string) => boolean;

// After
isTabOpen: (id: string) => string | null;
```

### 修改 2：`src/components/leftpanel/RegulationFileCard.tsx`
**What**：将 `isOpen` prop 类型从 `boolean` 改为 `string | null`
**Why**：与父组件 `RegulationList` 传入的 `isTabOpen(file.id)` 返回值类型对齐
**How**：修改第 9 行类型声明；`isOpen && (...)` 的 truthy 判断对 `string | null` 同样有效；`areEqual` 中的 `prev.isOpen === next.isOpen` 对 `string | null` 也正确

```typescript
// Before
interface RegulationFileCardProps {
  // ...
  isOpen: boolean;
  // ...
}

// After
interface RegulationFileCardProps {
  // ...
  isOpen: string | null;
  // ...
}
```

## Assumptions & Decisions

1. **不修改 uiStore**：`isTabOpen` 返回 `string | null`（tab id）是合理的设计，便于后续通过 tab id 操作 tab。修改子组件 props 类型对齐是更小、更安全的变更。
2. **不引入运行时行为变化**：`isOpen && (...)` 对非空字符串和 null 的判断与原 boolean 行为等价；`areEqual` 的 `===` 比较对 `string | null` 也完全正确。
3. **保留 React.memo 优化**：`areEqual` 函数逻辑不变，仅类型放宽，不影响 memo 性能优化效果。

## Verification Steps

1. **类型检查**：运行 `npx tsc --noEmit`，确认无任何错误输出
2. **任务收尾**：将 TaskList #11 标记为 completed
3. **可选回归**（如用户需要）：`npm run dev` 启动应用，确认法规文件列表的小圆点（表示 tab 已打开）正常显示

## 关键文件
- 修改：`src/components/leftpanel/RegulationList.tsx`（1 行）
- 修改：`src/components/leftpanel/RegulationFileCard.tsx`（1 行）
