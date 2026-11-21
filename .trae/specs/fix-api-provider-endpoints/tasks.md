# Tasks

## 第一轮修复（端点配置补全）

- [x] Task 1: 修订 `src/reasoning/apiProviders.ts` 厂商端点配置表
- [x] Task 2: 修订 `src/components/SettingsDialog.tsx` Base URL 字段提示
- [x] Task 3: 实现错误端点自动校正（`src/store/settingsStore.ts`）
- [x] Task 4: 更新单元测试

## 第二轮修复（实测后发现的深层 bug）

- [x] Task 5: 修复 `settingsStore.ts` ordering bug（校正移到 set 之前）
- [x] Task 6: 添加 `sanitizeEndpoint` 请求时校正（/v1 → /anthropic）
- [x] Task 7: 改进 `SettingsDialog.tsx` 提示文案
- [x] Task 8: 新增 7 个 sanitizeEndpoint 测试用例

## 第三轮修复（根因：Anthropic 协议端点路径补全）

- [x] Task 9: 添加 `ensureAnthropicPath` 函数（`src/reasoning/apiProviders.ts`）
  - 根因：厂商提供的 anthropic 兼容 baseUrl（如 `https://open.bigmodel.cn/api/anthropic`）只是 base，实际请求需追加 `/v1/messages` 才是完整端点。原代码直接 POST 到 base URL，导致 404
  - 引用证据：搜索结果明确说"URL 路径精确到 /v1/messages 层级"
  - 实现：anthropic 协议下，URL 不以 `/v1/messages` 结尾时自动追加；Anthropic 官方端点 `https://api.anthropic.com/v1/messages` 已包含完整路径不追加
  - 在 `resolveEndpoint` 中调用（sanitizeEndpoint 之后）

- [x] Task 10: 添加诊断日志（`src/main/apiClient.ts`）
  - 在 `pingProvider` 入口用 electron-log 输出：provider、protocol、authHeader、url、model、credentialLength、credentialPrefix（前 4 字符）、headerKeys、bodyPreview
  - 请求成功/失败时分别输出 INFO/WARN 日志，便于后续排查
  - 不输出明文凭证

- [x] Task 11: 更新单元测试断言
  - 6 个 anthropic 协议端点断言追加 `/v1/messages`（GLM/MiMo/Deepseek/千问/MiniMax/Kimi token_plan）
  - sanitizeEndpoint 测试块 7 个断言更新（含 /v1/messages 补全后的预期值）
  - 新增 2 个测试用例：URL 已包含 /v1/messages 时不追加；OpenAI 协议 /v1/ 结尾不补全

- [x] Task 12: 验证（tsc + vitest 全绿）

## 验证记录
- `npx tsc --noEmit` 经 findstr 过滤 `apiProviders / apiClient` 后无任何匹配错误行
- `npx vitest run src/reasoning/apiProviders.test.ts` → 1 个测试文件 / 39 个测试全部通过（30 原 + 9 新增）
