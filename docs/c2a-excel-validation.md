# C2a Excel 服务验证

日期 2026-11-11，2026-11-12 补充工作簿预检复验。验证在 Windows、Node 24.15.0 上执行，使用临时工作簿与新建的隔离 SQLite 数据库。测试结束后清理临时目录。

## 接口与行为

| 服务接口 | 结果 |
| --- | --- |
| `importPersonnelExcel(companyId, permitId, filePath, assertCurrentRequest?)` | `Promise<{ addedPersonnel, addedCertificates, skippedDuplicates }>` |
| `generatePersonnelExcel(companyId, permitId)` | `Promise<Buffer>`，人员与资质、来源工作表 |
| `generateRiskExcel(companyId)` | `Promise<Buffer>`，风险清单、统计工作表 |
| `generateInspectionExcel(companyId)` | `Promise<Buffer>`，隐患排查表、统计工作表 |

人员导入在读取文件前检查企业、作业票和状态，在写入前复核企业会话版本，并执行调用方提供的同步请求有效性断言。读取九列人员与资质数据，兼容文本自然日和 Excel 日期，向后端传入本地自然日的毫秒值以及原工作表行号。后端按作业票版本校验并在同一事务内写入。人员导出按本地自然日输出日期字符串，工号、电话和证书编号采用文本单元格。

ZIP 解码预检覆盖 ExcelJS 会解析的所有工作表。每张表最多 9 列、1 行表头及 5000 数据行。整份工作簿内的单元格与 ExcelJS 会展开的数据验证和名称范围合计上限为 100,000 个地址。人员导入拒绝合并单元格、自定义名称、打印范围、超出行列边界的引用和非法工作表结构。Excel 自动筛选的内置名称 `_xlnm._FilterDatabase` 支持带工作表名的有效范围。

风险清单与隐患排查表按当前企业读取所有关联数据，查询和统计使用同一数据库读事务。关联条件同时检查来源 ID 和企业 ID，排除跨企业错配记录。风险清单保留数据库中保存的 LEC 和矩阵参数及风险等级，隐患排查表保留检查标准、方式、频率、管控层级和责任岗位。

## 验证结果

| 命令 | 退出码 | 结果 |
| --- | --- | --- |
| `npm run test:run -- src/main/personnelExcel.test.ts src/main/personnelExcel.integration.test.ts src/main/riskExcel.test.ts` | 0 | Asia/Shanghai，3 个文件、21 项通过 |
| 设置 PowerShell `$env:TZ='UTC'` 后运行 `npm run test:run -- src/main/personnelExcel.test.ts src/main/personnelExcel.integration.test.ts` | 0 | UTC，2 个文件、19 项通过 |
| `npm run typecheck` | 0、1 | 18:24 运行通过。18:25 复跑仅当时正在修改的 `WorkPermitCenterPanel.test.tsx` 报类型错误，已转交前端处理 |
| `npm run test:run -- src/main/personnelExcel.test.ts src/main/personnelExcel.integration.test.ts src/main/riskExcel.test.ts` | 0 | 2026-11-12 China Standard Time，3 个文件、35 项通过 |
| 设置 PowerShell `$env:TZ='UTC'` 后运行 `npm run test:run -- src/main/personnelExcel.test.ts src/main/personnelExcel.integration.test.ts` | 0 | 2026-11-12 UTC，2 个文件、33 项通过 |
| `npm run typecheck` | 0 | 2026-11-12 预检修复后复验通过 |

- ExcelJS 重新打开三类工作簿，核对表头、前导零、日期、人员多证及无证行、企业与来源 ID、风险与排查明细、空表和零统计。风险测试使用真实 SQLite，配置中的企业显示名由测试提供。
- 人员 SQLite 用例核对多证合并、重复和导出再导入的幂等、重开数据库后的持久日期、资质通过、一批仅一次人员版本及事件变更。带空行的证书冲突返回原行号，已写入的本批新人员和证书全部回滚。另核对企业边界与正式提交后的导入门禁。
- 工作簿解析用例核对非法日期、错误角色、公式和外部引用、20 MB 文件和 ZIP 解压规模上限、5000 数据行上限，以及异步读文件期间的企业会话版本变更和版本发布前的请求撤销。
- 工作簿预检用小型合成文件核对第 9 列与第 5001 行可读，越界的行、列、列定义和范围在 ExcelJS 加载前被拒绝。还核对非标准路径被 ExcelJS 识别时仍受检查、来源表中两个单元格的合并被拒绝、内置筛选名称可重开、自定义名称和非法 XML 被拒绝，以及导出带来源表的人员工作簿仍可读取。

前导零依赖导入文件保留原始文本。Excel 若已将编号转成数值并移除前导零，原编号无法恢复。历史证书缺少编号或日期时，导出保留空字段，补齐后才能再次导入。Electron 保存对话框、IPC 结果和打包运行由整体 C2a 验收覆盖，本记录的命令直接验证服务和数据库。
