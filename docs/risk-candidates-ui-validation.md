# 危险源候选与 PDF 入口验证

风险评价页仅在用户选中已确认的作业活动后提供候选生成按钮。按钮旁说明发送范围包括活动名称、类型及当前企业法规库检索到的少量条款片段。候选展示现场核实点和法规原文片段，无引用时明确标注。用户可以忽略建议，也可以完成现场核实、手动填写三个 LEC 参数并采纳。采纳成功后重新读取该活动的风险条目。

风险排查页提供整家企业的 PDF 导出入口，无需选中排查项。用户取消时保持静默，回包提供保存路径后才显示成功。

## 已执行检查

- `npm run typecheck` 通过。
- `npm run test:run -- src/components/risk-control/RiskCandidates.test.tsx src/components/risk-control/RiskEvaluation.test.tsx src/components/risk-control/RiskExcelExport.test.tsx src/store/dualPreventionProfile.test.ts` 通过，4 个文件、13 个测试。
- React 交互覆盖显式生成、草稿活动限制、引文预览、无引文、忽略、空白及越界参数、防连点、失败保留输入、成功刷新。活动切换、跨企业、同企业恢复和卸载后均丢弃旧候选；切换活动后丢弃旧采纳回包和旧列表。
- 导出交互覆盖 PDF 与既有 XLSX 的取消、错误、缺少路径、返回保存路径，以及企业会话变化后丢弃旧提示。既有风险编辑和法规依据格式回归通过。

测试使用模拟的 Electron API 回包。原生保存对话框、实际 PDF 文件和 AI 调用由独立的 Electron 验收覆盖。
