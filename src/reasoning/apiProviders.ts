import { ApiProviderId, AppSettings } from '../ipc/ipcTypes';

// API 协议类型
export type ApiProtocol = 'anthropic' | 'openai' | 'gemini';

// 鉴权头类型
export type AuthHeader = 'x-api-key' | 'bearer' | 'query-key';

// 单一模式（API Key 或 Token Plan）的配置
export interface ProviderModeConfig {
  baseUrl: string;          // 空字符串 = 用户必须填写（custom / 代理）
  defaultModel: string;     // 空字符串 = 用户必须填写（custom）
  protocol: ApiProtocol;
  authHeader: AuthHeader;
}

// 服务商完整配置
export interface ApiProviderConfig {
  id: ApiProviderId;
  label: string;            // 下拉框中文显示标签
  apiKeyMode: ProviderModeConfig;
  tokenPlanMode: ProviderModeConfig;
}

// 服务商配置注册表
export const PROVIDER_CONFIGS: Record<ApiProviderId, ApiProviderConfig> = {
  anthropic: {
    id: 'anthropic',
    label: 'Anthropic Claude',
    apiKeyMode: {
      baseUrl: 'https://api.anthropic.com/v1/messages',
      defaultModel: 'claude-sonnet-4-20250514',
      protocol: 'anthropic',
      authHeader: 'x-api-key',
    },
    tokenPlanMode: {
      baseUrl: 'https://api.anthropic.com/v1/messages',
      defaultModel: 'claude-sonnet-4-20250514',
      protocol: 'anthropic',
      authHeader: 'x-api-key',
    },
  },
  openai: {
    id: 'openai',
    label: 'OpenAI GPT',
    apiKeyMode: {
      baseUrl: 'https://api.openai.com/v1/chat/completions',
      defaultModel: 'gpt-4o',
      protocol: 'openai',
      authHeader: 'bearer',
    },
    tokenPlanMode: {
      baseUrl: '',
      defaultModel: 'gpt-4o',
      protocol: 'openai',
      authHeader: 'bearer',
    },
  },
  gemini: {
    id: 'gemini',
    label: 'Google Gemini',
    apiKeyMode: {
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent',
      defaultModel: 'gemini-1.5-flash',
      protocol: 'gemini',
      authHeader: 'query-key',
    },
    tokenPlanMode: {
      baseUrl: '',
      defaultModel: 'gemini-1.5-flash',
      protocol: 'openai',
      authHeader: 'bearer',
    },
  },
  deepseek: {
    id: 'deepseek',
    label: 'Deepseek 深度求索',
    apiKeyMode: {
      baseUrl: 'https://api.deepseek.com/v1/chat/completions',
      defaultModel: 'deepseek-chat',
      protocol: 'openai',
      authHeader: 'bearer',
    },
    tokenPlanMode: {
      baseUrl: 'https://api.deepseek.com/anthropic',
      defaultModel: 'deepseek-chat',
      protocol: 'anthropic',
      authHeader: 'x-api-key',
    },
  },
  qwen: {
    id: 'qwen',
    label: '通义千问 Qwen',
    apiKeyMode: {
      baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions',
      defaultModel: 'qwen-plus',
      protocol: 'openai',
      authHeader: 'bearer',
    },
    tokenPlanMode: {
      baseUrl: 'https://token-plan.cn-beijing.maas.aliyuncs.com/apps/anthropic',
      defaultModel: 'qwen-plus',
      protocol: 'anthropic',
      authHeader: 'x-api-key',
    },
  },
  glm: {
    id: 'glm',
    label: '智谱 GLM',
    apiKeyMode: {
      baseUrl: 'https://open.bigmodel.cn/api/paas/v4/chat/completions',
      defaultModel: 'glm-4.5',
      protocol: 'openai',
      authHeader: 'bearer',
    },
    tokenPlanMode: {
      baseUrl: 'https://open.bigmodel.cn/api/anthropic',
      defaultModel: 'glm-4.5',
      protocol: 'anthropic',
      authHeader: 'x-api-key',
    },
  },
  kimi: {
    id: 'kimi',
    label: 'Kimi (Moonshot)',
    apiKeyMode: {
      baseUrl: 'https://api.moonshot.cn/v1/chat/completions',
      defaultModel: 'moonshot-v1-8k',
      protocol: 'openai',
      authHeader: 'bearer',
    },
    tokenPlanMode: {
      baseUrl: 'https://api.moonshot.cn/anthropic',
      defaultModel: 'moonshot-v1-8k',
      protocol: 'anthropic',
      authHeader: 'x-api-key',
    },
  },
  minimax: {
    id: 'minimax',
    label: 'Minimax',
    apiKeyMode: {
      baseUrl: 'https://api.minimax.chat/v1/text/chatcompletion_v2',
      defaultModel: 'MiniMax-Text-01',
      protocol: 'openai',
      authHeader: 'bearer',
    },
    tokenPlanMode: {
      baseUrl: 'https://api.minimax.io/anthropic',
      defaultModel: 'MiniMax-Text-01',
      protocol: 'anthropic',
      authHeader: 'x-api-key',
    },
  },
  mimo: {
    id: 'mimo',
    label: '小米 MiMo',
    apiKeyMode: {
      baseUrl: 'https://api.xiaomimimo.com/v1/chat/completions',
      defaultModel: 'MiMo-V2-Flash',
      protocol: 'openai',
      authHeader: 'bearer',
    },
    tokenPlanMode: {
      baseUrl: 'https://token-plan-cn.xiaomimimo.com/anthropic',
      defaultModel: 'MiMo-V2-Flash',
      protocol: 'anthropic',
      authHeader: 'x-api-key',
    },
  },
  custom: {
    id: 'custom',
    label: '自定义',
    apiKeyMode: {
      baseUrl: '',
      defaultModel: '',
      protocol: 'openai',
      authHeader: 'bearer',
    },
    tokenPlanMode: {
      baseUrl: '',
      defaultModel: '',
      protocol: 'openai',
      authHeader: 'bearer',
    },
  },
};

// 数组形式，用于 UI 下拉框（按上述顺序）
export const PROVIDER_LIST: ApiProviderConfig[] = [
  PROVIDER_CONFIGS.anthropic,
  PROVIDER_CONFIGS.openai,
  PROVIDER_CONFIGS.gemini,
  PROVIDER_CONFIGS.deepseek,
  PROVIDER_CONFIGS.qwen,
  PROVIDER_CONFIGS.glm,
  PROVIDER_CONFIGS.kimi,
  PROVIDER_CONFIGS.minimax,
  PROVIDER_CONFIGS.mimo,
  PROVIDER_CONFIGS.custom,
];

// 根据 ID 获取服务商配置
export function getProviderConfig(id: ApiProviderId): ApiProviderConfig {
  return PROVIDER_CONFIGS[id];
}

// 根据鉴权方式选择当前生效的模式配置
export function getActiveMode(
  config: ApiProviderConfig,
  authMethod: 'api_key' | 'token_plan'
): ProviderModeConfig {
  return authMethod === 'token_plan' ? config.tokenPlanMode : config.apiKeyMode;
}

// 解析后的端点信息
export interface ResolvedEndpoint {
  url: string;
  model: string;
  protocol: ApiProtocol;
  authHeader: AuthHeader;
  credential: string;
  providerId: ApiProviderId;
}

// 请求时端点校正：当 anthropic 协议下 URL 是 OpenAI 兼容路径（/v1、/v1/chat/completions）时，
// 自动重写为 /anthropic 端点。这能容错用户根据官方文档误填的 /v1 路径。
// 例如 https://token-plan-cn.xiaomimimo.com/v1 → https://token-plan-cn.xiaomimimo.com/anthropic
function sanitizeEndpoint(url: string, protocol: ApiProtocol): string {
  // 仅对 anthropic 协议做校正（openai/gemini 协议不校正）
  if (protocol !== 'anthropic') {
    return url;
  }
  // 如果 URL 已包含 /anthropic 或 /messages，无需校正
  if (url.includes('/anthropic') || url.includes('/messages')) {
    return url;
  }
  // /v1/chat/completions 结尾 → /anthropic （OpenAI 完整路径误填为 Anthropic 协议）
  if (url.endsWith('/v1/chat/completions')) {
    return url.replace(/\/v1\/chat\/completions$/, '/anthropic');
  }
  // /v1 或 /v1/ 结尾 → /anthropic （OpenAI base 路径误填为 Anthropic 协议）
  if (/\/v1\/?$/.test(url)) {
    return url.replace(/\/v1\/?$/, '/anthropic');
  }
  return url;
}

// Anthropic 协议端点路径补全：厂商提供的 anthropic 兼容 baseUrl 通常只是 base（如
// https://open.bigmodel.cn/api/anthropic），实际请求需追加 /v1/messages 才是完整端点。
// Anthropic 官方端点 https://api.anthropic.com/v1/messages 已包含完整路径，不追加。
// 参考：MiMo/GLM/Kimi 等厂商文档要求 URL 路径精确到 /v1/messages 层级。
function ensureAnthropicPath(url: string, protocol: ApiProtocol): string {
  // 仅对 anthropic 协议做路径补全
  if (protocol !== 'anthropic') {
    return url;
  }
  // 已以 /v1/messages 结尾，无需追加
  if (url.endsWith('/v1/messages')) {
    return url;
  }
  // 移除末尾斜杠后追加 /v1/messages
  const trimmed = url.replace(/\/+$/, '');
  return `${trimmed}/v1/messages`;
}

// 根据设置对象解析最终的端点 URL、模型和凭证
export function resolveEndpoint(settings: AppSettings): ResolvedEndpoint {
  const config = getProviderConfig(settings.apiProvider);
  const mode = getActiveMode(config, settings.apiAuthMethod);

  // apiBaseUrl 覆盖默认值
  const baseUrl = settings.apiBaseUrl || mode.baseUrl;
  const model = settings.apiModel || mode.defaultModel;
  const credential =
    settings.apiAuthMethod === 'token_plan' ? settings.apiTokenPlan : settings.apiKey;

  let url = sanitizeEndpoint(baseUrl, mode.protocol);
  url = ensureAnthropicPath(url, mode.protocol);

  // gemini 协议：替换端点 URL 中的 {model} 占位符
  if (mode.protocol === 'gemini') {
    url = url.replace('{model}', encodeURIComponent(model));
  }

  // gemini query-key 鉴权：将凭证附加到 URL 查询参数
  if (mode.authHeader === 'query-key' && credential) {
    const separator = url.includes('?') ? '&' : '?';
    url = `${url}${separator}key=${encodeURIComponent(credential)}`;
  }

  return {
    url,
    model,
    protocol: mode.protocol,
    authHeader: mode.authHeader,
    credential,
    providerId: settings.apiProvider,
  };
}

// 判断所选服务商+鉴权方式是否没有官方端点，用户必须填写 apiBaseUrl
// true 的情况：custom（两种模式），或 openai/gemini 的 token_plan 模式
export function requiresUserBaseUrl(
  provider: ApiProviderId,
  authMethod: 'api_key' | 'token_plan'
): boolean {
  if (provider === 'custom') return true;
  if (authMethod === 'token_plan') {
    if (provider === 'openai' || provider === 'gemini') {
      return true;
    }
  }
  return false;
}

// 构建好的请求
export interface BuiltRequest {
  headers: Record<string, string>;
  body: string;
}

// 根据解析后的端点、提示文本和最大 token 数构建请求头和请求体
export function buildRequest(
  resolved: ResolvedEndpoint,
  prompt: string,
  maxTokens: number
): BuiltRequest {
  const headers: Record<string, string> = {};
  let body: any;

  if (resolved.protocol === 'anthropic') {
    if (resolved.authHeader === 'x-api-key') {
      headers['x-api-key'] = resolved.credential;
    } else if (resolved.authHeader === 'bearer') {
      headers['Authorization'] = `Bearer ${resolved.credential}`;
    }
    headers['anthropic-version'] = '2023-06-01';
    headers['Content-Type'] = 'application/json';
    body = {
      model: resolved.model,
      max_tokens: maxTokens,
      messages: [{ role: 'user', content: prompt }],
    };
  } else if (resolved.protocol === 'openai') {
    headers['Authorization'] = `Bearer ${resolved.credential}`;
    headers['Content-Type'] = 'application/json';
    body = {
      model: resolved.model,
      max_tokens: maxTokens,
      messages: [{ role: 'user', content: prompt }],
    };
  } else {
    // gemini 协议：无鉴权头（凭证已在 URL 中）
    headers['Content-Type'] = 'application/json';
    body = {
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: { maxOutputTokens: maxTokens },
    };
  }

  return { headers, body: JSON.stringify(body) };
}

// 从 JSON 响应体中解析助手的文本内容
// 接受已解析的 JSON 对象（调用方负责 JSON.parse）
export function parseResponseText(protocol: ApiProtocol, data: any): string {
  if (protocol === 'anthropic') {
    return data?.content?.[0]?.text ?? '';
  }
  if (protocol === 'openai') {
    return data?.choices?.[0]?.message?.content ?? '';
  }
  // gemini
  return data?.candidates?.[0]?.content?.parts?.[0]?.text ?? '';
}
