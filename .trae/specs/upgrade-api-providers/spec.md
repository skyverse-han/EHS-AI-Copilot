# 升级 API 提供商配置 Spec

## Why
当前设置页的 API 配置仅支持 Anthropic Claude 与 OpenAI GPT 两家国外厂商，且只支持 API Key 一种鉴权方式，无法满足国内用户使用国产大模型（Deepseek、通义千问、智谱 GLM、Kimi、Minimax、小米 MiMo）及 Google Gemini 的需求；同时缺少连通性检测，用户配置后无法判断密钥/Token 是否可用、延迟如何。本次升级补齐国内外主流厂商、Token Plan 鉴权与一键连通性测试（参考 Cici Switch）。

## What Changes
- 扩展 `apiProvider` 联合类型，新增：`gemini`、`deepseek`、`qwen`、`glm`、`kimi`、`minimax`、`mimo`、`custom`（保留现有 `anthropic`、`openai`）。
- 新增 `apiAuthMethod: 'api_key' | 'token_plan'`，支持 API 密钥与 Token Plan（套餐令牌）两种鉴权。Token Plan 优先使用厂商官方的套餐端点（GLM/Kimi/MiMo 均提供官方 Anthropic 兼容"编程套餐"端点），无官方套餐端点的厂商回退为标准端点 + `Authorization: Bearer`（兼容 OneAPI/NewAPI 代理网关，可通过 `apiBaseUrl` 指向代理）。
- 新增 `apiModel`（模型名覆盖）与 `apiBaseUrl`（自定义/代理端点覆盖）字段，`apiBaseUrl` 同时支撑 Token Plan 代理网关与自定义厂商。
- 新增 `apiTokenPlan` 字段保存 Token Plan 令牌，与 `apiKey` 一并纳入 `safeStorage` 加密存储。
- 新增 IPC 通道 `test-api-connection`：在主进程发起一次最小化请求（ping 文本，max_tokens=1），返回 `{ success, latencyMs, statusText, httpStatus, error }`。
- 新增 IPC 通道 `call-api-reasoning`：在主进程统一执行 API 推理调用，规避渲染进程 CORS 限制（Electron `webSecurity` 默认开启、`sandbox: true`）。
- 重构 `ReasoningEngine.reasonWithAPI` 为提供商适配器模式，按 provider 构建请求头/请求体并解析响应，复用同一适配器执行测试与推理。
- 设置页 API Tab 改版：提供商下拉、鉴权方式切换、模型名、Base URL（custom/token_plan 时显示）、凭证输入、"测试连接"按钮 + 延迟/状态展示。

### 提供商默认配置

每个 provider 适配器含两种模式：`apiKeyMode`（API Key 原生端点 + 原生协议）与 `tokenPlanMode`（Token Plan 端点 + 协议）。Token Plan 优先采用厂商官方"编程套餐"端点（GLM/Kimi/MiMo 官方提供 Anthropic 兼容端点）；无官方套餐端点者回退为标准端点 + `Authorization: Bearer`。

| provider | API Key 端点（原生协议） | API Key 默认模型 | Token Plan 端点 | Token Plan 协议 | Token Plan 鉴权头 |
|---|---|---|---|---|---|
| anthropic | `https://api.anthropic.com/v1/messages` | `claude-sonnet-4-20250514` | 同 API Key 端点 | Anthropic Messages | `x-api-key` |
| openai | `https://api.openai.com/v1/chat/completions` | `gpt-4o` | 用户填写（代理） | OpenAI 兼容 | `Authorization: Bearer` |
| gemini | `https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent` | `gemini-1.5-flash` | 用户填写（代理） | OpenAI 兼容 | `Authorization: Bearer` |
| deepseek | `https://api.deepseek.com/v1/chat/completions` | `deepseek-chat` | 用户填写（代理） | OpenAI 兼容 | `Authorization: Bearer` |
| qwen | `https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions` | `qwen-plus` | 同 API Key 端点（套餐为计费模式） | OpenAI 兼容 | `Authorization: Bearer` |
| glm | `https://open.bigmodel.cn/api/paas/v4/chat/completions` | `glm-4.5` | `https://open.bigmodel.cn/api/anthropic` | Anthropic Messages | `x-api-key` |
| kimi | `https://api.moonshot.cn/v1/chat/completions` | `moonshot-v1-8k` | `https://api.moonshot.cn/anthropic` | Anthropic Messages | `x-api-key` |
| minimax | `https://api.minimax.chat/v1/text/chatcompletion_v2` | `MiniMax-Text-01` | 同 API Key 端点（套餐为计费模式） | OpenAI 兼容 | `Authorization: Bearer` |
| mimo | `https://api.xiaomimimo.com/v1/chat/completions` | `MiMo-V2-Flash` | `https://api.xiaomimimo.com/anthropic` | Anthropic Messages | `x-api-key` |
| custom | 用户填写 | 用户填写 | 用户填写 | OpenAI 兼容 | `Authorization: Bearer` |

> 说明：
> - GLM/Kimi/MiMo 的 Token Plan 端点为厂商官方"编程套餐"入口（Anthropic 兼容），可直接在 Claude Code / Cici Switch 类工具中复用同一令牌；本系统在 token_plan 模式下复用 Anthropic Messages 适配器。
> - Qwen/Minimax 的"套餐"为计费模式，端点与 API Key 相同，仅计费方式不同；Token Plan 仍以 `Authorization: Bearer` 调用。
> - OpenAI/Gemini/Deepseek 无官方套餐端点；Token Plan 通过 `apiBaseUrl` 指向第三方代理网关（OneAPI/NewAPI 等），以 `Authorization: Bearer` 调用。

## Impact
- 受影响代码：
  - `src/ipc/ipcTypes.ts` — `AppSettings` 类型扩展、新增 IPC 通道常量与结果类型
  - `src/db/settings.ts` — `DEFAULT_SETTINGS` 扩展、`SENSITIVE_KEYS` 增加 `apiTokenPlan`
  - `src/store/settingsStore.ts` — `AppSettings` 接口与默认值同步
  - `src/preload/preload.ts` — 暴露 `testApiConnection`、`callApiReasoning`
  - `src/main/main.ts` — 注册 `test-api-connection`、`call-api-reasoning` IPC 处理器
  - `src/reasoning/ReasoningEngine.ts` — `reasonWithAPI` 重构为通过 IPC 调用主进程
  - `src/components/SettingsDialog.tsx` — API Tab UI 全面改版（含测试连接按钮与延迟展示）
  - 新增 `src/reasoning/apiProviders.ts` — 提供商适配器注册表（共享于主进程与渲染进程类型）
  - 新增 `src/main/apiClient.ts` — 主进程统一 HTTP 调用入口（Node fetch，无 CORS）

## ADDED Requirements

### Requirement: 多厂商 API 提供商
系统 SHALL 支持以下 API 提供商：Anthropic Claude、OpenAI GPT、Google Gemini、Deepseek、通义千问（Qwen）、智谱 GLM、Kimi（Moonshot）、Minimax、小米 MiMo、自定义（OpenAI 兼容端点）。

#### Scenario: 选择国内厂商
- **WHEN** 用户在设置页 API Tab 的"API 提供商"下拉中选择"智谱 GLM"
- **THEN** 默认 BaseUrl 自动填充为 `https://open.bigmodel.cn/api/paas/v4/chat/completions`，默认模型填充为 `glm-4`

#### Scenario: 自定义端点
- **WHEN** 用户选择"自定义"提供商
- **THEN** BaseUrl 与模型名输入框变为必填且可编辑，鉴权仍支持 API Key 或 Token Plan

### Requirement: 双鉴权方式（API Key / Token Plan）
系统 SHALL 支持两种鉴权方式：`api_key`（厂商原生 API 密钥 + 原生端点/协议）与 `token_plan`（套餐令牌 + 厂商官方套餐端点，无官方端点者回退 Bearer 代理）。

#### Scenario: GLM Token Plan 使用官方套餐端点
- **WHEN** `apiProvider='glm'` 且 `apiAuthMethod='token_plan'` 且未自定义 `apiBaseUrl`
- **THEN** 请求发往 `https://open.bigmodel.cn/api/anthropic`，采用 Anthropic Messages 协议，令牌以 `x-api-key` 头发送
- **AND** 该令牌可与 Claude Code / Cici Switch 复用同一"编程套餐"凭证

#### Scenario: Kimi / MiMo Token Plan
- **WHEN** `apiProvider='kimi'`（或 `'mimo'`）且 `apiAuthMethod='token_plan'`
- **THEN** 请求分别发往 `https://api.moonshot.cn/anthropic`（或 `https://api.xiaomimimo.com/anthropic`），采用 Anthropic Messages 协议，`x-api-key` 鉴权

#### Scenario: 无官方套餐端点的厂商回退
- **WHEN** `apiProvider='openai'`（或 `'gemini'`、`'deepseek'`）且 `apiAuthMethod='token_plan'`
- **THEN** 请求发往用户填写的 `apiBaseUrl`（代理网关），以 `Authorization: Bearer <token>` 鉴权，OpenAI 兼容协议
- **AND** 若 `apiBaseUrl` 为空，UI 提示"该厂商无官方套餐端点，请在 Base URL 填写代理网关地址"

#### Scenario: Qwen / Minimax 套餐走标准端点
- **WHEN** `apiProvider='qwen'`（或 `'minimax'`）且 `apiAuthMethod='token_plan'`
- **THEN** 请求发往与 API Key 相同的标准端点（套餐仅改变计费方式），`Authorization: Bearer` 鉴权

#### Scenario: API Key 模式
- **WHEN** 鉴权方式为"API Key"
- **THEN** 按 provider 原生协议与端点调用：Anthropic 走 Messages 端点（`x-api-key`），Gemini 走 `?key=` 查询参数，GLM/Qwen/Kimi/MiMo/Deepseek/Minimax/OpenAI/Custom 走 OpenAI 兼容 `Authorization: Bearer`

### Requirement: 模型连通性测试
系统 SHALL 在设置页 API Tab 提供"测试连接"按钮，发起一次最小化请求并返回连通状态与延迟。

#### Scenario: 连接成功
- **WHEN** 用户点击"测试连接"且凭证/端点有效
- **THEN** 在 60 秒内返回结果，UI 显示绿色"连接成功"标记与延迟（毫秒）
- **AND** 延迟为发起请求到收到响应头的墙钟差

#### Scenario: 连接失败
- **WHEN** 凭证无效、端点不可达或返回非 2xx
- **THEN** UI 显示红色"连接失败"标记与错误摘要（HTTP 状态码 + 简短原因）

#### Scenario: 测试中状态
- **WHEN** 请求进行中
- **THEN** 按钮禁用并显示"测试中…"，防止重复点击

### Requirement: 凭证加密存储
系统 SHALL 将 `apiKey` 与 `apiTokenPlan` 通过 Electron `safeStorage` 加密后存入数据库，明文不落盘。

#### Scenario: 保存设置
- **WHEN** 用户保存包含 Token Plan 令牌的设置
- **THEN** 令牌以 `enc:` 前缀的 base64 密文写入 `settings` 表

## MODIFIED Requirements

### Requirement: API 推理调用
`ReasoningEngine.reasonWithAPI` SHALL 通过 IPC `call-api-reasoning` 在主进程发起 API 请求，支持全部已注册提供商与两种鉴权方式，并按 provider 适配器解析响应为 `ReasoningResult`。

#### Scenario: 调用国产厂商推理
- **WHEN** `apiProvider='deepseek'` 且 `apiAuthMethod='api_key'`
- **THEN** 主进程向 Deepseek 端点发送 OpenAI 兼容请求，响应经适配器解析为 `ReasoningResult`

#### Scenario: Token Plan 调用
- **WHEN** `apiAuthMethod='token_plan'` 且配置了代理 BaseUrl
- **THEN** 令牌以 `Authorization: Bearer` 发送至代理端点，响应按所选 provider 协议解析
