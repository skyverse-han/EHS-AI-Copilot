import { describe, it, expect } from 'vitest';
import { AppSettings, ApiProviderId } from '../ipc/ipcTypes';
import {
  resolveEndpoint,
  requiresUserBaseUrl,
  buildRequest,
  parseResponseText,
  ResolvedEndpoint,
} from './apiProviders';

// 构建最小可用的 AppSettings 对象，便于在测试中按需覆盖字段
function makeSettings(overrides: Partial<AppSettings> = {}): AppSettings {
  return {
    vaultPath: '',
    apiKey: '',
    apiTokenPlan: '',
    apiProvider: 'anthropic',
    apiAuthMethod: 'api_key',
    apiModel: '',
    apiBaseUrl: '',
    apiEnabled: false,
    autoReasoning: false,
    confidenceThreshold: 50,
    modelPath: '',
    ...overrides,
  };
}

describe('resolveEndpoint 端点解析', () => {
  it('GLM token_plan 模式应解析为 anthropic 协议端点并使用 x-api-key 与 apiTokenPlan 凭证', () => {
    const resolved = resolveEndpoint(
      makeSettings({
        apiProvider: 'glm',
        apiAuthMethod: 'token_plan',
        apiTokenPlan: 'tp-abc',
      })
    );
    expect(resolved.url).toBe('https://open.bigmodel.cn/api/anthropic/v1/messages');
    expect(resolved.protocol).toBe('anthropic');
    expect(resolved.authHeader).toBe('x-api-key');
    expect(resolved.credential).toBe('tp-abc');
  });

  it('GLM api_key 模式应解析为 openai 协议端点并使用 bearer 与 apiKey 凭证', () => {
    const resolved = resolveEndpoint(
      makeSettings({
        apiProvider: 'glm',
        apiAuthMethod: 'api_key',
        apiKey: 'sk-xyz',
      })
    );
    expect(resolved.url).toBe('https://open.bigmodel.cn/api/paas/v4/chat/completions');
    expect(resolved.protocol).toBe('openai');
    expect(resolved.authHeader).toBe('bearer');
    expect(resolved.credential).toBe('sk-xyz');
  });

  it('MiMo api_key 模式应解析为小米官方端点', () => {
    const resolved = resolveEndpoint(
      makeSettings({ apiProvider: 'mimo', apiAuthMethod: 'api_key', apiKey: 'k' })
    );
    expect(resolved.url).toBe('https://api.xiaomimimo.com/v1/chat/completions');
  });

  it('MiMo token_plan 模式应解析为小米 token-plan anthropic 端点', () => {
    const resolved = resolveEndpoint(
      makeSettings({
        apiProvider: 'mimo',
        apiAuthMethod: 'token_plan',
        apiTokenPlan: 'tok_xxx',
        apiModel: '',
        apiBaseUrl: '',
      })
    );
    expect(resolved.url).toBe('https://token-plan-cn.xiaomimimo.com/anthropic/v1/messages');
    expect(resolved.protocol).toBe('anthropic');
    expect(resolved.authHeader).toBe('x-api-key');
  });

  it('Deepseek token_plan 模式应解析为官方 anthropic 端点', () => {
    const resolved = resolveEndpoint(
      makeSettings({
        apiProvider: 'deepseek',
        apiAuthMethod: 'token_plan',
        apiTokenPlan: 'tok_xxx',
        apiModel: '',
        apiBaseUrl: '',
      })
    );
    expect(resolved.url).toBe('https://api.deepseek.com/anthropic/v1/messages');
    expect(resolved.protocol).toBe('anthropic');
    expect(resolved.authHeader).toBe('x-api-key');
  });

  it('千问 token_plan 模式应解析为阿里云 token-plan anthropic 端点', () => {
    const resolved = resolveEndpoint(
      makeSettings({
        apiProvider: 'qwen',
        apiAuthMethod: 'token_plan',
        apiTokenPlan: 'tok_xxx',
        apiModel: '',
        apiBaseUrl: '',
      })
    );
    expect(resolved.url).toBe('https://token-plan.cn-beijing.maas.aliyuncs.com/apps/anthropic/v1/messages');
    expect(resolved.protocol).toBe('anthropic');
    expect(resolved.authHeader).toBe('x-api-key');
  });

  it('MiniMax token_plan 模式应解析为官方 anthropic 端点', () => {
    const resolved = resolveEndpoint(
      makeSettings({
        apiProvider: 'minimax',
        apiAuthMethod: 'token_plan',
        apiTokenPlan: 'tok_xxx',
        apiModel: '',
        apiBaseUrl: '',
      })
    );
    expect(resolved.url).toBe('https://api.minimax.io/anthropic/v1/messages');
    expect(resolved.protocol).toBe('anthropic');
    expect(resolved.authHeader).toBe('x-api-key');
  });

  it('Kimi token_plan 模式应解析为 moonshot anthropic 端点', () => {
    const resolved = resolveEndpoint(
      makeSettings({
        apiProvider: 'kimi',
        apiAuthMethod: 'token_plan',
        apiTokenPlan: 'tp',
      })
    );
    expect(resolved.url).toBe('https://api.moonshot.cn/anthropic/v1/messages');
  });

  it('Gemini api_key 模式应替换 {model} 占位符并在 URL 中附加 key 查询参数', () => {
    const resolved = resolveEndpoint(
      makeSettings({
        apiProvider: 'gemini',
        apiAuthMethod: 'api_key',
        apiKey: 'secretkey',
        apiModel: 'gemini-1.5-flash',
      })
    );
    expect(resolved.url).toContain('models/gemini-1.5-flash:generateContent');
    expect(resolved.url).toContain('key=secretkey');
    expect(resolved.authHeader).toBe('query-key');
  });

  it('apiBaseUrl 覆盖应优先于服务商默认 baseUrl', () => {
    const resolved = resolveEndpoint(
      makeSettings({
        apiProvider: 'glm',
        apiAuthMethod: 'api_key',
        apiKey: 'k',
        apiBaseUrl: 'https://proxy.example.com/v1',
      })
    );
    expect(resolved.url).toBe('https://proxy.example.com/v1');
  });

  it('apiModel 覆盖应优先于服务商默认模型', () => {
    const resolved = resolveEndpoint(
      makeSettings({
        apiProvider: 'glm',
        apiAuthMethod: 'api_key',
        apiKey: 'k',
        apiModel: 'glm-4-plus',
      })
    );
    expect(resolved.model).toBe('glm-4-plus');
  });
});

describe('requiresUserBaseUrl 是否需要用户填写 Base URL', () => {
  const trueCases: Array<[ApiProviderId, 'api_key' | 'token_plan']> = [
    ['custom', 'api_key'],
    ['custom', 'token_plan'],
    ['openai', 'token_plan'],
    ['gemini', 'token_plan'],
  ];
  const falseCases: Array<[ApiProviderId, 'api_key' | 'token_plan']> = [
    ['glm', 'token_plan'],
    ['kimi', 'token_plan'],
    ['mimo', 'token_plan'],
    ['qwen', 'token_plan'],
    ['minimax', 'token_plan'],
    ['deepseek', 'token_plan'],
    ['anthropic', 'api_key'],
    ['openai', 'api_key'],
  ];

  for (const [provider, method] of trueCases) {
    it(`${provider} ${method} 应返回 true`, () => {
      expect(requiresUserBaseUrl(provider, method)).toBe(true);
    });
  }

  for (const [provider, method] of falseCases) {
    it(`${provider} ${method} 应返回 false`, () => {
      expect(requiresUserBaseUrl(provider, method)).toBe(false);
    });
  }
});

describe('buildRequest 请求构建', () => {
  it('anthropic 协议 + x-api-key 应在请求头中包含 x-api-key 与 anthropic-version，请求体含 messages', () => {
    const resolved: ResolvedEndpoint = {
      url: 'https://open.bigmodel.cn/api/anthropic',
      model: 'glm-4.5',
      protocol: 'anthropic',
      authHeader: 'x-api-key',
      credential: 'tp-abc',
      providerId: 'glm',
    };
    const { headers, body } = buildRequest(resolved, '你好', 1024);
    expect(headers['x-api-key']).toBe('tp-abc');
    expect(headers['anthropic-version']).toBe('2023-06-01');
    expect(headers['Content-Type']).toBe('application/json');

    const parsed = JSON.parse(body);
    expect(parsed.model).toBe('glm-4.5');
    expect(parsed.max_tokens).toBe(1024);
    expect(parsed.messages).toEqual([{ role: 'user', content: '你好' }]);
  });

  it('openai 协议应在请求头中包含 Authorization: Bearer，请求体含 model 与 messages', () => {
    const resolved: ResolvedEndpoint = {
      url: 'https://api.openai.com/v1/chat/completions',
      model: 'gpt-4o',
      protocol: 'openai',
      authHeader: 'bearer',
      credential: 'sk-test',
      providerId: 'openai',
    };
    const { headers, body } = buildRequest(resolved, 'hello', 512);
    expect(headers['Authorization']).toBe('Bearer sk-test');
    expect(headers['Content-Type']).toBe('application/json');

    const parsed = JSON.parse(body);
    expect(parsed.model).toBe('gpt-4o');
    expect(parsed.max_tokens).toBe(512);
    expect(parsed.messages).toEqual([{ role: 'user', content: 'hello' }]);
  });

  it('gemini 协议不应包含鉴权头，请求体应使用 contents/parts 结构与 generationConfig', () => {
    const resolved: ResolvedEndpoint = {
      url: 'https://generativelanguage.googleapis.com/v1beta/models/gemini-1.5-flash:generateContent?key=secretkey',
      model: 'gemini-1.5-flash',
      protocol: 'gemini',
      authHeader: 'query-key',
      credential: 'secretkey',
      providerId: 'gemini',
    };
    const { headers, body } = buildRequest(resolved, 'hi', 256);
    expect(headers['Authorization']).toBeUndefined();
    expect(headers['x-api-key']).toBeUndefined();
    expect(headers['Content-Type']).toBe('application/json');

    const parsed = JSON.parse(body);
    expect(parsed.contents[0].parts[0].text).toBe('hi');
    expect(parsed.generationConfig.maxOutputTokens).toBe(256);
  });
});

describe('parseResponseText 响应解析', () => {
  it('anthropic 协议应从 content[0].text 提取文本', () => {
    expect(parseResponseText('anthropic', { content: [{ text: 'A' }] })).toBe('A');
  });

  it('openai 协议应从 choices[0].message.content 提取文本', () => {
    expect(
      parseResponseText('openai', { choices: [{ message: { content: 'B' } }] })
    ).toBe('B');
  });

  it('gemini 协议应从 candidates[0].content.parts[0].text 提取文本', () => {
    expect(
      parseResponseText('gemini', {
        candidates: [{ content: { parts: [{ text: 'C' }] } }],
      })
    ).toBe('C');
  });

  it('字段缺失时应返回空字符串', () => {
    expect(parseResponseText('anthropic', {})).toBe('');
    expect(parseResponseText('openai', {})).toBe('');
    expect(parseResponseText('gemini', {})).toBe('');
    expect(parseResponseText('anthropic', null)).toBe('');
  });
});

describe('sanitizeEndpoint + ensureAnthropicPath 端点校正（通过 resolveEndpoint 间接测试）', () => {
  it('MiMo token_plan 模式下 /v1 结尾的 URL 应自动重写为 /anthropic 并补全 /v1/messages', () => {
    const result = resolveEndpoint({
      apiProvider: 'mimo',
      apiAuthMethod: 'token_plan',
      apiTokenPlan: 'tok_xxx',
      apiModel: 'mimo-v2.5-pro',
      apiBaseUrl: 'https://token-plan-cn.xiaomimimo.com/v1',
    } as any);
    expect(result.url).toBe('https://token-plan-cn.xiaomimimo.com/anthropic/v1/messages');
    expect(result.protocol).toBe('anthropic');
  });

  it('MiMo token_plan 模式下 /v1/ 结尾（带斜杠）的 URL 也应自动重写并补全', () => {
    const result = resolveEndpoint({
      apiProvider: 'mimo',
      apiAuthMethod: 'token_plan',
      apiTokenPlan: 'tok_xxx',
      apiModel: '',
      apiBaseUrl: 'https://token-plan-cn.xiaomimimo.com/v1/',
    } as any);
    expect(result.url).toBe('https://token-plan-cn.xiaomimimo.com/anthropic/v1/messages');
  });

  it('Deepseek token_plan 模式下 /v1/chat/completions 结尾的 URL 应重写为 /anthropic 并补全 /v1/messages', () => {
    const result = resolveEndpoint({
      apiProvider: 'deepseek',
      apiAuthMethod: 'token_plan',
      apiTokenPlan: 'tok_xxx',
      apiModel: '',
      apiBaseUrl: 'https://api.deepseek.com/v1/chat/completions',
    } as any);
    expect(result.url).toBe('https://api.deepseek.com/anthropic/v1/messages');
  });

  it('Kimi token_plan 模式下 /v1 结尾的 URL 应重写为 /anthropic 并补全 /v1/messages', () => {
    const result = resolveEndpoint({
      apiProvider: 'kimi',
      apiAuthMethod: 'token_plan',
      apiTokenPlan: 'tok_xxx',
      apiModel: '',
      apiBaseUrl: 'https://api.moonshot.cn/v1',
    } as any);
    expect(result.url).toBe('https://api.moonshot.cn/anthropic/v1/messages');
  });

  it('URL 已包含 /anthropic 时 sanitize 不重写，但 ensureAnthropicPath 仍补全 /v1/messages', () => {
    const result = resolveEndpoint({
      apiProvider: 'mimo',
      apiAuthMethod: 'token_plan',
      apiTokenPlan: 'tok_xxx',
      apiModel: '',
      apiBaseUrl: 'https://token-plan-cn.xiaomimimo.com/anthropic',
    } as any);
    expect(result.url).toBe('https://token-plan-cn.xiaomimimo.com/anthropic/v1/messages');
  });

  it('URL 已包含 /messages 时不重写不补全（Anthropic 原生端点）', () => {
    const result = resolveEndpoint({
      apiProvider: 'anthropic',
      apiAuthMethod: 'api_key',
      apiKey: 'sk-xxx',
      apiModel: '',
      apiBaseUrl: 'https://api.anthropic.com/v1/messages',
    } as any);
    expect(result.url).toBe('https://api.anthropic.com/v1/messages');
  });

  it('URL 已包含 /v1/messages 时不再追加', () => {
    const result = resolveEndpoint({
      apiProvider: 'glm',
      apiAuthMethod: 'token_plan',
      apiTokenPlan: 'tok_xxx',
      apiModel: '',
      apiBaseUrl: 'https://open.bigmodel.cn/api/anthropic/v1/messages',
    } as any);
    expect(result.url).toBe('https://open.bigmodel.cn/api/anthropic/v1/messages');
  });

  it('OpenAI 协议下 /v1 结尾的 URL 不重写不补全（openai 协议不校正）', () => {
    const result = resolveEndpoint({
      apiProvider: 'custom',
      apiAuthMethod: 'api_key',
      apiKey: 'sk-xxx',
      apiModel: 'gpt-4o',
      apiBaseUrl: 'https://my-proxy.example.com/v1',
    } as any);
    expect(result.url).toBe('https://my-proxy.example.com/v1');
    expect(result.protocol).toBe('openai');
  });

  it('OpenAI 协议下 /v1/ 结尾（带斜杠）的 URL 也不重写不补全', () => {
    const result = resolveEndpoint({
      apiProvider: 'custom',
      apiAuthMethod: 'api_key',
      apiKey: 'sk-xxx',
      apiModel: 'gpt-4o',
      apiBaseUrl: 'https://my-proxy.example.com/v1/',
    } as any);
    expect(result.url).toBe('https://my-proxy.example.com/v1/');
    expect(result.protocol).toBe('openai');
  });
});
