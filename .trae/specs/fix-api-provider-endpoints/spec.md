# 修复 API 厂商端点配置 Spec

## Why

上一版升级（`upgrade-api-providers`）实施后实测发现：MiMo Token Plan 测试连接返回 HTTP 404（openresty）。根因是用户填写的 Base URL `https://token-plan-cn.xiaomimimo.com/v1` 路径错误（正确应为 `/anthropic`），而代码只硬编码了国际版端点 `api.xiaomimimo.com/anthropic`，未提供中国区端点选项，导致国内用户去网上找端点时容易写错。

进一步调研发现，多家被我之前归类为"无官方 token plan"的国内厂商其实**已有**官方 Anthropic 兼容端点，spec 表格需要补全。此外 Base URL 字段对"已有官方端点"的厂商也允许随意编辑，缺少保护性提示，容易让用户误填覆盖默认值。

## What Changes

- **修复 MiMo**：Token Plan 默认端点改为中国区 `https://token-plan-cn.xiaomimimo.com/anthropic`（更适合国内用户），API Key 端点保留国际版 `https://api.xiaomimimo.com/v1/chat/completions`
- **补全 Deepseek**：增加 Token Plan 模式，端点 `https://api.deepseek.com/anthropic`，协议 anthropic，鉴权 x-api-key
- **补全千问**：增加 Token Plan 模式，端点 `https://token-plan.cn-beijing.maas.aliyuncs.com/apps/anthropic`（套餐专属），协议 anthropic，鉴权 x-api-key；API Key 模式不变
- **补全 MiniMax**：增加 Token Plan 模式，端点 `https://api.minimax.io/anthropic`，协议 anthropic，鉴权 x-api-key
- **修正 `requiresUserBaseUrl`**：以上 4 家的 token_plan 模式不再返回 true（已有官方端点）
- **UI 保护性提示**：对"已有官方端点"的厂商+模式组合，Base URL 字段下方显示绿色"已使用官方端点，留空即可"提示；仅当 `requiresUserBaseUrl === true` 时才显示橙色代理网关提示
- **错误提示增强**：HTTP 404 时附加"端点路径可能不正确，请检查 Base URL 或留空使用官方端点"提示
- **数据迁移**：加载设置时，若检测到已知错误端点（如 `*.xiaomimimo.com/v1`、`*.xiaomimimo.com/v1/chat/completions` 配 token_plan），自动清空 `apiBaseUrl` 使其回退到官方默认

## Impact

- Affected specs: `upgrade-api-providers`（厂商端点表更新，向下兼容扩展）
- Affected code:
  - `src/reasoning/apiProviders.ts`（PROVIDER_CONFIGS 4 家厂商 + requiresUserBaseUrl 逻辑）
  - `src/components/SettingsDialog.tsx`（Base URL 字段提示文案 + 404 错误附加提示）
  - `src/reasoning/apiProviders.test.ts`（更新断言：MiMo token_plan 端点、Deepseek/千问/MiniMax 不再 requiresUserBaseUrl）
  - `src/db/settings.ts` 或 `src/store/settingsStore.ts`（加载时校正错误端点）

## ADDED Requirements

### Requirement: 多厂商官方 Token Plan 端点全覆盖

系统 SHALL 为所有具备官方 Anthropic 兼容端点的国内厂商配置 Token Plan 模式默认端点，避免用户手填导致路径错误。

#### Scenario: MiMo Token Plan 默认走中国区端点
- **WHEN** 用户选择"小米 MiMo" + "Token Plan" + 留空 Base URL
- **THEN** 系统使用 `https://token-plan-cn.xiaomimimo.com/anthropic` 作为端点，协议 anthropic，鉴权头 `x-api-key`，默认模型 `MiMo-V2-Flash`

#### Scenario: Deepseek Token Plan 走官方 anthropic 端点
- **WHEN** 用户选择"Deepseek" + "Token Plan" + 留空 Base URL
- **THEN** 系统使用 `https://api.deepseek.com/anthropic` 作为端点，协议 anthropic，鉴权头 `x-api-key`，默认模型 `deepseek-chat`

#### Scenario: 千问 Token Plan 走套餐专属端点
- **WHEN** 用户选择"通义千问" + "Token Plan" + 留空 Base URL
- **THEN** 系统使用 `https://token-plan.cn-beijing.maas.aliyuncs.com/apps/anthropic` 作为端点，协议 anthropic，鉴权头 `x-api-key`，默认模型 `qwen-plus`

#### Scenario: MiniMax Token Plan 走官方 anthropic 端点
- **WHEN** 用户选择"Minimax" + "Token Plan" + 留空 Base URL
- **THEN** 系统使用 `https://api.minimax.io/anthropic` 作为端点，协议 anthropic，鉴权头 `x-api-key`，默认模型 `MiniMax-Text-01`

### Requirement: Base URL 字段保护性提示

系统 SHALL 根据"是否已有官方端点"显示不同的 Base URL 字段提示，避免用户误填覆盖默认值。

#### Scenario: 已有官方端点时显示绿色提示
- **WHEN** 所选厂商+鉴权方式有官方端点（`requiresUserBaseUrl === false`）且 Base URL 为空
- **THEN** 字段下方显示绿色"已使用官方端点，留空即可"提示

#### Scenario: 无官方端点时显示橙色代理网关提示
- **WHEN** `requiresUserBaseUrl === true` 且 Base URL 为空
- **THEN** 字段下方显示橙色"该厂商无官方套餐端点，请在 Base URL 填写代理网关地址"提示（保持原行为）

### Requirement: 错误端点自动校正

系统 SHALL 在加载设置时检测并清空已知的错误 Base URL，使其回退到官方默认端点。

#### Scenario: MiMo token_plan 配合 /v1 路径自动清空
- **WHEN** 加载设置时检测到 `apiProvider === 'mimo'` + `apiAuthMethod === 'token_plan'` + `apiBaseUrl` 匹配 `*.xiaomimimo.com/v1*`
- **THEN** 自动清空 `apiBaseUrl` 并持久化校正后的设置

### Requirement: HTTP 404 增强错误提示

系统 SHALL 在测试连接返回 HTTP 404 时附加端点路径检查建议。

#### Scenario: 404 时显示路径检查提示
- **WHEN** `pingProvider` 返回 `httpStatus === 404`
- **THEN** 错误信息附加"端点路径可能不正确，请检查 Base URL 或留空使用官方端点"后缀

## MODIFIED Requirements

### Requirement: 厂商端点配置表

完整修订后的厂商端点表（仅列 Token Plan 模式，API Key 模式保持不变除特别说明）：

| 厂商 | API Key 端点 | Token Plan 端点 | TP 协议 | TP 鉴权 |
|---|---|---|---|---|
| Anthropic | `api.anthropic.com/v1/messages` | 同 API Key | anthropic | x-api-key |
| OpenAI | `api.openai.com/v1/chat/completions` | — (用户填代理) | openai | bearer |
| Gemini | `generativelanguage.googleapis.com/.../generateContent` | — (用户填代理) | openai | bearer |
| Deepseek | `api.deepseek.com/v1/chat/completions` | **`api.deepseek.com/anthropic`** | anthropic | x-api-key |
| 千问 | `dashscope.aliyuncs.com/compatible-mode/v1/chat/completions` | **`token-plan.cn-beijing.maas.aliyuncs.com/apps/anthropic`** | anthropic | x-api-key |
| 智谱 GLM | `open.bigmodel.cn/api/paas/v4/chat/completions` | `open.bigmodel.cn/api/anthropic` | anthropic | x-api-key |
| Kimi | `api.moonshot.cn/v1/chat/completions` | `api.moonshot.cn/anthropic` | anthropic | x-api-key |
| Minimax | `api.minimax.chat/v1/text/chatcompletion_v2` | **`api.minimax.io/anthropic`** | anthropic | x-api-key |
| 小米 MiMo | `api.xiaomimimo.com/v1/chat/completions` | **`token-plan-cn.xiaomimimo.com/anthropic`** (中国区) | anthropic | x-api-key |
| 自定义 | 用户填 | 用户填 | openai | bearer |

`requiresUserBaseUrl` 返回 true 的场景仅剩：
- `provider === 'custom'`（两种模式）
- `provider in {openai, gemini}` + `authMethod === 'token_plan'`

（Deepseek / 千问 / MiMo / MiniMax / GLM / Kimi 的 token_plan 不再需要用户填 Base URL）
