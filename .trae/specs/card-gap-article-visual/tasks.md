# Tasks

- [x] Task 1: 修改虚拟滚动主行样式 — 移除 border-b 分隔线，改为圆角卡片样式
  - [x] SubTask 1.1: 修改第225行主行 div 的 className，移除 `border-b border-border/50`，添加 `mx-2 my-1 rounded-xl bg-bg-card/40 border border-transparent hover:border-border/30 transition-all`
  - [x] SubTask 1.2: 验证主行内的 padding（px-5 py-3）在卡片内仍合理，必要时微调
- [x] Task 2: 修改展开面板样式 — 移除 border-b，融入卡片内部
  - [x] SubTask 2.1: 修改第285行展开面板 div 的 className，移除 `border-b border-border`，改为 `bg-bg-dark/40 rounded-lg mt-2 mx-2 mb-1 animate-in`
- [x] Task 3: TypeScript 编译验证
  - [x] SubTask 3.1: 运行 `npx tsc --noEmit` 确认无类型错误
- [x] Task 4: 功能回归验证
  - [x] SubTask 4.1: 确认条款展开/折叠功能正常
  - [x] SubTask 4.2: 确认状态下拉菜单功能正常（打开、选择、关闭）
  - [x] SubTask 4.3: 确认复选框选择功能正常
  - [x] SubTask 4.4: 确认备注编辑功能正常
  - [x] SubTask 4.5: 确认条款内容编辑功能正常
  - [x] SubTask 4.6: 确认筛选标签切换功能正常
  - [x] SubTask 4.7: 确认批量操作功能正常
  - [x] SubTask 4.8: 确认新增/删除条款功能正常
  - [x] SubTask 4.9: 运行单元测试确认全部通过

# Task Dependencies
- Task 2 依赖 Task 1（展开面板样式需与主行卡片样式协调）
- Task 3 依赖 Task 1 和 Task 2（编译验证需在代码修改后进行）
- Task 4 依赖 Task 3（功能验证需在编译通过后进行）
