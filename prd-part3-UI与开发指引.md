# ComplianceVault 开发需求文档 v4.0 — Part 3：UI 设计与开发指引

> 本文档为三份拆分文档之一。完整文档共三部分：
> - Part 1：项目概述、技术栈、数据流、数据模型、数据库设计
> - Part 2：功能模块详细需求（文件解析、合规评价、报告、推理引擎）
> - Part 3（本文）：UI/UX 设计规范、三栏布局、组件设计、开发指引
>
> 跨文档引用说明：
> - 本文的三栏联动机制（九.E）依赖 Part 1 第五章的 GraphNode/GraphEdge/GraphFilter 类型
> - 本文的条款表格（九.C）调用 Part 2 第八章的合规判定逻辑
> - 本文的推理面板（九.C.3）展示 Part 2 第八章 8.4 的推理结果
> - Zustand store（uiStore、regulationStore、graphStore）是 Part 2 和 Part 3 的共享状态层

---

## 九、UI/UX 设计规范

### 9.2 配色方案（深色主题）

```css
/* ===== v4.0 深色主题配色（参照 Obsidian） ===== */

/* 背景层次（三级灰度递进） */
--bg-darkest: #1a1a2e;      /* 左侧面板背景 */
--bg-dark: #16213e;         /* 中间面板背景 */
--bg-medium: #1a1a2e;       /* 右侧面板背景 */
--bg-card: #0f3460;         /* 卡片/行悬浮背景 */
--bg-hover: #1a3a5c;        /* 行悬浮高亮 */
--bg-active: #1e3a5f;       /* 选中行/激活项 */

/* 文字层次 */
--text-primary: #e2e8f0;    /* 主文字（标题、正文） */
--text-secondary: #94a3b8;  /* 次要文字（元信息、描述） */
--text-muted: #64748b;      /* 弱化文字（占位符、提示） */
--text-heading: #f1f5f9;    /* 标题文字 */

/* 品牌强调色 */
--accent-primary: #3b82f6;  /* 主强调色（链接、选中态） */
--accent-purple: #8b5cf6;   /* 紫色（标签、引用、图谱节点-法规） */
--accent-cyan: #06b6d4;     /* 青色（图谱节点-行业标准） */

/* 语义色 */
--success: #22c55e;         /* 合规 - 绿色 */
--danger: #ef4444;          /* 不合规 - 红色 */
--warning: #f59e0b;         /* 待确认 - 橙色 */
--info: #3b82f6;            /* 信息/推理 - 蓝色 */

/* 推理模式色 */
--local-model: #8b5cf6;     /* 本地模型 - 紫色 */
--api-model: #06b6d4;       /* API 模式 - 青色 */

/* 边框与分隔 */
--border: #334155;          /* 面板边框 */
--border-light: #1e293b;    /* 行分隔线 */
--divider: #475569;         /* 拖拽分隔条 */

/* 图谱专用色 */
--graph-node-regulation: #8b5cf6;   /* 法规文件节点 - 紫色 */
--graph-node-standard: #06b6d4;     /* 行业标准节点 - 青色 */
--graph-node-article: #3b82f6;      /* 条款节点 - 蓝色 */
--graph-node-keyword: #f59e0b;      /* 关键词节点 - 橙色 */
--graph-node-current: #22c55e;      /* 当前选中节点 - 绿色 */
--graph-link: #475569;              /* 连接线 - 灰色 */
--graph-link-highlight: #3b82f6;    /* 高亮连接线 - 蓝色 */
```

| 颜色 | 应用场景 | 用户认知 |
|------|---------|---------|
| 紫色 | 法规节点、标签、引用高亮 | 法规文件/分类标记 |
| 蓝色 | 内部链接、条款节点、信息提示 | 可点击跳转/条款相关 |
| 青色 | 行业标准节点、API 模式 | 行业标准/外部服务 |
| 橙色 | 关键词节点、待确认状态 | 需要注意/待处理 |
| 绿色 | 合规状态、当前选中节点 | 已通过/当前位置 |
| 红色 | 不合规状态 | 存在问题/需要整改 |
| 灰度阶梯 | 信息层级 | 自动区分重要性 |

### 9.3 布局规范

```
三栏布局尺寸规范：
├── LeftPanel：240px（固定），可折叠至 0px
├── CenterPanel：flex-1（自适应，最小 600px）
├── RightPanel：320px（固定），可折叠至 0px
├── 面板分隔条：4px，可拖拽调整相邻面板宽度
├── 最小窗口宽度：1024px
└── 标签页高度：36px
```

### 9.4 字体规范

| 用途 | 字号 | 字重 | 字体 |
|------|------|------|------|
| 法规名称（中间面板标题） | 22px | 700 | 系统无衬线字体 |
| 模块标题 | 16px | 600 | 系统无衬线字体 |
| 正文 | 14px | 400 | 系统无衬线字体 |
| 条款表格内容 | 13px | 400 | 系统无衬线字体 |
| 推理链路 | 12px | 400 | 等宽字体（JetBrains Mono / Fira Code） |
| 左侧文件树 | 13px | 400 | 系统无衬线字体 |
| 图谱节点标签 | 11px | 500 | 系统无衬线字体 |
| 状态栏 | 11px | 400 | 系统无衬线字体 |

### 9.5 组件规范

#### 9.5.1 判定状态选择器（三态）

- 合规：绿色背景 `#22c55e` + 白色文字 + 圆角 pill
- 不合规：红色背景 `#ef4444` + 白色文字 + 圆角 pill
- 待确认：橙色背景 `#f59e0b` + 白色文字 + 圆角 pill
- 未判定：灰色虚线边框 + "未判定" 文字
- 点击展开下拉菜单，当前选中项带勾选标记
- 选择后立即保存到 SQLite，触发三栏联动更新

#### 9.5.2 推理面板

条款行展开时显示。结构：标题栏（"智能推理"）→ 推理模式 + 置信度进度条 → 推理依据（Step 1 语义检索 → Step 2 逻辑推理 → Step 3 结论）→ 来源条款链接 → 操作按钮（采纳/修改/跳过）。

**样式规范**：
- 背景：`rgba(59, 130, 246, 0.08)`，左侧边框：3px 实线 `#3b82f6`
- 推理步骤使用等宽字体，编号列表
- 置信度进度条颜色编码：≥80% 绿色、50-79% 蓝色、<50% 橙色
- 来源条款为蓝色链接样式，可点击跳转

#### 9.5.3 人工复核面板

置信度 <50% 时显示。结构：标题栏（"建议人工复核"）→ 置信度进度条 → 原因列表 → 操作按钮（标记合规/不合规/稍后处理）。

**样式规范**：
- 背景：`rgba(245, 158, 11, 0.08)`，左侧边框：3px 实线 `#f59e0b`

---

## 九.A、三栏布局架构设计

### 9.A.1 Workspace 模型

```
Workspace (根)
├── LeftPanel (可折叠)
│   ├── PanelHeader (工具栏)
│   ├── FileTree (文件树)
│   └── PanelFooter (状态栏)
├── CenterPanel (自适应)
│   ├── TabBar (标签页栏)
│   │   ├── Tab[] (多个标签)
│   │   └── NewTabButton (新建标签)
│   └── TabContent (标签内容)
│       ├── RegulationHeader (法规元信息)
│       ├── ArticleTable (条款表格)
│       └── ReasoningPanel (推理面板)
└── RightPanel (可折叠)
    ├── GraphToolbar (图谱工具栏)
    ├── ForceGraph (力导向图谱)
    ├── GraphLegend (图例)
    └── GraphStatusBar (状态栏)
```

### 9.A.2 面板分隔条

使用 `react-resizable-panels` 实现可拖拽的面板分隔：

```tsx
import { Panel, PanelGroup, PanelResizeHandle } from 'react-resizable-panels';

function MainLayout() {
  return (
    <PanelGroup direction="horizontal" autoSaveId="compliance-vault-layout">
      <Panel defaultSize={18} minSize={12} collapsible>
        <LeftPanel />
      </Panel>
      <PanelResizeHandle className="w-1 bg-[var(--divider)] hover:bg-[var(--accent-primary)] transition-colors" />
      <Panel defaultSize={50} minSize={40}>
        <CenterPanel />
      </Panel>
      <PanelResizeHandle className="w-1 bg-[var(--divider)] hover:bg-[var(--accent-primary)] transition-colors" />
      <Panel defaultSize={32} minSize={20} collapsible>
        <RightPanel />
      </Panel>
    </PanelGroup>
  );
}
```

**分隔条交互规范**：

- 默认 4px 宽度，鼠标悬停时变为蓝色（`--accent-primary`），提示可拖拽
- 拖拽时显示 2px 蓝色指示线，实时更新面板宽度（60fps）
- 释放后通过 `autoSaveId` 自动持久化到 localStorage
- 双击分隔条重置为默认宽度

### 9.A.3 状态持久化

```typescript
// 面板状态持久化策略
interface PersistedUIState {
  leftPanelWidth: number;     // 左侧面板宽度百分比
  rightPanelWidth: number;    // 右侧面板宽度百分比
  leftPanelCollapsed: boolean; // 左侧面板是否折叠
  rightPanelCollapsed: boolean; // 右侧面板是否折叠
  openTabs: TabInfo[];        // 打开的标签页列表
  activeTabId: string | null; // 当前激活的标签页 ID
  graphFilter: GraphFilter;   // 图谱过滤条件
}

// 持久化到 localStorage，key: 'compliance-vault-ui-state'
// 使用 Zustand 的 persist 中间件自动同步
```

---

## 九.B、左侧面板设计

### 9.B.1 整体结构

顶部：品牌标识 + 工具栏（[+ 新建] [搜索] [设置]）。中间：三个可折叠分组（法规文件、行业标准、合规报告），法规项显示名称 + 合规率进度条。底部：状态栏（本地模型状态 + Vault 路径）。

### 9.B.2 法规文件项设计

- **法规名称**：14px 粗体，单行截断（超长显示省略号）
- **元数据摘要**：12px 次要文字，显示 `条款数 | 合规率`
- **合规率进度条**：3px 高度细条，≥80% 绿色、50-79% 橙色、<50% 红色
- **选中态**：左侧 2px 蓝色指示条 + 背景高亮
- **悬浮态**：背景色微变

### 9.B.3 搜索过滤

- 顶部搜索栏实时过滤（300ms 防抖），搜索范围：法规名称、发布机构、条款内容，高亮匹配文字

### 9.B.4 右键菜单

| 菜单项 | 说明 |
|--------|------|
| 打开 | 在中间面板打开（等同左键点击） |
| 在新标签中打开 | 在中间面板新建标签打开 |
| 元数据编辑 | 弹出元数据编辑对话框 |
| 生成合规报告 | 触发报告生成流程 |
| 导出 Markdown | 导出法规文件为 .md |
| 删除 | 删除法规文件（二次确认） |

---

## 九.C、中间面板设计

### 9.C.1 标签页系统

- 活跃标签：底部 2px 蓝色下划线 + 文字颜色较亮
- 非活跃标签：底部无边框 + 文字颜色较暗
- 关闭按钮（×）：标签右侧，12px 灰色图标，悬浮变红
- 新建标签按钮（+）：标签栏最右侧，灰色圆形按钮
- 标签文字：法规名称，最大宽度 150px，超长截断
- 标签数量超过 8 个时，超出部分滚动显示
- 拖拽标签调整顺序（v4.0 暂不实现，预留接口）

### 9.C.2 法规元信息头部

显示法规名称（22px 粗体）→ 发布机构 → 发布/生效日期 → 统计卡片（总条款/合规/不合规/待确认数量）→ 合规率进度条。

### 9.C.3 条款表格（飞书多维表格风格）

#### 表格结构

```
┌──────┬──────────────────────────┬──────────┬──────────┬──────────┐
│ 序号  │ 条款内容                  │ 状态     │ 备注     │ 验证材料  │
├──────┼──────────────────────────┼──────────┼──────────┼──────────┤
│ ▶ 第一条│ 为了保障网络安全，维护...│ [✅合规▼] │ [点击添加]│ [+ 上传]  │
│ ▶ 第二条│ 在中华人民共和国境内...│ [⏳待确认▼]│ 已添加备注 │ 📎 2     │
│ ▶ 第三条│ 国家坚持网络安全与...  │ [❌不合规▼]│ [点击添加]│          │
└──────┴──────────────────────────┴──────────┴──────────┴──────────┘

列宽规范：
- 序号列：60px（固定）
- 条款内容列：flex-1（自适应，最小 300px）
- 状态列：120px（固定）
- 备注列：200px（固定）
- 验证材料列：160px（固定）
```

#### 行内状态选择器

1. 默认态：显示当前状态标签（pill 形状），合规=绿/不合规=红/待确认=橙/未判定=灰色虚线边框
2. 点击展开下拉菜单，当前选中项带勾选标记
3. 选择后：立即更新显示 → 防抖 500ms 保存 SQLite → 触发三栏联动 → 选择"不合规"自动展开详情表单

#### 行内备注编辑

1. 默认态：有备注显示文本（单行截断，最大 30 字符）；无备注显示灰色占位符
2. 点击切换 textarea 编辑模式（高度自适应，最小 60px，最大 200px）
3. 失焦自动保存（防抖 300ms）；Enter 保存（Shift+Enter 换行）

#### 行内附件上传

1. 无附件显示灰色 "+" 按钮；有附件显示缩略图/图标 + 数量
2. 支持点击/拖拽上传，支持图片/PDF/Word/Excel，单个 ≤10MB，单条款最多 5 个
3. 图片缩略图 48x48 点击弹出预览；其他文件点击用系统默认程序打开
4. 悬浮显示删除按钮（×），删除需二次确认

#### 行展开（推理面板）

- 每行左侧展开箭头（▶），有推理结果时变蓝色
- 手风琴模式（同时只展开一个），展开时右侧图谱高亮关联节点

### 9.C.4 虚拟滚动

- 使用 `@tanstack/react-virtual`，默认行高 72px，展开推理面板时动态高度
- 仅渲染可见区域行（上下各缓冲 5 行）
- 条款内容超过 200 字默认截断，显示"展开全文"按钮

---

## 九.D、右侧面板设计

### 9.D.1 关系图谱概述

| 关联类型 | 边类型 | 说明 | 数据来源 |
|---------|--------|------|---------|
| 法规间引用 | reference | 法规A引用了法规B | 条款内容正则提取 |
| 条款间相似 | similarity | 条款A与条款B语义相似 | 语义模型/规则引擎 |
| 条款-关键词 | keyword | 条款包含某个关键词 | NLP 关键词提取 |
| 法规-条款 | hierarchy | 法规包含条款的层级关系 | 数据结构固有 |

### 9.D.2 节点类型与视觉设计

| 节点类型 | 形状 | 尺寸 | 颜色 | 标签 | 悬浮信息 |
|---------|------|------|------|------|---------|
| 法规文件 | 圆形 | 半径 12-20px（动态） | 紫色 `#8b5cf6` | 法规名称 11px 白色 | "XX条 \| 合规率 XX%" |
| 行业标准 | 圆形 | 半径 10-16px | 青色 `#06b6d4` | 标准编号 11px 白色 | "XX条" |
| 条款 | 圆形 | 半径 4-8px | 按状态着色 | 条款编号 10px 灰色（缩放后显示） | - |
| 关键词 | 菱形 | 6-10px（按频率动态） | 橙色 `#f59e0b` | 关键词 10px 灰色 | - |

条款节点状态色：合规 `#22c55e`、不合规 `#ef4444`、待确认 `#f59e0b`、未判定 `#64748b`。法规节点选中时绿色边框 + 发光效果。

### 9.D.3 力导向布局参数

```typescript
// d3-force 力导向布局配置
const graphConfig = {
  // 力的参数
  forces: {
    // 连接力：节点间的弹簧拉力
    link: {
      distance: 80,        // 连接线理想长度
      strength: 0.3,       // 弹簧强度
    },
    // 排斥力：节点间的电场排斥
    charge: {
      strength: -150,      // 排斥力强度（负值 = 排斥）
      distanceMax: 400,    // 最大排斥距离
    },
    // 中心力：将所有节点拉向画布中心
    center: {
      strength: 0.05,      // 中心力强度
    },
    // 碰撞检测：防止节点重叠
    collide: {
      radius: 20,          // 碰撞半径
      strength: 0.8,       // 碰撞力强度
    },
  },
  // 模拟参数
  simulation: {
    alpha: 1,              // 初始"温度"
    alphaDecay: 0.0228,    // 冷却速率
    alphaMin: 0.001,       // 最低温度阈值
    velocityDecay: 0.4,    // 速度衰减
  },
};
```

### 9.D.4 图谱交互

| 交互 | 行为 | 实现方式 |
|------|------|---------|
| **节点拖拽** | 拖拽节点改变位置，释放后固定 | `onNodeDrag` + 设置 `fx/fy` |
| **缩放** | 鼠标滚轮缩放图谱 | d3-zoom 内置 |
| **平移** | 拖拽空白区域平移 | d3-zoom 内置 |
| **节点点击** | 法规节点→切换标签；条款节点→滚动到对应行 | `onNodeClick` dispatch |
| **节点悬停** | 高亮直接关联节点和连线，淡化无关节点 | `nodeRelSize` + `linkDirectionalParticles` |
| **双击节点** | 以该节点为中心重新布局（局部图谱模式） | 更新 `focusNodeId` |
| **画布双击** | 重置为全局图谱视图 | 清除 `focusNodeId` |
| **搜索过滤** | 工具栏搜索框高亮匹配节点 | `nodeReducer` 过滤 |

### 9.D.5 局部图谱模式

以选中法规节点为中心展开：中心节点放大 + 绿色高亮，一级关联正常显示，二级关联半透明，无关节点隐藏。

**深度控制**：depth=1 直接关联（引用法规 + 所属条款）、depth=2 二级关联（关联法规条款 + 相似条款）、depth=3 完整关系网络。

### 9.D.6 图谱工具栏

搜索框（300ms 防抖）+ 类型过滤下拉（法规/标准/条款/关键词）+ 深度选择下拉（1/2/3）+ 重置按钮。

### 9.D.7 图例与状态栏

图例显示节点类型和状态色。状态栏显示节点数、边数、视图模式。

---

## 九.E、三栏联动机制

### 9.E.1 联动事件流

```
[左侧] 点击法规文件
  → dispatch(selectRegulation(fileId))
  → [中间] 新增/切换标签 → 加载法规详情 → 渲染条款表格
  → [右侧] 高亮法规节点 → 展开局部图谱

[中间] 切换条款状态
  → dispatch(updateArticleStatus(articleId, status))
  → [左侧] 更新合规率进度条
  → [右侧] 更新条款节点颜色

[中间] 展开推理面板
  → dispatch(showReasoning(articleId))
  → [右侧] 高亮来源条款节点和连线

[右侧] 点击法规节点
  → dispatch(selectGraphNode(nodeId))
  → [左侧] 高亮法规项
  → [中间] 切换/新建标签

[右侧] 点击条款节点
  → [中间] 滚动到对应条款行并高亮闪烁

[右侧] 点击关键词节点
  → [中间] 高亮所有包含该关键词的条款行

[右侧] 悬停节点
  → 高亮直接关联（透明度 0.2 淡化无关节点）+ tooltip

[右侧] 双击节点
  → 切换局部图谱视图
```

### 9.E.2 Zustand Store 联动设计

```typescript
// ===== UI Store（面板和标签页状态） =====
interface UIStore {
  // 面板状态
  leftPanelCollapsed: boolean;
  rightPanelCollapsed: boolean;
  leftPanelWidth: number;    // 百分比，默认 18
  rightPanelWidth: number;   // 百分比，默认 32

  // 标签页状态
  openTabs: TabInfo[];
  activeTabId: string | null;

  // 图谱状态
  graphFilter: GraphFilter;
  graphFocusNodeId: string | null;
  hoveredNodeId: string | null;  // 当前悬浮的图谱节点

  // Actions
  toggleLeftPanel: () => void;
  toggleRightPanel: () => void;
  setLeftPanelWidth: (w: number) => void;
  setRightPanelWidth: (w: number) => void;
  openTab: (regulationFileId: string, title: string) => void;
  closeTab: (tabId: string) => void;
  setActiveTab: (tabId: string) => void;
  setGraphFilter: (filter: Partial<GraphFilter>) => void;
  setGraphFocusNode: (nodeId: string | null) => void;
  setHoveredNode: (nodeId: string | null) => void;
}

interface TabInfo {
  id: string;               // 标签唯一 ID
  regulationFileId: string; // 关联的法规文件 ID
  title: string;            // 显示标题（法规名称）
}

// ===== Regulation Store（法规和条款状态） =====
interface RegulationStore {
  activeRegulationId: string | null;
  activeArticleId: string | null;
  regulationFiles: RegulationFile[];
  articles: Map<string, RegulationArticle[]>;  // 按法规 ID 索引

  setActiveRegulation: (id: string | null) => void;
  setActiveArticle: (id: string | null) => void;
  updateArticleStatus: (articleId: string, status: boolean | null, method: 'manual' | 'auto') => void;
  updateArticleNote: (articleId: string, note: string) => void;
}

// ===== Graph Store（图谱状态） =====
interface GraphStore {
  nodes: GraphNode[];
  edges: GraphEdge[];
  isLoading: boolean;

  setNodes: (nodes: GraphNode[]) => void;
  setEdges: (edges: GraphEdge[]) => void;
  updateNodeStatus: (articleId: string, status: string) => void;
  buildGraphFromData: (regulations: RegulationFile[], articles: RegulationArticle[]) => void;
}
```

### 9.E.3 联动实现模式

```typescript
// 联动实现示例：左侧点击法规 → 中间和右侧响应

// 左侧面板：法规项点击处理
function handleRegulationClick(fileId: string) {
  const file = regulationStore.files.find(f => f.id === fileId);
  if (!file) return;

  // 1. 更新 store 中的活跃法规
  regulationStore.setActiveRegulation(fileId);

  // 2. 在中间面板打开/切换标签
  uiStore.openTab(fileId, file.regulationName);
  uiStore.setActiveTab(/* 已有标签则切换，否则新建 */);

  // 3. 在右侧图谱中聚焦该法规节点
  uiStore.setGraphFocusNode(fileId);
}

// 中间面板：监听活跃法规变化，加载条款数据
const activeRegulationId = useRegulationStore(s => s.activeRegulationId);
useEffect(() => {
  if (activeRegulationId) {
    loadArticles(activeRegulationId);
  }
}, [activeRegulationId]);

// 右侧面板：监听聚焦节点变化，更新局部图谱
const focusNodeId = useUIStore(s => s.graphFocusNodeId);
useEffect(() => {
  if (focusNodeId) {
    graphStore.buildLocalGraph(focusNodeId, uiStore.graphFilter.depth);
  } else {
    graphStore.buildGlobalGraph();
  }
}, [focusNodeId, uiStore.graphFilter.depth]);
```

---

## 九.F、空状态设计

三栏均显示空状态引导：左侧各分组显示"暂无文件/报告"；中间面板显示上传引导（图标 + "上传法规文件开始合规体检" + 支持格式说明 + [选择文件上传] 按钮 + 拖拽区域）；右侧面板显示"上传法规文件后自动生成关系图谱"。

**空状态设计规范**：
- 图标：48px 灰色线性图标（lucide-react）
- 标题：16px 中等字重，`--text-secondary` 颜色
- 描述：13px 常规字重，`--text-muted` 颜色
- 操作按钮：主按钮 `--accent-primary` 蓝色填充，次要按钮边框样式
- 拖拽区域：虚线边框 + 悬浮时边框变蓝色

| 面板 | 空状态条件 | 显示内容 |
|------|-----------|---------|
| 左侧-法规文件 | 无上传文件 | "暂无法规文件" + 上传引导 |
| 左侧-行业标准 | 无上传文件 | "暂无行业标准文件" |
| 左侧-合规报告 | 无生成报告 | "暂无合规报告" |
| 中间面板 | 未选择法规 | 上传引导 + 拖拽区域 |
| 右侧面板 | 无图谱数据 | "上传法规文件后自动生成关系图谱" |

---

## 十、TRAE SOLO 开发指引

### 10.1 .rules 配置文件

```
# 项目规范

## 技术栈
- 使用 React 18 函数组件 + Hooks，不使用 class 组件
- 使用 TypeScript，所有文件使用 .ts 或 .tsx 扩展名
- 使用 Tailwind CSS 做样式
- 使用 Vite + vite-plugin-electron 作为构建工具
- 使用 Electron 作为桌面应用运行时
- 使用 electron-builder 进行跨平台打包
- 使用 react-router-dom 做路由（v4.0 仅两个顶层路由）
- 使用 Zustand 做全局状态管理
- 使用 react-window 做虚拟滚动（列表场景）
- 使用 @tanstack/react-table + @tanstack/react-virtual 做条款表格（v4.0 新增）
- 使用 react-force-graph-2d + d3-force 做关系图谱（v4.0 新增）
- 使用 react-resizable-panels 做三栏面板布局（v4.0 新增）

## Electron 架构规范
- 主进程（main process）：负责文件系统操作、数据库操作、原生 API 调用
- 渲染进程（renderer process）：负责 UI 渲染，通过 IPC 与主进程通信
- Preload 脚本：使用 contextBridge 安全暴露主进程 API 给渲染进程
- 文件操作统一通过主进程执行，渲染进程通过 IPC 请求
- 数据库操作统一在主进程执行，渲染进程通过 IPC 获取数据
- 所有 IPC 通信通道必须在 preload.ts 中通过 contextBridge.exposeInMainWorld() 声明
- 禁止在渲染进程中直接使用 Node.js API（nodeIntegration: false）
- 使用 @electron/remote 简化跨进程调用（已通过 preload 安全暴露）

## electron-builder 打包规范
- Windows：输出 .exe（NSIS）和 .msi 安装包
- macOS：输出 .dmg 安装包
- Linux：输出 .AppImage 和 .deb 包
- 应用 ID：com.compliance-vault.app
- 安装包必须包含 ONNX 模型文件（放置在 resources/models/ 目录，随安装包分发）
- 数据库文件位于 app.getPath('userData')/compliance-vault.db
- 日志文件位于 app.getPath('userData')/logs/

## 架构原则
- 100% 本地离线运行，零云端依赖（API 模式除外，默认禁用）
- SQLite 为运行时唯一真相源（Source of Truth）
- Vault 文件夹中的 Markdown 文件仅为异步导出/按需同步产物
- 数据变更先写 SQLite（即时），再通过 syncToVault() 防抖同步到 Vault（延迟 2s）
- 严禁实时双写 SQLite 和文件系统，规避状态分裂风险

## 三栏/图谱/表格开发规范（v4.0 新增，详见第九章）
- 三栏布局：react-resizable-panels，左 240px/右 320px/中间自适应，Zustand subscribe 联动
- 图谱：react-force-graph-2d + d3-force，nodeReducer/linkReducer 悬浮高亮，300ms 防抖搜索
- 表格：@tanstack/react-table + react-virtual，行内编辑防抖 500ms 保存，手风琴推理面板

## BYOD 性能红线（路演设备性能有限，必须遵守）

### 懒加载
- pdfjs-dist、mammoth.js 等大型解析库仅在用户首次点击"上传文件"时动态 import()
- onnxruntime-node 仅在用户首次点击"启用推理"时在主进程中加载
- react-force-graph-2d 仅在右侧面板首次展开时动态 import()
- 禁止在应用启动时全量加载所有依赖

### 内存管控
- PDF/Word 文件解析完成后，必须立即释放原始 ArrayBuffer（设为 null）
- SQLite 查询必须分页加载（每批 50 条），禁止一次性加载全部条款到内存
- 条款内容文本超过 1000 字时，列表视图仅显示前 200 字 + "展开"按钮
- 图谱节点超过 500 个时，自动隐藏关键词节点，仅显示法规和条款节点

### 虚拟滚动
- 条款表格强制使用 @tanstack/react-virtual，禁止全量 DOM 渲染
- 法规列表、推理日志列表等长列表使用 react-window
- 单个列表项高度不得超过 120px

### 降级回退
- 语义模型加载异常（如模型文件损坏）时自动降级为纯规则引擎模式，UI 显示提示
- 无 WebGPU/WASM 回退需求（onnxruntime-node 直接使用 CPU 原生执行）
- 图谱数据量过大时（>1000 节点），自动切换到简化视图（仅法规节点）

### 状态管理
- 全局状态统一使用 Zustand store，禁止深层 React Context 传递导致不必要的重渲染
- Zustand store 按功能模块拆分（uiStore、regulationStore、graphStore、reasoningStore）
- 组件仅订阅所需的 store slice，避免订阅整个 store
- 使用 Zustand persist 中间件持久化 UI 状态

## 代码规范
- 组件文件使用 PascalCase 命名（如 ArticleRow.tsx）
- 工具函数文件使用 camelCase 命名（如 parsePDF.ts）
- 类型定义统一放在 src/types/ 目录
- 数据库操作放在 src/db/ 目录（主进程）
- Markdown 模板放在 src/templates/ 目录
- 推理引擎相关代码放在 src/reasoning/ 目录（主进程）
- Electron 主进程代码放在 src/main/ 目录
- Electron preload 脚本放在 src/preload/ 目录
- IPC 通信类型定义放在 src/ipc/ 目录
- 图谱相关代码放在 src/components/graph/ 目录（v4.0 新增）
- 条款表格相关代码放在 src/components/table/ 目录（v4.0 新增）
- 所有文本使用中文，代码注释使用中文

## 文件解析规范
- PDF 解析使用 pdfjs-dist，配置好 Worker
- Word 解析使用 mammoth.js
- 自动提取元数据（名称、发布机构、日期）
- 条款识别使用正则匹配，支持多种法规格式
- 解析完成后必须释放原始 ArrayBuffer

## 推理引擎规范
- v1.0 路演基线：规则引擎（RuleBasedStrictnessScorer），基于情态动词强度+量化阈值+适用范围
- 语义增强：onnxruntime-node + all-MiniLM-L6-v2 ONNX 格式，作为规则引擎的增强层
- API 模式默认禁用，仅作为 v2.0+ 可选扩展插件
- 所有推理结果必须记录推理日志
- 推理链路必须在界面中完整展示
- 置信度 < 50% 自动标记"建议人工复核"
- 用户可一键覆盖任何自动判定结果
- StrictnessScorer 接口预留：v2.0+ 可替换为本地模型实现

## 数据库规范
- 使用 better-sqlite3 操作 SQLite 数据库
- SQLite 为运行时唯一真相源
- 数据库文件位于 app.getPath('userData')/compliance-vault.db
- 开启 WAL 模式提升并发读写性能
- 每条判定记录包含：判定方式（人工/自动）、置信度、推理日志 ID
- 推理日志完整记录：匹配结果、逻辑链路、用户操作
- 查询必须分页加载（每批 50 条）
- 支持数据导出为 .zip 压缩包

## UI 规范（v4.0 更新，详见第九章）
- 深色主题（Obsidian 风格），三栏布局，飞书风格行内编辑表格
- 力导向图谱（可拖拽/点击/悬停），Zustand 三栏联动
- 长列表强制虚拟滚动，最小支持 1024px 宽度
```

### 10.2 建议开发步骤

| Step | 内容 | 关键产出 |
|------|------|---------|
| 1 | 项目初始化 | Electron + Vite + React + TS 项目，Tailwind CSS 深色主题变量，vite-plugin-electron，pdf.js Worker |
| 2 | Electron 主进程搭建 | main.ts、preload.ts、IPC handlers、electron-builder.yml |
| 3 | 数据层 | TypeScript 类型（GraphNode/GraphEdge/GraphFilter）、SQLite 封装（src/db/）、IPC 通信层（src/ipc/）、Vault 管理器 |
| 4 | 文件解析 | PDF/Word 解析、元数据提取、条款识别、Markdown 模板 |
| 5 | 三栏布局框架 | MainLayout（react-resizable-panels）、LeftPanel、CenterPanel 标签页、RightPanel 容器、面板持久化、空状态 |
| 6 | 条款表格 | ArticleTable（@tanstack/react-table）、行内状态/备注/附件编辑、推理面板（手风琴）、虚拟滚动 |
| 7 | 关系图谱 | GraphView、ForceGraph（react-force-graph-2d）、数据构建、节点交互、局部图谱、工具栏/图例/状态栏 |
| 8 | 三栏联动 | Zustand store（uiStore/regulationStore/graphStore）、双向联动事件流、图谱实时更新 |
| 9 | 合规评价工作流 | 逐条合规勾选、不合规详情表单、智能推理面板集成、评价记录 Markdown |
| 10 | 报告生成 | 单法规/整体合规报告、Markdown 模板、导出功能 |
| 11 | 数据沉淀 | 推理日志持久化、全量追溯、数据导入/导出、企业统计面板 |
| 12 | 打包与收尾 | electron-builder 三平台打包、样式调优、错误处理、动画优化 |
