use std::time::{Duration, Instant};

use async_trait::async_trait;
use serde_json::Value;
use tokio::sync::watch;

use crate::log_sink::LogSink;
use crate::providers::{
    build_request, parse_response_text, requires_user_base_url, resolve_endpoint, AppSettings,
};
use crate::redact::{credential_disclosure, redact_log_line};

pub const PING_TIMEOUT: Duration = Duration::from_secs(60);
pub const REASONING_TIMEOUT: Duration = Duration::from_secs(90);

const CANCELLED_PING: &str = "公司会话已变更，请重新发起请求";
const CANCELLED_REASONING: &str = "公司会话已变更，网络请求已取消";
const COMPANY_SWITCH_IN_PROGRESS: &str = "COMPANY_SWITCH_IN_PROGRESS";

#[derive(Clone, Debug)]
pub struct RequestCancel {
    tx: std::sync::Arc<watch::Sender<bool>>,
    rx: watch::Receiver<bool>,
}

impl RequestCancel {
    pub fn new() -> Self {
        let (tx, rx) = watch::channel(false);
        Self {
            tx: std::sync::Arc::new(tx),
            rx,
        }
    }

    pub fn abort(&self) {
        let _ = self.tx.send(true);
    }

    pub fn is_aborted(&self) -> bool {
        *self.rx.borrow()
    }

    pub async fn cancelled(&self) {
        let mut rx = self.rx.clone();
        if *rx.borrow() {
            return;
        }
        let _ = rx.wait_for(|value| *value).await;
    }
}

impl Default for RequestCancel {
    fn default() -> Self {
        Self::new()
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ApiTestResult {
    pub success: bool,
    pub latency_ms: u64,
    pub http_status: u16,
    pub status_text: String,
    pub error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ApiFailure {
    pub message: String,
    pub code: Option<&'static str>,
}

impl std::fmt::Display for ApiFailure {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(&self.message)
    }
}

impl std::error::Error for ApiFailure {}

#[derive(Debug, Clone)]
pub struct HttpRequest {
    pub url: String,
    pub headers: Vec<(String, String)>,
    pub body: String,
    pub timeout: Duration,
    pub cancel: RequestCancel,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HttpResponse {
    pub status: u16,
    pub status_text: String,
    pub body: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TransportError {
    Timeout,
    CallerAbort,
    Network(String),
}

#[async_trait]
pub trait HttpTransport: Send + Sync {
    async fn post(&self, request: HttpRequest) -> Result<HttpResponse, TransportError>;
}

pub struct ReqwestTransport {
    client: reqwest::Client,
}

impl ReqwestTransport {
    pub fn new() -> Self {
        let client = reqwest::Client::builder()
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());
        Self { client }
    }
}

impl Default for ReqwestTransport {
    fn default() -> Self {
        Self::new()
    }
}

#[async_trait]
impl HttpTransport for ReqwestTransport {
    async fn post(&self, request: HttpRequest) -> Result<HttpResponse, TransportError> {
        let mut builder = self
            .client
            .post(&request.url)
            .timeout(request.timeout)
            .body(request.body);
        for (name, value) in &request.headers {
            builder = builder.header(name, value);
        }
        match builder.send().await {
            Ok(response) => {
                let status = response.status().as_u16();
                let status_text = response
                    .status()
                    .canonical_reason()
                    .unwrap_or(if response.status().is_success() {
                        "OK"
                    } else {
                        ""
                    })
                    .to_string();
                let body = response.text().await.unwrap_or_default();
                Ok(HttpResponse {
                    status,
                    status_text,
                    body,
                })
            }
            Err(error) if error.is_timeout() => Err(TransportError::Timeout),
            Err(error) => Err(TransportError::Network(error.to_string())),
        }
    }
}

pub async fn ping_provider<T: HttpTransport>(
    settings: &AppSettings,
    cancel: &RequestCancel,
    transport: &T,
    log: &dyn LogSink,
) -> ApiTestResult {
    if cancel.is_aborted() {
        return ApiTestResult {
            success: false,
            latency_ms: 0,
            http_status: 0,
            status_text: "已取消".to_string(),
            error: Some(CANCELLED_PING.to_string()),
        };
    }
    if let Some(error) = validate_settings(settings) {
        return config_error(error);
    }
    let resolved = resolve_endpoint(settings);
    let built = build_request(&resolved, "ping", 1);
    log.info(&diagnostic_line(&resolved, &built.headers, &built.body));
    let started = Instant::now();
    let request = HttpRequest {
        url: resolved.url.clone(),
        headers: built.headers,
        body: built.body,
        timeout: PING_TIMEOUT,
        cancel: cancel.clone(),
    };
    match send(transport, request).await {
        Ok(response) => {
            let latency_ms = elapsed_ms(started);
            if (200..300).contains(&response.status) {
                log.info(&format!(
                    "[apiClient] pingProvider 成功: HTTP {}, {latency_ms}ms",
                    response.status
                ));
                ApiTestResult {
                    success: true,
                    latency_ms,
                    http_status: response.status,
                    status_text: if response.status_text.is_empty() {
                        "OK".to_string()
                    } else {
                        redact_log_line(&response.status_text, &resolved.credential)
                    },
                    error: None,
                }
            } else {
                let preview: String = response.body.chars().take(500).collect();
                log.warn(&redact_log_line(
                    format!(
                        "[apiClient] pingProvider 失败: HTTP {} {}, 响应体: {preview}",
                        response.status, response.status_text
                    ),
                    &resolved.credential,
                ));
                ApiTestResult {
                    success: false,
                    latency_ms,
                    http_status: response.status,
                    status_text: redact_log_line(&response.status_text, &resolved.credential),
                    error: Some(redact_log_line(
                        extract_short_reason(&response.body),
                        &resolved.credential,
                    )),
                }
            }
        }
        Err(TransportError::CallerAbort) => ApiTestResult {
            success: false,
            latency_ms: elapsed_ms(started),
            http_status: 0,
            status_text: "已取消".to_string(),
            error: Some(CANCELLED_PING.to_string()),
        },
        Err(TransportError::Timeout) => ApiTestResult {
            success: false,
            latency_ms: PING_TIMEOUT.as_millis() as u64,
            http_status: 0,
            status_text: "超时".to_string(),
            error: Some("请求超时（60s）".to_string()),
        },
        Err(TransportError::Network(message)) => ApiTestResult {
            success: false,
            latency_ms: elapsed_ms(started),
            http_status: 0,
            status_text: "网络错误".to_string(),
            error: Some(redact_log_line(message, &resolved.credential)),
        },
    }
}

pub async fn call_reasoning<T: HttpTransport>(
    settings: &AppSettings,
    prompt: &str,
    cancel: &RequestCancel,
    transport: &T,
    log: &dyn LogSink,
) -> Result<String, ApiFailure> {
    if cancel.is_aborted() {
        return Err(cancelled_reasoning());
    }
    if let Some(error) = validate_settings(settings) {
        return Err(ApiFailure {
            message: error,
            code: None,
        });
    }
    let resolved = resolve_endpoint(settings);
    let built = build_request(&resolved, prompt, 1024);
    log.info(&diagnostic_line(&resolved, &built.headers, &built.body));
    let request = HttpRequest {
        url: resolved.url.clone(),
        headers: built.headers,
        body: built.body,
        timeout: REASONING_TIMEOUT,
        cancel: cancel.clone(),
    };
    match send(transport, request).await {
        Ok(response) if (200..300).contains(&response.status) => {
            let data =
                serde_json::from_str::<Value>(&response.body).map_err(|error| ApiFailure {
                    message: redact_log_line(error.to_string(), &resolved.credential),
                    code: None,
                })?;
            let text = parse_response_text(resolved.protocol, &data);
            if text.is_empty() {
                return Err(ApiFailure {
                    message: "API 返回空响应".to_string(),
                    code: None,
                });
            }
            Ok(text)
        }
        Ok(response) => {
            let reason = extract_short_reason(&response.body);
            Err(ApiFailure {
                message: redact_log_line(
                    format!("API 调用失败 (HTTP {}): {reason}", response.status),
                    &resolved.credential,
                ),
                code: None,
            })
        }
        Err(TransportError::CallerAbort) => Err(cancelled_reasoning()),
        Err(TransportError::Timeout) => Err(ApiFailure {
            message: "API 调用超时（90s）".to_string(),
            code: None,
        }),
        Err(TransportError::Network(message)) => {
            let message = redact_log_line(message, &resolved.credential);
            Err(ApiFailure {
                message: if message.is_empty() {
                    "API 调用失败: ".to_string()
                } else {
                    message
                },
                code: None,
            })
        }
    }
}

fn cancelled_reasoning() -> ApiFailure {
    ApiFailure {
        message: CANCELLED_REASONING.to_string(),
        code: Some(COMPANY_SWITCH_IN_PROGRESS),
    }
}

fn config_error(error: String) -> ApiTestResult {
    ApiTestResult {
        success: false,
        latency_ms: 0,
        http_status: 0,
        status_text: "配置错误".to_string(),
        error: Some(error),
    }
}

fn validate_settings(settings: &AppSettings) -> Option<String> {
    if requires_user_base_url(settings.api_provider, settings.api_auth_method)
        && settings.api_base_url.is_empty()
    {
        return Some("该厂商无官方套餐端点，请在 Base URL 填写代理网关地址".to_string());
    }
    let resolved = resolve_endpoint(settings);
    if resolved.credential.is_empty() {
        return Some("未配置 API Key 或 Token Plan 令牌".to_string());
    }
    if resolved.url.is_empty() {
        return Some("未配置端点 URL".to_string());
    }
    None
}

fn diagnostic_line(
    resolved: &crate::providers::ResolvedEndpoint,
    headers: &[(String, String)],
    body: &str,
) -> String {
    let disclosure = credential_disclosure(&resolved.credential);
    let header_keys = headers
        .iter()
        .map(|(key, _)| key.as_str())
        .collect::<Vec<_>>()
        .join(",");
    let preview: String = body.chars().take(200).collect();
    redact_log_line(
        format!(
            "[apiClient] pingProvider 请求诊断: provider={} protocol={} auth_header={} model={} credential_length={} credential_prefix={} url={} header_keys={header_keys} body_preview={preview}",
            resolved.provider_id.as_str(),
            resolved.protocol.as_str(),
            resolved.auth_header.as_str(),
            resolved.model,
            disclosure.length,
            disclosure.prefix,
            resolved.url,
        ),
        &resolved.credential,
    )
}

fn extract_short_reason(raw: &str) -> String {
    if let Ok(data) = serde_json::from_str::<Value>(raw) {
        let message = data
            .pointer("/error/message")
            .or_else(|| data.get("error"))
            .or_else(|| data.get("message"))
            .or_else(|| data.get("msg"));
        if let Some(Value::String(text)) = message {
            if !text.is_empty() {
                return text.chars().take(200).collect();
            }
        }
    }
    raw.chars().take(200).collect()
}

async fn send<T: HttpTransport>(
    transport: &T,
    request: HttpRequest,
) -> Result<HttpResponse, TransportError> {
    let timeout = request.timeout;
    let cancel = request.cancel.clone();
    if cancel.is_aborted() {
        return Err(TransportError::CallerAbort);
    }
    tokio::select! {
        biased;
        _ = cancel.cancelled() => Err(TransportError::CallerAbort),
        _ = tokio::time::sleep(timeout) => Err(TransportError::Timeout),
        result = transport.post(request) => result,
    }
}

fn elapsed_ms(started: Instant) -> u64 {
    u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX)
}
