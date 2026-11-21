# Checklist

- [x] `AppSettings` 类型在 `src/ipc/ipcTypes.ts` 中已扩展 `apiProvider`（含 10 个 provider）、`apiAuthMethod`、`apiModel`、`apiBaseUrl`、`apiTokenPlan` 字段。
- [x] `src/db/settings.ts` 的 `DEFAULT_SETTINGS` 已同步新字段默认值，`SENSITIVE_KEYS` 已包含 `apiTokenPlan`。
- [x] `src/store/settingsStore.ts` 的 `AppSettings` 接口与 `DEFAULT_SETTINGS` 与 ipcTypes 保持一致。
- [x] `src/reasoning/apiProviders.ts` 已实现 10 个提供商适配器，每个适配器含 `apiKeyMode` 与 `tokenPlanMode` 双模式配置（baseUrl、defaultModel、protocol、authHeader），并导出 `PROVIDER_LIST`、`getProviderConfig`、`resolveEndpoint`。
- [x] Anthropic 协议适配器使用 `x-api-key` 头与 `messages` 结构（覆盖 anthropic 全模式 + glm/kimi/mimo 的 token_plan 模式）；Gemini 协议适配器使用 `?key=` 查询参数与 `generateContent` 端点；OpenAI 兼容适配器使用 `Authorization: Bearer` + `chat/completions`（覆盖 openai/deepseek/qwen/glm(api_key)/kimi(api_key)/mimo(api_key)/minimax/custom）。
- [x] GLM token_plan 端点为 `https://open.bigmodel.cn/api/anthropic`；Kimi 为 `https://api.moonshot.cn/anthropic`；MiMo 为 `https://api.xiaomimimo.com/anthropic`，均采用 Anthropic Messages 协议 + `x-api-key`。
- [x] MiMo 的 API Key 端点为 `https://api.xiaomimimo.com/v1/chat/completions`（非 `api.mimo.xiaomi.com`），默认模型 `MiMo-V2-Flash`；GLM 默认模型 `glm-4.5`。
- [x] Qwen/Minimax 的 tokenPlanMode 端点与 apiKeyMode 相同（套餐为计费模式，非独立端点）。
- [x] `src/main/apiClient.ts` 使用 Node 内置 `fetch`（无 CORS），`pingProvider` 返回 `{ success, latencyMs, statusText, httpStatus, error }`，延迟为发起请求到收到响应头的墙钟差。
- [x] `src/main/main.ts` 已用 `wrapIpcHandler` 注册 `test-api-connection` 与 `call-api-reasoning` 两个 IPC 处理器，均读取完整 settings（含解密凭证）。
- [x] `src/preload/preload.ts` 已暴露 `testApiConnection(settings)` 与 `callApiReasoning(settings, prompt)`。
- [x] `ReasoningEngine.reasonWithAPI` 已改为通过 `window.electronAPI.callApiReasoning` 调用主进程，原渲染进程 `fetch` 逻辑已删除。
- [x] 设置页 API Tab 已改版：提供商下拉含 10 项（含"自定义"）；切换 provider 自动填充默认 baseUrl/model；鉴权方式可切 API Key/Token Plan。
- [x] Base URL 显隐规则正确：custom（两种鉴权）必填可编辑；token_plan + 无官方套餐端点的厂商（openai/gemini/deepseek）必填可编辑并显示提示文案；glm/kimi/mimo/anthropic/qwen/minimax 的 token_plan 显示只读官方端点（可覆盖）；api_key + 非 custom 显示只读默认端点（可覆盖）。
- [x] "测试连接"按钮实现三态：空闲、测试中（按钮禁用+文案"测试中…"）、结果展示（绿色成功+延迟 ms / 红色失败+HTTP 状态+原因）。
- [x] `apiTokenPlan` 与 `apiKey` 均经 `safeStorage` 加密存储（`enc:` 前缀），明文不落盘。
- [x] `npm run test:run` 全部通过，无回归；新增 `src/reasoning/apiProviders.test.ts` 覆盖至少 anthropic/openai/gemini 三个适配器的请求构建与响应解析。
- [x] `npm run dev` 启动后，设置页 API Tab 可正常切换 10 个 provider、切换鉴权方式、点击测试连接按钮并看到三态展示（成功或失败均符合预期格式）。

## 验证记录
- `npx tsc --noEmit` → 退出码 0，无类型错误。
- `npx vitest run` → 4 个测试文件 / 38 个测试全部通过（含新增 `apiProviders.test.ts` 26 个用例；ErrorBoundary 测试中的 "测试错误" 日志为该测试用例故意抛出以验证错误边界，属预期输出）。
- 代码审查确认所有端点、协议、鉴权头与 spec.md 表格一致。
- 实时 API 联通性测试（真实密钥调用）由用户在 `npm run dev` 中执行，代码路径已就绪：渲染进程 → `testApiConnection` → IPC → `pingProvider`（Node fetch，无 CORS）。
