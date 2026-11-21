# ComplianceVault 验证基线与运行时说明

采样时间：2026-09-23（2026-09-25 恢复时沿用原始输出）。工作区当时已有业务改动；本文件只记录运行结果和本次 runtime/config 变更，不把业务类型错误归入本任务修复范围。

## 变更后可用命令

- `npm run test:run`：使用根目录 `vitest.config.ts`，不会加载 `vite-plugin-electron`。
- `npm run typecheck`：运行 `tsc --noEmit`。
- `npm run build:app`：只构建 Vite renderer/main/preload，不打包发布。
- `npm run build:unpacked`：先构建，再执行 `electron-builder --dir --publish never`，输出未压缩应用目录。
- `npm run test:e2e`：Playwright Electron smoke 入口；`scripts/e2e-entry.cjs` 先调用 `app.setPath('userData', COMPLIANCE_VAULT_TEST_USER_DATA)` 并验证 `app.getPath('userData')`，再加载 `dist/main.js`。runner 还校验 Electron 内的 userData 和 `COMPLIANCE_VAULT_TEST_MODE=1`，始终使用系统临时目录。本次未启动项目入口。
- `npm run runtime:native`：只启动独立 Electron native smoke 脚本，使用临时 userData，执行完自动删除目录；不加载项目 `dist/main.js`。
- `npm run rebuild:native`：在具备 Visual Studio C++ Build Tools 的机器上重建 `better-sqlite3` 的 Electron ABI。

## 原始基线

| 命令 | 结果 | 证据 |
| --- | --- | --- |
| `npm run test:run` | 退出码 0；5 个 test files、73 个 tests 通过 | ErrorBoundary 测试会输出预期的“测试错误”日志，不影响通过 |
| `npx tsc --noEmit` | 退出码 1 | `src/prompts/dual-prevention/index.ts` 的 `buildStep1Prompt` 至 `buildStep5Prompt` 未定义；`src/renderer/utils/parsers/article-identifier.ts`、`base-parser.ts`、`metadata-extractor.ts` 的 `isolatedModules`/type re-export 错误 |
| `npx vite build` | 退出码 1 | `src/renderer/utils/parsers/types.ts` 未导出 `ParseResult`、`ParseProgress`、`ExtractedMetadata`，由 parser 文件导入时触发 Rollup error |

## Runtime 与依赖选择

2026-09-25 查询结果固定为：Electron `44.4.5`、electron-builder `26.15.3`、better-sqlite3 `13.0.3`、Zod `4.6.5`、TypeScript `5.9.3`、`@types/node` `24.13.6`、`@electron/rebuild` `4.2.0`。React 18、Vite 5 等无关依赖保持原有范围。

Electron 官方支持策略是最新三个稳定 major；官方 schedule 当前稳定线为 42/43/44，Electron 44 的计划 EOL 为 2027-03-02：

- https://www.electronjs.org/docs/latest/tutorial/electron-timelines
- https://releases.electronjs.org/schedule
- https://www.npmjs.com/package/electron
- https://www.npmjs.com/package/electron-builder
- https://www.npmjs.com/package/better-sqlite3

`ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/ npx electron --version` 输出 `v44.4.5`。宿主 Node 24.15.0 使用 `better-sqlite3` 的 `:memory:` 数据库执行 `select 1` 成功（modules `137`）；Electron runtime 验证使用独立 `scripts/electron-runtime-smoke.cjs`、`scripts/run-runtime-smoke.mjs`、显式临时 `--user-data-dir` 和真实 `app.whenReady()`，不加载项目入口，输出 Electron `44.4.5`、Node `24.21.0`、modules `149`，在 `:memory:` 数据库中执行 `select 1` 成功。曾有一次不带 `ELECTRON_RUN_AS_NODE` 的 `electron -e` 探测将脚本文本解释为应用路径并退出；该命令未使用项目入口或项目 userData，后续不再使用。强制 `npm run rebuild:native` 在本机退出码 1，原因是 node-gyp 找不到 Visual Studio；发布机仍应保留 rebuild 命令作为 native ABI 兜底。

## 打包资源路径

`src/main/modelService.ts` packaged 分支读取 `path.join(process.resourcesPath, 'models')`。`electron-builder.yml` 使用 `extraResources` 将根目录 `models` 复制到 `resources/models`，与该读取路径一致；模型不会仅放入 app.asar 内导致运行时找不到。

## 待业务 owner 处理

typecheck 与 renderer build 的 parser/prompt 错误属于现有业务文件，已记录在原始基线中；本任务不越界修改这些文件。

## 2026-09-29 窄扩展验证

本次仅修正 prompt index 的本地绑定、parser 的 type-only import/export，并将测试 setup 改为在 jsdom 与 Node 环境都通过 `globalThis` 安装 mock。E2E 入口改为 `scripts/e2e-entry.cjs`：先设置并核验 `COMPLIANCE_VAULT_TEST_USER_DATA`，再加载项目 main；runner 统一传入 `COMPLIANCE_VAULT_TEST_MODE=1`，并在 Electron 内再次核验 userData。

- `npm run test:run`：退出码 1；7 个 test files、79 个 tests 中 78 通过。`src/db/dataFoundation.integration.test.ts` 的持久化搜索断言收到 `2`、期望 `3`（第 112 行），属于 DB worker 的现有测试/实现差异。
- `npm run typecheck`：退出码 1；parser/prompt 错误已清零。剩余错误集中在 `src/db/dataFoundation.integration.test.ts`、`src/domain/compliance.test.ts` 未引入 Vitest globals，以及 `src/main/ipcWrapper.ts` 的 response `code` 类型、`src/main/main.ts` 引用 `vaultSync.ts` 未导出的 `flushVaultSync`/`cancelVaultSync`，分别交 DB/domain/main owner。
- `npm run build:app`：renderer 阶段通过；main 阶段在 `src/main/main.ts` 因 `vaultSync.ts` 未导出 `flushVaultSync`/`cancelVaultSync` 失败。parser 相关的 Rollup 未导出错误已消失。
- `node --check scripts/e2e-entry.cjs` 与 `node --check scripts/e2e-smoke.mjs`：脚本语法通过；因 `build:app` 仍被 main owner 错误阻塞，本次未启动项目 E2E 入口。
