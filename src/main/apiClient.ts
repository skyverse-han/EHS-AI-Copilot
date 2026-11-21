// API 客户端：在主进程中向 LLM 服务商发起 HTTP 请求
// 使用 Electron 28 / Node 20 内置的全局 fetch，配合 AbortController 实现超时控制
import log from 'electron-log';
import { AppSettings, ApiTestResult } from '../ipc/ipcTypes';
import { resolveEndpoint, buildRequest, parseResponseText, requiresUserBaseUrl } from '../reasoning/apiProviders';

// 超时常量（毫秒）
const PING_TIMEOUT_MS = 60_000;   // 连通性测试 60s
const REASONING_TIMEOUT_MS = 90_000; // 推理调用 90s

// 从错误响应文本中提取简短原因（最多 200 字符）
function extractShortReason(raw: string): string {
  // 优先尝试解析为 JSON，提取常见错误字段
  try {
    const data = JSON.parse(raw);
    const msg =
      data?.error?.message ??
      data?.error ??
      data?.message ??
      data?.msg ??
      '';
    if (msg && typeof msg === 'string') {
      return msg.length > 200 ? msg.slice(0, 200) : msg;
    }
  } catch {
    // 非 JSON，直接使用原文
  }
  return raw.length > 200 ? raw.slice(0, 200) : raw;
}

// 校验设置项，返回错误描述字符串；通过校验返回 null
function validateSettings(settings: AppSettings): string | null {
  if (requiresUserBaseUrl(settings.apiProvider, settings.apiAuthMethod) && !settings.apiBaseUrl) {
    return '该厂商无官方套餐端点，请在 Base URL 填写代理网关地址';
  }
  const resolved = resolveEndpoint(settings);
  if (!resolved.credential) {
    return '未配置 API Key 或 Token Plan 令牌';
  }
  if (!resolved.url) {
    return '未配置端点 URL';
  }
  return null;
}

// 测试 API 连通性：发送最小请求，返回结构化结果
export async function pingProvider(settings: AppSettings, requestSignal?: AbortSignal): Promise<ApiTestResult> {
  if (requestSignal?.aborted) {
    return { success: false, latencyMs: 0, httpStatus: 0, statusText: '已取消', error: '公司会话已变更，请重新发起请求' };
  }
  // 配置校验
  const validationError = validateSettings(settings);
  if (validationError) {
    return {
      success: false,
      latencyMs: 0,
      httpStatus: 0,
      statusText: '配置错误',
      error: validationError,
    };
  }

  const resolved = resolveEndpoint(settings);
  const { headers, body } = buildRequest(resolved, 'ping', 1);

  // 诊断日志：输出实际发送的 URL、协议、鉴权方式、凭证长度（不输出明文）和请求体模型
  log.info('[apiClient] pingProvider 请求诊断:', {
    provider: resolved.providerId,
    protocol: resolved.protocol,
    authHeader: resolved.authHeader,
    url: resolved.url,
    model: resolved.model,
    credentialLength: resolved.credential ? resolved.credential.length : 0,
    credentialPrefix: resolved.credential ? resolved.credential.slice(0, 4) : '',
    headerKeys: Object.keys(headers),
    bodyPreview: body.slice(0, 200),
  });

  const { signal, dispose, wasCallerAborted } = createRequestSignal(requestSignal, PING_TIMEOUT_MS);
  const start = Date.now();

  try {
    const response = await fetch(resolved.url, {
      method: 'POST',
      headers,
      body,
      signal,
    });
    // 头部到达即记录延迟
    const latencyMs = Date.now() - start;

    if (response.ok) {
      // 消费响应体以释放连接
      await response.text().catch(() => undefined);
      log.info(`[apiClient] pingProvider 成功: HTTP ${response.status}, ${latencyMs}ms`);
      return {
        success: true,
        latencyMs,
        httpStatus: response.status,
        statusText: response.statusText || 'OK',
      };
    }

    // 非 2xx：读取响应体提取错误原因
    const rawText = await response.text().catch(() => '');
    const shortReason = extractShortReason(rawText);
    log.warn(`[apiClient] pingProvider 失败: HTTP ${response.status} ${response.statusText}, 响应体: ${rawText.slice(0, 500)}`);
    return {
      success: false,
      latencyMs,
      httpStatus: response.status,
      statusText: response.statusText,
      error: shortReason,
    };
  } catch (error: any) {
    if (error?.name === 'AbortError') {
      if (wasCallerAborted()) {
        return {
          success: false,
          latencyMs: Date.now() - start,
          httpStatus: 0,
          statusText: '已取消',
          error: '公司会话已变更，请重新发起请求',
        };
      }
      return {
        success: false,
        latencyMs: PING_TIMEOUT_MS,
        httpStatus: 0,
        statusText: '超时',
        error: '请求超时（60s）',
      };
    }
    // 网络错误
    return {
      success: false,
      latencyMs: Date.now() - start,
      httpStatus: 0,
      statusText: '网络错误',
      error: error?.message || String(error),
    };
  } finally {
    dispose();
  }
}

// 调用 API 进行推理，返回助手的文本响应
export async function callReasoning(settings: AppSettings, prompt: string, requestSignal?: AbortSignal): Promise<string> {
  if (requestSignal?.aborted) {
    const cancelled = new Error('公司会话已变更，网络请求已取消') as Error & { code: string };
    cancelled.code = 'COMPANY_SWITCH_IN_PROGRESS';
    throw cancelled;
  }
  // 配置校验
  const validationError = validateSettings(settings);
  if (validationError) {
    throw new Error(validationError);
  }

  const resolved = resolveEndpoint(settings);
  const { headers, body } = buildRequest(resolved, prompt, 1024);

  const { signal, dispose, wasCallerAborted } = createRequestSignal(requestSignal, REASONING_TIMEOUT_MS);

  try {
    const response = await fetch(resolved.url, {
      method: 'POST',
      headers,
      body,
      signal,
    });

    if (!response.ok) {
      const rawText = await response.text().catch(() => '');
      const shortReason = extractShortReason(rawText);
      throw new Error(`API 调用失败 (HTTP ${response.status}): ${shortReason}`);
    }

    const data = await response.json();
    const text = parseResponseText(resolved.protocol, data);
    if (!text) {
      throw new Error('API 返回空响应');
    }
    return text;
  } catch (error: any) {
    if (error?.name === 'AbortError') {
      if (wasCallerAborted()) {
        const cancelled = new Error('公司会话已变更，网络请求已取消') as Error & { code: string };
        cancelled.code = 'COMPANY_SWITCH_IN_PROGRESS';
        throw cancelled;
      }
      throw new Error('API 调用超时（90s）');
    }
    // 已是业务错误（含上述 throw），直接向上抛
    if (error instanceof Error && error.message) {
      throw error;
    }
    // 其他未知错误，附带前缀
    throw new Error(`API 调用失败: ${error?.message || String(error)}`);
  } finally {
    dispose();
  }
}

function createRequestSignal(
  requestSignal: AbortSignal | undefined,
  timeoutMs: number,
): { signal: AbortSignal; dispose: () => void; wasCallerAborted: () => boolean } {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(new Error('request timeout')), timeoutMs);
  const abortFromCaller = () => controller.abort(requestSignal?.reason);
  if (requestSignal?.aborted) abortFromCaller();
  else requestSignal?.addEventListener('abort', abortFromCaller, { once: true });
  return {
    signal: controller.signal,
    wasCallerAborted: () => !!requestSignal?.aborted,
    dispose: () => {
      clearTimeout(timeout);
      requestSignal?.removeEventListener('abort', abortFromCaller);
    },
  };
}
