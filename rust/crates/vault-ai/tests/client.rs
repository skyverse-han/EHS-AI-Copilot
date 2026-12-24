use std::sync::{Arc, Mutex};
use std::time::Duration;

use async_trait::async_trait;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use vault_ai::{
    call_reasoning, credential_disclosure, ping_provider, ApiProtocol, ApiProviderId, AppSettings,
    AuthMethod, HttpRequest, HttpResponse, HttpTransport, LogSink, RequestCancel, ReqwestTransport,
    TransportError, PING_TIMEOUT, REASONING_TIMEOUT,
};

#[derive(Default)]
struct CaptureLog {
    lines: Mutex<Vec<(String, String)>>,
}

impl LogSink for CaptureLog {
    fn info(&self, message: &str) {
        self.lines
            .lock()
            .unwrap()
            .push(("info".to_string(), message.to_string()));
    }
    fn warn(&self, message: &str) {
        self.lines
            .lock()
            .unwrap()
            .push(("warn".to_string(), message.to_string()));
    }
}

impl CaptureLog {
    fn joined(&self) -> String {
        self.lines
            .lock()
            .unwrap()
            .iter()
            .map(|(_, line)| line.clone())
            .collect::<Vec<_>>()
            .join("\n")
    }
}

struct ScriptedTransport {
    timeout: Mutex<Option<Duration>>,
    captured: Mutex<Option<HttpRequest>>,
    result: Mutex<Result<HttpResponse, TransportError>>,
}

impl ScriptedTransport {
    fn new(result: Result<HttpResponse, TransportError>) -> Self {
        Self {
            timeout: Mutex::new(None),
            captured: Mutex::new(None),
            result: Mutex::new(result),
        }
    }
}

#[async_trait]
impl HttpTransport for ScriptedTransport {
    async fn post(&self, request: HttpRequest) -> Result<HttpResponse, TransportError> {
        *self.timeout.lock().unwrap() = Some(request.timeout);
        *self.captured.lock().unwrap() = Some(request);
        self.result.lock().unwrap().clone()
    }
}

struct ParkingTransport {
    started: Arc<std::sync::atomic::AtomicBool>,
}

#[async_trait]
impl HttpTransport for ParkingTransport {
    async fn post(&self, request: HttpRequest) -> Result<HttpResponse, TransportError> {
        self.started
            .store(true, std::sync::atomic::Ordering::SeqCst);
        request.cancel.cancelled().await;
        Err(TransportError::CallerAbort)
    }
}

fn configured(provider: ApiProviderId, auth: AuthMethod) -> AppSettings {
    let mut settings = AppSettings {
        api_provider: provider,
        api_auth_method: auth,
        api_enabled: true,
        ..AppSettings::default()
    };
    settings.api_key = "sk-super-UNIQUE-should-not-leak".to_string();
    settings.api_token_plan = "tok-UNIQUE-plan".to_string();
    settings
}

#[test]
fn timeouts_are_sixty_and_ninety_seconds() {
    assert_eq!(PING_TIMEOUT, Duration::from_secs(60));
    assert_eq!(REASONING_TIMEOUT, Duration::from_secs(90));
    assert_eq!(PING_TIMEOUT.as_millis(), 60_000);
    assert_eq!(REASONING_TIMEOUT.as_millis(), 90_000);
}

#[tokio::test]
async fn ping_sends_min_request_and_logs_only_key_length_and_prefix() {
    let settings = configured(ApiProviderId::Glm, AuthMethod::ApiKey);
    let secret = settings.api_key.clone();
    let disclosure = credential_disclosure(&secret);
    let transport = ScriptedTransport::new(Ok(HttpResponse {
        status: 200,
        status_text: "OK".to_string(),
        body: "{}".to_string(),
    }));
    let log = CaptureLog::default();
    let result = ping_provider(&settings, &RequestCancel::new(), &transport, &log).await;
    assert!(result.success);
    assert_eq!(result.http_status, 200);
    assert_eq!(*transport.timeout.lock().unwrap(), Some(PING_TIMEOUT));
    let request = transport.captured.lock().unwrap().clone().unwrap();
    let body: serde_json::Value = serde_json::from_str(&request.body).unwrap();
    assert_eq!(body["max_tokens"], 1);
    assert_eq!(body["messages"][0]["content"], "ping");
    assert_eq!(
        request
            .headers
            .iter()
            .find(|(key, _)| key == "Authorization")
            .unwrap()
            .1,
        format!("Bearer {secret}")
    );
    let logged = log.joined();
    assert!(logged.contains(&format!("credential_length={}", disclosure.length)));
    assert!(logged.contains(&format!("credential_prefix={}", disclosure.prefix)));
    assert!(!logged.contains("UNIQUE"));
    assert!(!logged.contains(&secret));
    assert!(!logged.contains("Bearer "));
}

#[tokio::test]
async fn gemini_log_redacts_query_key_while_the_request_keeps_it() {
    let mut settings = configured(ApiProviderId::Gemini, AuthMethod::ApiKey);
    settings.api_key = "secret-UNIQUE-tail".to_string();
    settings.api_model = "gemini-1.5-flash".to_string();
    let transport = ScriptedTransport::new(Err(TransportError::Network(
        "connect https://generativelanguage.googleapis.com/v1beta/models/gemini-1.5-flash:generateContent?key=secret-UNIQUE-tail".to_string(),
    )));
    let log = CaptureLog::default();
    let result = ping_provider(&settings, &RequestCancel::new(), &transport, &log).await;
    assert!(!result.success);
    assert_eq!(result.status_text, "网络错误");
    let request = transport.captured.lock().unwrap().clone().unwrap();
    assert!(request.url.contains("key=secret-UNIQUE-tail"));
    let logged = format!("{}\n{}", log.joined(), result.error.unwrap_or_default());
    assert!(logged.contains("credential_prefix=secr"));
    assert!(!logged.contains("UNIQUE"));
    assert!(!logged.contains("secret-UNIQUE-tail"));
}

#[tokio::test]
async fn ping_reports_validation_timeout_http_error_and_cancellation() {
    let mut missing = configured(ApiProviderId::Custom, AuthMethod::ApiKey);
    missing.api_base_url.clear();
    let transport = ScriptedTransport::new(Ok(HttpResponse {
        status: 200,
        status_text: "OK".into(),
        body: String::new(),
    }));
    let log = CaptureLog::default();
    let result = ping_provider(&missing, &RequestCancel::new(), &transport, &log).await;
    assert_eq!(result.status_text, "配置错误");
    assert_eq!(
        result.error.as_deref(),
        Some("该厂商无官方套餐端点，请在 Base URL 填写代理网关地址")
    );
    assert!(transport.timeout.lock().unwrap().is_none());

    let mut no_key = configured(ApiProviderId::Anthropic, AuthMethod::ApiKey);
    no_key.api_key.clear();
    let result = ping_provider(&no_key, &RequestCancel::new(), &transport, &log).await;
    assert_eq!(
        result.error.as_deref(),
        Some("未配置 API Key 或 Token Plan 令牌")
    );

    let settings = configured(ApiProviderId::Anthropic, AuthMethod::ApiKey);
    let transport = ScriptedTransport::new(Err(TransportError::Timeout));
    let result = ping_provider(&settings, &RequestCancel::new(), &transport, &log).await;
    assert_eq!(result.latency_ms, 60_000);
    assert_eq!(result.status_text, "超时");
    assert_eq!(result.error.as_deref(), Some("请求超时（60s）"));

    let long = "x".repeat(240);
    let transport = ScriptedTransport::new(Ok(HttpResponse {
        status: 401,
        status_text: "Unauthorized".to_string(),
        body: format!(r#"{{"error":{{"message":"{long}"}}}}"#),
    }));
    let result = ping_provider(&settings, &RequestCancel::new(), &transport, &log).await;
    assert!(!result.success);
    assert_eq!(result.http_status, 401);
    assert_eq!(
        result.error.as_ref().map(|value| value.chars().count()),
        Some(200)
    );

    let transport = ScriptedTransport::new(Ok(HttpResponse {
        status: 500,
        status_text: "Server Error".to_string(),
        body: r#"{"error":{"code":1}}"#.to_string(),
    }));
    let result = ping_provider(&settings, &RequestCancel::new(), &transport, &log).await;
    assert!(result.error.unwrap().contains(r#""code":1"#));

    let cancel = RequestCancel::new();
    cancel.abort();
    let result = ping_provider(&settings, &cancel, &transport, &log).await;
    assert_eq!(
        result.error.as_deref(),
        Some("公司会话已变更，请重新发起请求")
    );
    assert_eq!(result.latency_ms, 0);
}

#[tokio::test]
async fn in_flight_ping_can_be_cancelled_by_company_switch() {
    let settings = configured(ApiProviderId::Anthropic, AuthMethod::ApiKey);
    let started = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let transport = ParkingTransport {
        started: started.clone(),
    };
    let cancel = RequestCancel::new();
    let log = CaptureLog::default();
    let cancel_task = cancel.clone();
    let result = tokio::time::timeout(Duration::from_secs(5), async move {
        let handle =
            tokio::spawn(
                async move { ping_provider(&settings, &cancel_task, &transport, &log).await },
            );
        while !started.load(std::sync::atomic::Ordering::SeqCst) {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        cancel.abort();
        handle.await.unwrap()
    })
    .await
    .expect("cancel should finish");
    assert_eq!(
        result.error.as_deref(),
        Some("公司会话已变更，请重新发起请求")
    );
    assert_eq!(result.status_text, "已取消");
}

#[tokio::test]
async fn reasoning_parses_text_and_reports_timeout_empty_and_cancel() {
    let settings = configured(ApiProviderId::Anthropic, AuthMethod::ApiKey);
    let transport = ScriptedTransport::new(Ok(HttpResponse {
        status: 200,
        status_text: "OK".to_string(),
        body: r#"{"content":[{"text":"条款候选"}]}"#.to_string(),
    }));
    let log = CaptureLog::default();
    let text = call_reasoning(&settings, "请复核", &RequestCancel::new(), &transport, &log)
        .await
        .unwrap();
    assert_eq!(text, "条款候选");
    assert_eq!(*transport.timeout.lock().unwrap(), Some(REASONING_TIMEOUT));
    let body: serde_json::Value =
        serde_json::from_str(&transport.captured.lock().unwrap().as_ref().unwrap().body).unwrap();
    assert_eq!(body["max_tokens"], 1024);
    assert_eq!(body["messages"][0]["content"], "请复核");
    assert!(!log.joined().contains("UNIQUE"));

    let transport = ScriptedTransport::new(Ok(HttpResponse {
        status: 200,
        status_text: "OK".to_string(),
        body: r#"{"content":[]}"#.to_string(),
    }));
    let error = call_reasoning(&settings, "请复核", &RequestCancel::new(), &transport, &log)
        .await
        .unwrap_err();
    assert_eq!(error.message, "API 返回空响应");
    assert_eq!(error.code, None);

    let transport = ScriptedTransport::new(Err(TransportError::Timeout));
    let error = call_reasoning(&settings, "请复核", &RequestCancel::new(), &transport, &log)
        .await
        .unwrap_err();
    assert_eq!(error.message, "API 调用超时（90s）");

    let transport = ScriptedTransport::new(Ok(HttpResponse {
        status: 429,
        status_text: "Too Many Requests".to_string(),
        body: r#"{"message":"slow down"}"#.to_string(),
    }));
    let error = call_reasoning(&settings, "请复核", &RequestCancel::new(), &transport, &log)
        .await
        .unwrap_err();
    assert_eq!(error.message, "API 调用失败 (HTTP 429): slow down");

    let cancel = RequestCancel::new();
    cancel.abort();
    let error = call_reasoning(&settings, "请复核", &cancel, &transport, &log)
        .await
        .unwrap_err();
    assert_eq!(error.message, "公司会话已变更，网络请求已取消");
    assert_eq!(error.code, Some("COMPANY_SWITCH_IN_PROGRESS"));
}

#[tokio::test]
async fn reqwest_transport_posts_anthropic_headers_without_logging_the_key() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let (tx, rx) = tokio::sync::oneshot::channel::<String>();
    tokio::spawn(async move {
        let (mut socket, _) = listener.accept().await.unwrap();
        let mut received = Vec::new();
        let mut tmp = [0u8; 2048];
        loop {
            let read = socket.read(&mut tmp).await.unwrap_or(0);
            if read == 0 {
                break;
            }
            received.extend_from_slice(&tmp[..read]);
            if received.windows(4).any(|window| window == b"\r\n\r\n") {
                break;
            }
        }
        let _ = tx.send(String::from_utf8_lossy(&received).to_string());
        let body = r#"{"content":[{"text":"pong"}]}"#;
        let response = format!(
            "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nContent-Type: application/json\r\nConnection: close\r\n\r\n{body}",
            body.len()
        );
        let _ = socket.write_all(response.as_bytes()).await;
    });

    let mut settings = configured(ApiProviderId::Anthropic, AuthMethod::ApiKey);
    settings.api_key = "sk-test-UNIQUE-value".to_string();
    settings.api_base_url = format!("http://{address}/v1/messages");
    let log = CaptureLog::default();
    let text = tokio::time::timeout(
        Duration::from_secs(5),
        call_reasoning(
            &settings,
            "ping",
            &RequestCancel::new(),
            &ReqwestTransport::new(),
            &log,
        ),
    )
    .await
    .expect("local request")
    .expect("response");
    assert_eq!(text, "pong");
    let raw = rx.await.unwrap();
    assert!(raw.contains("x-api-key: sk-test-UNIQUE-value"));
    assert!(raw.contains("anthropic-version: 2023-06-01"));
    let logged = log.joined();
    assert!(logged.contains("credential_prefix=sk-t"));
    assert!(!logged.contains("UNIQUE"));
}

#[test]
fn protocols_are_the_three_wire_names() {
    assert_eq!(ApiProtocol::Anthropic.as_str(), "anthropic");
    assert_eq!(ApiProtocol::OpenAi.as_str(), "openai");
    assert_eq!(ApiProtocol::Gemini.as_str(), "gemini");
}
