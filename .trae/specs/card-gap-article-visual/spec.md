# 条款区块卡片间隙视觉优化 Spec

## Why
当前法规条款区块使用 `border-b` 白色边界线进行视觉分隔，在虚拟滚动环境中因 `transform: translateY()` 创建独立层叠上下文，导致边界线 z-index 行为不一致——部分边界线浮在状态UI上方，部分则不会，造成视觉混乱和层级显示问题。

## What Changes
- 移除虚拟滚动行内所有 `border-b border-border/50` 和 `border-b border-border` 分隔线
- 将条款行从"扁平列表+底线分隔"改为"圆角卡片+垂直间距"视觉模式
- 展开面板（ReasoningPanel）融入卡片内部，移除独立 border-b
- 保持表头、筛选栏、批量操作栏等非虚拟滚动区域的 border-b 不变
- 保持所有功能逻辑、事件处理、组件接口完全不变

## Impact
- Affected code: `src/components/table/ArticleTable.tsx`（仅 CSS 类名变更，无逻辑变更）
- Affected specs: 无（纯视觉变更，不影响任何功能规格）
- 不涉及任何 props 接口、state 管理、事件处理、Store 交互的变更

## ADDED Requirements

### Requirement: 卡片化条款区块视觉分隔
系统 SHALL 使用圆角卡片样式替代水平边界线来区分各法规条款区块。

#### Scenario: 条款行默认显示
- **WHEN** 用户查看法规条款列表
- **THEN** 每个条款以独立圆角卡片呈现，卡片间有 4px 垂直间距（my-1）
- **AND** 卡片具有 `rounded-xl` 圆角和 `bg-bg-card/40` 微弱背景色
- **AND** 卡片默认边框为透明（`border border-transparent`），hover 时显示微弱边框（`hover:border-border/30`）

#### Scenario: 条款行 hover 交互
- **WHEN** 用户鼠标悬停在某个条款卡片上
- **THEN** 卡片显示微弱边框（`border-border/30`）和 hover 背景色（`bg-bg-hover/30`）
- **AND** 视觉效果平滑过渡（`transition-all`）

#### Scenario: 条款展开状态
- **WHEN** 用户点击展开某个条款
- **THEN** 展开的条款卡片背景变为 `bg-bg-active/30`
- **AND** 展开面板（ReasoningPanel）以圆角内嵌区域融入卡片内部（`bg-bg-dark/40 rounded-lg mt-2 mx-2 mb-1`）
- **AND** 展开面板与主行之间无水平分隔线

#### Scenario: 条款选中状态
- **WHEN** 用户勾选某个条款的复选框
- **THEN** 该条款卡片背景叠加 `bg-accent-primary/5` 选中色
- **AND** 卡片圆角和间距样式不变

## MODIFIED Requirements

### Requirement: 虚拟滚动行样式
原：条款行使用 `border-b border-border/50` 水平线分隔，展开面板使用 `border-b border-border` 分隔。
改为：条款行使用圆角卡片 + 垂直间距分隔，展开面板融入卡片内部，无水平分隔线。

## REMOVED Requirements

### Requirement: 条款行底部边界线
**Reason**: 虚拟滚动层叠上下文导致 border-b z-index 行为不一致，产生视觉bug
**Migration**: 以卡片间距（margin）替代，无需数据迁移
