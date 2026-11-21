# Tasks

- [x] Task 1: 扩展 AppSettings 类型与默认值
  - [x] SubTask 1.1: 在 `src/ipc/ipcTypes.ts` 中扩展 `AppSettings`：`apiProvider` 联合类型新增 `gemini|deepseek|qwen|glm|kimi|minimax|mimo|custom`；新增 `apiAuthMethod: 'api_key'|'token_plan'`、`apiModel: string`、`apiBaseUrl: string`、`apiTokenPlan: string`；新增 IPC 通道常量 `TEST_API_CONNECTION`、`CALL_API_REASONING` 与 `ApiTestResult` 类型。
  - [x] SubTask 1.2: 在 `src/db/settings.ts` 的 `DEFAULT_SETTINGS` 同步新增字段默认值（`apiAuthMethod='api_key'`、`apiModel=''`、`apiBaseUrl=''`、`apiTokenPlan=''`），并将 `apiTokenPlan` 加入 `SENSITIVE_KEYS`。
  - [x] SubTask 1.3: 在 `src/store/settingsStore.ts` 同步 `AppSettings` 接口与 `DEFAULT_SETTINGS`。

- [x] Task 2: 实现提供商适配器注册表（共享模块，双模式）
  - [x] SubTask 2.1: 新建 `src/reasoning/apiProviders.ts`，定义 `ApiProviderId` 联合类型与 `ApiProviderConfig`。每个 config 含 `apiKeyMode` 与 `tokenPlanMode` 两套配置，每套含 `{ baseUrl, defaultModel, protocol: 'anthropic'|'openai'|'gemini', authHeader: 'x-api-key'|'bearer'|'query-key' }`。协议复用三个适配器函数 `buildAnthropicRequest` / `buildOpenAIRequest` / `buildGeminiRequest` 与对应 `parseText`。
  - [x] SubTask 2.2: 实现全部 10 个提供商的双模式配置（端点见 spec.md 表格）：
    - anthropic / glm(token) / kimi(token) / mimo(token) → Anthropic Messages 协议，`x-api-key` 头
    - openai / deepseek / qwen / kimi(api_key) / glm(api_key) / mimo(api_key) / minimax / custom → OpenAI 兼容协议，`Authorization: Bearer`
    - gemini → Gemini 协议，`?key=` 查询参数
    - glm/kimi/mimo 的 tokenPlanMode 端点分别为 `open.bigmodel.cn/api/anthropic`、`api.moonshot.cn/anthropic`、`api.xiaomimimo.com/anthropic`
    - mimo 的 API Key 端点为 `api.xiaomimimo.com/v1/chat/completions`（注意：非 `api.mimo.xiaomi.com`），默认模型 `MiMo-V2-Flash`
    - glm 默认模型 `glm-4.5`；qwen/minimax 的 tokenPlanMode 端点与 apiKeyMode 相同
  - [x] SubTask 2.3: 导出 `getProviderConfig(id)`、`resolveEndpoint(provider, baseUrl, model, authMethod)`（按 authMethod 选取对应模式端点，baseUrl 非空时覆盖）、`PROVIDER_LIST`（含 label，用于 UI 下拉）。

- [x] Task 3: 主进程 API 客户端与 IPC 处理器
  - [x] SubTask 3.1: 新建 `src/main/apiClient.ts`，导出 `pingProvider(settings)` 与 `callReasoning(settings, prompt)`：用 Node 内置 `fetch`（Electron 28 Node 20）发起请求，记录发起→响应头墙钟差为延迟，捕获网络错误与 非 2xx 响应体。
  - [x] SubTask 3.2: 在 `src/main/main.ts` 注册 `test-api-connection` IPC 处理器（用 `wrapIpcHandler` 包装），读取完整 settings（含解密凭证），调用 `pingProvider` 返回 `{ success, latencyMs, statusText, httpStatus, error }`。
  - [x] SubTask 3.3: 在 `src/main/main.ts` 注册 `call-api-reasoning` IPC 处理器，调用 `callReasoning` 并按 provider 适配器解析为 `ReasoningResult`。

- [x] Task 4: Preload 桥接暴露
  - [x] SubTask 4.1: 在 `src/preload/preload.ts` 暴露 `testApiConnection(settings)` 与 `callApiReasoning(settings, prompt)`，分别 invoke 对应通道。

- [x] Task 5: 重构 ReasoningEngine.reasonWithAPI
  - [x] SubTask 5.1: 修改 `src/reasoning/ReasoningEngine.ts` 的 `reasonWithAPI`：改为接收完整 `AppSettings`，通过 `window.electronAPI.callApiReasoning(settings, prompt)` 调用主进程，删除原渲染进程 `fetch` 逻辑（消除 CORS 隐患）。
  - [x] SubTask 5.2: 保留提示词构建与 `ReasoningResult` JSON 解析逻辑，主进程返回纯文本后由渲染进程解析 JSON。

- [x] Task 6: 设置页 API Tab UI 改版
  - [x] SubTask 6.1: 在 `src/components/SettingsDialog.tsx` 重写 API Tab：提供商下拉（10 项，含"自定义"）、鉴权方式单选（API Key / Token Plan）、模型名输入（默认填 provider 默认模型）、Base URL 输入。
  - [x] SubTask 6.2: Base URL 显隐规则：custom（两种鉴权）必填可编辑；token_plan 模式下 openai/gemini/deepseek 等无官方套餐端点的厂商必填可编辑（用于代理网关），glm/kimi/mimo/anthropic/qwen/minimax 显示只读的官方端点（可被用户覆盖）；api_key 模式下非 custom 厂商显示只读默认端点（可覆盖）。
  - [x] SubTask 6.3: 切换 provider 时自动填充默认 baseUrl 与 model（仅当用户未自定义时）；切换鉴权方式时切换凭证输入框标签与字段（`apiKey` ↔ `apiTokenPlan`），并按规则刷新 Base URL 默认值；切换到无官方套餐端点的厂商 + token_plan 时，若 Base URL 为空显示提示"该厂商无官方套餐端点，请在 Base URL 填写代理网关地址"。
  - [x] SubTask 6.4: 新增"测试连接"按钮 + 状态展示区：点击调用 `testApiConnection(localSettings)`，按钮在请求中禁用并显示"测试中…"，结果区显示绿色"✓ 连接成功 · 123ms"或红色"✗ 连接失败 · HTTP 401 · invalid_api_key"。

- [x] Task 7: 验证与测试
  - [x] SubTask 7.1: 运行 `npm run test:run` 确保现有测试不回归；为 `apiProviders.ts` 适配器（buildHeaders/buildBody/parseText）添加单元测试 `src/reasoning/apiProviders.test.ts`。
  - [x] SubTask 7.2: 启动 `npm run dev`，在设置页切换各 provider 验证默认值填充、鉴权方式切换、测试连接按钮的 loading/成功/失败三态展示（可使用任意可用 API Key 或观察失败提示）。

# Task Dependencies
- Task 2 依赖 Task 1（类型定义）
- Task 3 依赖 Task 2（适配器）
- Task 4 依赖 Task 1（IPC 通道常量）
- Task 5 依赖 Task 4（preload 暴露）
- Task 6 依赖 Task 1、Task 4（settings 字段与 testApiConnection）
- Task 7 依赖 Task 1–6 全部完成
- Task 1、Task 2 可与 Task 4 部分并行（均依赖类型但互不依赖彼此实现）
