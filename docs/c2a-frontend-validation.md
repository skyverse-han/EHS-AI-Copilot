# C2a 前端验证

## 实现范围

- 作业申请列表按选中 ID 读取详情。基本资料只发送已改动的白名单字段与当前 `expectedRevision`。提交审核在保存成功后执行，保存错误显示在当前作业票并保留输入。
- 人工操作按当前状态显示，要求操作人和说明。流转使用后端返回的状态、版本和操作历史。提交后基本资料、人员和证书只读，驳回后恢复编辑。历史分析区域显示已有报告或读取错误。
- 计划时间按本地时刻显示及编辑，证书日期按本地自然日录入。人员页说明资质验证覆盖已保存的计划，并显示后端逐人失败原因。
- 同一作业票共享异步操作锁。选择其他作业票、恢复同一企业和切换企业时，旧请求的完成结果不会更新当前作业票。人员 XLSX 导入成功后读取最新人员和版本，取消保持静默，导入及后续读取失败均提供相应说明。
- 企业风险清单和隐患排查表导出按钮支持未选中条目和空列表。取消保持静默，成功显示保存路径，错误显示失败原因。

## 验证记录

| 命令 | 退出码 | 结果 |
| --- | ---: | --- |
| `npm run test:run -- src/components/workpermit/WorkPermitCenterPanel.test.tsx src/components/risk-control/RiskExcelExport.test.tsx src/store/c1-graph-permit.test.ts` | 0 | 3 个文件、14 个测试通过。覆盖草稿到关闭、只读与驳回编辑、保存失败保留输入、计划和证书本地时间、资质原因、导入取消与失败、导入后版本刷新、换票及企业会话变化、两类风险表的导出反馈。 |
| `npm run typecheck` | 0 | 全库 TypeScript 检查通过。 |

前端测试使用 jsdom 和模拟 Electron IPC。实际 Electron 流程、XLSX 内容及 Windows 打包由整体验收记录提供证据。定向测试输出有 Vite 的 CJS 和 esbuild 配置弃用提示。

## 风险评价历史记录兼容

- 风险评价从 SQLite 读取法规依据时，将历史纯文本显示为一项，解析 JSON 字符串数组，并将空值、空白和空数组显示为无依据。
- 保存风险条目时把新依据数组写成 JSON 文本，把人工调整标志写成 SQLite 整数。LEC 参数调整和人工调级只更新相关字段，保留历史法规依据文本。IPC 明确成功后才更新本地风险数据。

| 命令 | 退出码 | 结果 |
| --- | ---: | --- |
| `npm run test:run -- src/components/risk-control/RiskEvaluation.test.tsx src/components/risk-control/RiskExcelExport.test.tsx src/store/dualPreventionProfile.test.ts` | 0 | 3 个文件、6 项通过。风险评价组件覆盖历史依据渲染、LEC 调整和人工调级。存储测试核对批量和局部写入格式、批量回包解析及写入失败时保留原数据。 |
| `npm run typecheck` | 0 | 全库 TypeScript 检查通过。 |

本轮定向测试使用模拟 IPC，真实 Electron 复验由整体验收记录提供证据。
