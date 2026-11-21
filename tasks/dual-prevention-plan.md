# 双重预防机制模块开发计划

## 项目概述

根据PRD文档《双重预防机制模块_PRD_V2.0.md》，为ComplianceVault应用开发"风险分级管控"模块（双重预防机制）。该模块是一个完整的5步工作流：企业信息录入 → 作业活动梳理 → 危险源辨识与风险评价 → 管控措施生成 → 隐患排查表生成与导出。

## 现有架构分析

### 模块系统
- 三个模块：`compliance`（法规合规）、`risk_control`（风险分级管控）、`work_permit`（危险作业许可）
- 通过`uiStore.activeModule`切换
- `MainLayout.tsx`根据activeModule渲染不同的面板组件

### 数据库
- SQLite数据库，使用版本迁移机制（当前版本3）
- 迁移函数在`src/db/init.ts`的MIGRATIONS对象中
- 现有表：categories, regulation_files, articles, reasoning_logs, reports, settings, work_types, work_permits等

### IPC通信
- `preload.ts`暴露`electronAPI`对象
- 主进程处理IPC请求
- 现有API：法规文件、条款、推理日志、报告、设置、文件系统、数据导入导出等

### Store模式
- 使用Zustand store管理状态
- `workPermitStore.ts`是很好的参考模式

## 开发任务分解

### 阶段1：基础设施（数据库 + IPC + Store）

#### 1.1 数据库迁移
- [ ] 在`src/db/init.ts`中添加迁移版本4
- [ ] 创建`dp_activities`表（作业活动清单）
- [ ] 创建`dp_risk_items`表（风险条目）
- [ ] 创建`dp_control_measures`表（管控措施）
- [ ] 创建`dp_inspection_items`表（排查项）
- [ ] 更新CURRENT_SCHEMA_VERSION为4

#### 1.2 IPC通道定义
- [ ] 在`src/ipc/ipcTypes.ts`中添加双重预防机制相关的IPC通道
- [ ] 在`preload.ts`中暴露新的API方法
- [ ] 在`main.ts`中添加IPC处理器

#### 1.3 Store创建
- [ ] 创建`src/store/dualPreventionStore.ts`
- [ ] 定义状态接口（当前企业、当前步骤、活动清单、风险清单等）
- [ ] 实现actions（加载数据、创建、更新、删除等）

### 阶段2：UI组件开发

#### 2.1 模块入口
- [ ] 更新`RiskControlModule.tsx`，替换占位内容
- [ ] 实现`RiskLeftPanel`：步骤导航 + 数据列表
- [ ] 实现`RiskCenterPanel`：当前步骤的主内容区
- [ ] 实现`RiskRightPanel`：详情/预览区

#### 2.2 步骤1：企业信息录入
- [ ] 创建`src/components/risk-control/CompanyInfoForm.tsx`
- [ ] 实现表单：行业分类、企业规模、工艺描述、特种设备、危化品
- [ ] 集成AI生成风险标签功能

#### 2.3 步骤2：作业活动梳理
- [ ] 创建`src/components/risk-control/ActivityList.tsx`
- [ ] 实现AI推荐作业活动功能
- [ ] 支持勾选、增删改、拖拽排序

#### 2.4 步骤3：危险源辨识与风险评价
- [ ] 创建`src/components/risk-control/RiskEvaluation.tsx`
- [ ] 实现LEC评价法和风险矩阵两种模式
- [ ] 实现风险四级分类（红/橙/黄/蓝）
- [ ] 支持人工调整评级并记录理由

#### 2.5 步骤4：管控措施生成
- [ ] 创建`src/components/risk-control/ControlMeasures.tsx`
- [ ] 实现NIOSH控制层级（消除→替代→工程→管理→个人防护）
- [ ] 实现四级管控责任（公司/车间/班组/岗位）

#### 2.6 步骤5：隐患排查表生成与导出
- [ ] 创建`src/components/risk-control/InspectionTable.tsx`
- [ ] 实现排查频次分级（日/周/月/季/年）
- [ ] 实现Excel导出功能
- [ ] 实现PDF综合报告导出

### 阶段3：AI集成

#### 3.1 System Prompt设计
- [ ] 创建`src/prompts/dual-prevention/`目录
- [ ] 实现`step1_company.ts`：企业风险画像生成
- [ ] 实现`step2_activities.ts`：作业活动推荐
- [ ] 实现`step3_risk_eval.ts`：危险源辨识与风险评价
- [ ] 实现`step4_controls.ts`：管控措施生成
- [ ] 实现`step5_inspection.ts`：隐患排查表生成

#### 3.2 AI调用集成
- [ ] 封装AI调用函数（invoke和stream两种模式）
- [ ] 实现流式输出（step3使用stream模式）
- [ ] 实现批量处理和进度显示

### 阶段4：文件导出

#### 4.1 Excel导出
- [ ] 实现风险清单Excel导出
- [ ] 实现隐患排查表Excel导出（按频次分Sheet）

#### 4.2 PDF导出
- [ ] 实现综合报告PDF导出
- [ ] 包含封面、企业信息、风险汇总图表、完整清单

### 阶段5：集成与联动

#### 5.1 模块集成
- [ ] 确保路由和导航正常工作
- [ ] 测试模块切换功能
- [ ] 优化UI/UX

#### 5.2 与安全培训模块联动
- [ ] 实现高风险条目"发起安全培训"按钮
- [ ] 实现`window.ehs.nav.to`跳转和prefill

## 技术要点

### 1. 数据库表设计
```sql
-- 作业活动清单
CREATE TABLE dp_activities (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  company_id INTEGER NOT NULL,
  name TEXT NOT NULL,
  activity_type TEXT NOT NULL, -- regular / unusual / emergency
  sort_order INTEGER DEFAULT 0,
  status TEXT DEFAULT 'confirmed', -- draft / confirmed
  source TEXT DEFAULT 'ai', -- ai / manual
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now')),
  FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE
);

-- 风险条目
CREATE TABLE dp_risk_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  activity_id INTEGER NOT NULL,
  company_id INTEGER NOT NULL,
  hazard_source TEXT NOT NULL,
  hazard_category TEXT NOT NULL, -- energy/material/behavior/environment
  accident_type TEXT NOT NULL,
  eval_method TEXT DEFAULT 'lec', -- lec / matrix
  lec_l REAL, lec_e REAL, lec_c REAL, lec_d REAL,
  matrix_likelihood TEXT, matrix_severity TEXT, matrix_level TEXT,
  risk_level TEXT NOT NULL, -- red/orange/yellow/blue
  legal_basis TEXT, -- JSON数组
  ai_adjusted INTEGER DEFAULT 0,
  adjust_reason TEXT,
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now')),
  FOREIGN KEY (activity_id) REFERENCES dp_activities(id) ON DELETE CASCADE,
  FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE
);

-- 管控措施
CREATE TABLE dp_control_measures (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  risk_item_id INTEGER NOT NULL,
  hierarchy TEXT NOT NULL, -- eliminate/substitute/engineering/administrative/ppe
  control_level TEXT NOT NULL, -- company/workshop/team/post
  content TEXT NOT NULL,
  responsible_role TEXT,
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now')),
  FOREIGN KEY (risk_item_id) REFERENCES dp_risk_items(id) ON DELETE CASCADE
);

-- 排查项
CREATE TABLE dp_inspection_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  risk_item_id INTEGER NOT NULL,
  company_id INTEGER NOT NULL,
  frequency TEXT NOT NULL, -- daily/weekly/monthly/quarterly/yearly
  control_level TEXT NOT NULL, -- post/team/workshop/company
  content TEXT NOT NULL,
  standard TEXT NOT NULL,
  method TEXT,
  responsible_role TEXT,
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now')),
  FOREIGN KEY (risk_item_id) REFERENCES dp_risk_items(id) ON DELETE CASCADE,
  FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE
);
```

### 2. IPC通道设计
```typescript
// 双重预防机制相关IPC
'dp-get-company': (companyId: number) => Company
'dp-save-company': (company: Company) => void
'dp-get-activities': (companyId: number) => Activity[]
'dp-save-activities': (activities: Activity[]) => void
'dp-get-risk-items': (activityId: number) => RiskItem[]
'dp-save-risk-items': (items: RiskItem[]) => void
'dp-get-control-measures': (riskItemId: number) => ControlMeasure[]
'dp-save-control-measures': (measures: ControlMeasure[]) => void
'dp-get-inspection-items': (riskItemId: number) => InspectionItem[]
'dp-save-inspection-items': (items: InspectionItem[]) => void
'dp-export-excel': (type: 'risk' | 'inspection', data: any) => Buffer
'dp-export-pdf': (reportData: any) => Buffer
```

### 3. Store状态设计
```typescript
interface DualPreventionState {
  // 当前企业
  currentCompany: Company | null;
  currentStep: 1 | 2 | 3 | 4 | 5;

  // 数据
  activities: Activity[];
  riskItems: RiskItem[];
  controlMeasures: ControlMeasure[];
  inspectionItems: InspectionItem[];

  // 状态
  isLoading: boolean;
  isGenerating: boolean;
  generationProgress: number;

  // Actions
  loadCompany: (id: number) => Promise<void>;
  saveCompany: (data: Company) => Promise<void>;
  setCurrentStep: (step: number) => void;
  loadActivities: () => Promise<void>;
  generateActivities: () => Promise<void>;
  // ... 其他actions
}
```

## 实现顺序

1. **首先**：数据库迁移 + IPC通道 + Store（基础设施）
2. **然后**：步骤1和步骤2的UI（企业信息 + 作业活动）
3. **接着**：步骤3的核心AI功能（危险源辨识）
4. **最后**：步骤4和步骤5（管控措施 + 排查表 + 导出）

## 参考资源

- PRD文档：`d:\Users\54989\Desktop\PRD\双重预防机制模块_PRD_V2.0.md`
- 现有模块：`src/components/workpermit/`（危险作业许可模块）
- Store示例：`src/store/workPermitStore.ts`
- 数据库初始化：`src/db/init.ts`
- IPC定义：`src/ipc/ipcTypes.ts`和`src/preload/preload.ts`

## 风险与注意事项

1. **AI调用成本**：批量风险辨识可能消耗大量token，需要实现进度显示和取消功能
2. **数据一致性**：确保风险清单与排查表的逻辑一致性
3. **用户体验**：流式输出提升体验，但需要处理解析错误
4. **法规引用准确性**：AI生成的法规依据可能有误，需要明确标注"仅供参考"

## 成功标准

1. 完整5步工作流可正常运行
2. 数据正确持久化到SQLite
3. Excel和PDF导出功能正常
4. 与安全培训模块联动正常
5. UI响应流畅，用户体验良好
