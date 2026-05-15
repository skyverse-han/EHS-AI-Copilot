# 公司删除功能实现计划

## 背景

当前应用已具备公司创建/切换功能，数据存储在 `basePath/companyFolder` 下。公司删除的后端逻辑已部分实现（`configManager.ts` 中的 `deleteCompany`），但**未删除实际数据文件夹**。UI 层面缺少删除按钮和确认交互。

***

## 步骤 1: 修改 configManager.ts — 删除数据文件夹

**文件**: `src/main/configManager.ts`

修改 `deleteCompany` 函数，在移除配置记录后，使用 `fs.removeSync` 删除公司的 `dataPath` 目录（含所有子文件夹和文件）。

### 实现细节

* 先读取并验证公司存在

* 保存 `dataPath` 用于后续删除

* 更新配置（从 companies 数组移除，处理 activeCompanyId）

* **最后**执行 `fs.removeSync(dataPath)`（配置更新成功后再删除文件，保证原子性）

* 添加 try-catch 包裹文件系统操作，防止文件占用等异常

* 使用 `electron-log` 记录删除操作日志

### 安全约束

* 仅删除配置中记录的公司 `dataPath`，不删除父级目录

* 如果 `fs.removeSync` 失败（文件被占用、权限不足等），不抛出异常，而是 log.error 记录，让上层感知

***

## 步骤 2: 修改 main.ts — 增强 delete-company IPC handler

**文件**: `src/main/main.ts`

当前 IPC handler（第 725-742 行）已存在，需要增加对 `deleteCompany` 可能抛出异常的完善处理，以及增加对文件删除失败的错误返回。

### 实现细节

* 保持现有逻辑不变（configManager 已做 try-catch，此处无需大改）

* 确保错误信息正确传递到前端

***

## 步骤 3: 修改 LeftPanel.tsx — 公司菜单添加删除按钮

**文件**: `src/components/LeftPanel.tsx`

在公司下拉菜单的公司列表项中添加删除按钮（× 图标）。

### 实现细节

* 在 `{companies.map(c => ...)}` 内部，每个公司行右侧添加删除按钮

* 仅当公司不是活跃公司时显示删除按钮（保护当前正在使用的公司）

* 删除按钮使用 SVG × 图标，hover 时变红

* 点击删除按钮时：

  1. 弹出确认对话框（使用 `dialog.showMessageBox` 通过 IPC 调用，或前端 `window.confirm`）
  2. 确认对话框内容："确认删除 \[公司名称] 吗？删除后该公司的所有相关文件将被永久删除，建议在删除前进行数据备份。"
  3. 两个按钮："取消"和"确认删除"

* 确认删除后调用 `deleteCompany(id)`

* 删除完成后给予反馈（成功 toast 或 alert，失败则显示错误信息）

* 实时更新公司列表（`companyStore` 的 `deleteCompany` 已处理状态更新）

### 推荐方案：使用 Electron dialog.showMessageBox

通过 IPC 调用主进程的 `dialog.showMessageBox` 来实现原生确认对话框，体验更佳。

需要：

1. 在 `preload.ts` 中添加 `showMessageBox` 方法
2. 在 `main.ts` 中添加 `show-message-box` IPC handler
3. 在 `LeftPanel.tsx` 中调用

***

## 步骤 4: 修改 companyStore.ts — 增强 deleteCompany 错误处理

**文件**: `src/store/companyStore.ts`

当前的 `deleteCompany`（第 107-126 行）只处理了成功情况。需要添加错误处理和用户反馈。

### 实现细节

* 在 `catch` 块中记录错误并返回错误信息

* 修改函数签名返回 `{ success: boolean; error?: string }` 以便 UI 层反馈

***

## 步骤 5: 测试验证

1. TypeScript 编译检查（`npx tsc --noEmit`）
2. 启动应用验证：

   * 公司下拉菜单中非活跃公司右侧显示 × 按钮

   * 点击 × 按钮弹出确认对话框

   * 确认删除后文件夹被彻底删除

   * 删除活跃公司时按钮不显示（保护机制）

   * 删除后公司列表实时更新

   * 删除失败时有错误提示

***

## 文件变更清单

| 文件                             | 操作 | 说明                                           |
| ------------------------------ | -- | -------------------------------------------- |
| `src/main/configManager.ts`    | 修改 | `deleteCompany` 增加 `fs.removeSync(dataPath)` |
| `src/main/main.ts`             | 修改 | 增加 `show-message-box` IPC handler            |
| `src/preload/preload.ts`       | 修改 | 暴露 `showMessageBox` API                      |
| `src/components/LeftPanel.tsx` | 修改 | 公司列表项添加 × 删除按钮 + 确认对话框                       |
| `src/store/companyStore.ts`    | 修改 | 增强 `deleteCompany` 错误处理                      |

