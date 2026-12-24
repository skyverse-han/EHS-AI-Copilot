use std::fs;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, Once};
use std::time::Duration;

use async_trait::async_trait;
use rusqlite::Connection;
use vault_ai::{
    ApiProviderId, AppSettings, AuthMethod, HttpRequest, HttpResponse, HttpTransport, TransportError,
    KEYRING_MARKER, LEGACY_SAFE_STORAGE_PREFIX, MODEL_UNAVAILABLE, PING_TIMEOUT, REASONING_TIMEOUT,
};

use crate::drive_frame;
use crate::model::ShellModel;
use crate::settings_desk::SettingsTab;

fn enable_test_mode() {
    static ONCE: Once = Once::new();
    ONCE.call_once(|| std::env::set_var("COMPLIANCE_VAULT_TEST_MODE", "1"));
}

fn sandbox() -> PathBuf {
    enable_test_mode();
    let path = std::env::temp_dir().join(format!(
        "cv-settings-ui-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    fs::create_dir_all(&path).unwrap();
    path
}

fn company(shell: &mut ShellModel, root: &std::path::Path, name: &str) {
    shell.form.name = name.into();
    shell.form.industry = "制造业".into();
    shell.form.base_path = root.join("companies").to_string_lossy().into_owned();
    shell.submit_create().unwrap();
}

fn db_file(shell: &ShellModel) -> PathBuf {
    PathBuf::from(shell.active_company().unwrap().data_path).join("compliance-vault.db")
}

fn raw(database: &PathBuf, key: &str) -> Option<String> {
    Connection::open(database)
        .unwrap()
        .query_row("SELECT value FROM settings WHERE key = ?1", [key], |row| {
            row.get(0)
        })
        .ok()
}

fn raw_set(database: &PathBuf, key: &str, value: &str) {
    Connection::open(database)
        .unwrap()
        .execute(
            "INSERT OR REPLACE INTO settings (key, value) VALUES (?1, ?2)",
            rusqlite::params![key, value],
        )
        .unwrap();
}

struct ScriptedTransport {
    timeout: Mutex<Option<Duration>>,
    result: Mutex<Result<HttpResponse, TransportError>>,
}

impl ScriptedTransport {
    fn ok() -> Self {
        Self {
            timeout: Mutex::new(None),
            result: Mutex::new(Ok(HttpResponse {
                status: 200,
                status_text: "OK".into(),
                body: "{}".into(),
            })),
        }
    }
}

#[async_trait]
impl HttpTransport for ScriptedTransport {
    async fn post(&self, request: HttpRequest) -> Result<HttpResponse, TransportError> {
        *self.timeout.lock().unwrap() = Some(request.timeout);
        self.result.lock().unwrap().clone()
    }
}

#[test]
fn settings_dialog_lists_ten_providers_and_both_auth_methods() {
    let root = sandbox();
    let mut shell = ShellModel::boot(&root).unwrap();
    company(&mut shell, &root, "模型设置企业");
    shell.use_memory_secrets(true);
    shell.open_settings();
    drive_frame(&mut shell, 1280.0, 800.0);
    let painted = shell.painted_settings_lines().join("\n");
    for text in [
        "设置",
        "API 配置",
        "Anthropic Claude",
        "OpenAI GPT",
        "Google Gemini",
        "Deepseek 深度求索",
        "通义千问 Qwen",
        "智谱 GLM",
        "Kimi (Moonshot)",
        "Minimax",
        "小米 MiMo",
        "自定义",
        "API Key",
        "Token Plan（套餐令牌）",
        "Base URL",
        "连通测试超时 60 秒，推理超时 90 秒。",
    ] {
        assert!(painted.contains(text), "缺少「{text}」\n{painted}");
    }
    assert_eq!(shell.ping_timeout_secs(), 60);
    assert_eq!(shell.reasoning_timeout_secs(), 90);
    assert_eq!(PING_TIMEOUT, Duration::from_secs(60));
    assert_eq!(REASONING_TIMEOUT, Duration::from_secs(90));
    assert_eq!(shell.keyring_service_name(), "com.ehs-management-system.app");
    let _ = fs::remove_dir_all(root);
}

#[test]
fn openai_and_gemini_token_plan_require_base_url() {
    let root = sandbox();
    let mut shell = ShellModel::boot(&root).unwrap();
    company(&mut shell, &root, "套餐端点企业");
    shell.use_memory_secrets(true);
    shell.open_settings();
    shell.settings.draft.api_enabled = true;
    shell.select_provider(ApiProviderId::OpenAi);
    shell.select_auth_method(AuthMethod::TokenPlan);
    drive_frame(&mut shell, 1280.0, 800.0);
    let painted = shell.painted_settings_lines().join("\n");
    assert!(
        painted.contains("该厂商无官方套餐端点，请在 Base URL 填写代理网关地址"),
        "{painted}"
    );
    let error = shell.save_settings_from_draft().unwrap_err();
    assert!(error.message.contains("Base URL"));

    shell.select_provider(ApiProviderId::Gemini);
    shell.select_auth_method(AuthMethod::TokenPlan);
    drive_frame(&mut shell, 1280.0, 800.0);
    let painted = shell.painted_settings_lines().join("\n");
    assert!(
        painted.contains("该厂商无官方套餐端点，请在 Base URL 填写代理网关地址"),
        "{painted}"
    );
    let _ = fs::remove_dir_all(root);
}

#[test]
fn legacy_enc_ciphertext_asks_for_reentry_and_is_not_shown() {
    let root = sandbox();
    let mut shell = ShellModel::boot(&root).unwrap();
    company(&mut shell, &root, "旧密文企业");
    shell.use_memory_secrets(true);
    let database = db_file(&shell);
    let ciphertext = format!("{LEGACY_SAFE_STORAGE_PREFIX}Q0lQSEVSVEVYVA==");
    raw_set(&database, "apiKey", &ciphertext);
    raw_set(&database, "apiModel", "glm-4.5");
    shell.open_settings();
    assert!(shell.settings.draft.api_key.is_empty());
    assert!(!shell.settings.draft.api_key.contains("enc:"));
    assert_eq!(shell.settings.draft.api_model, "glm-4.5");
    drive_frame(&mut shell, 1280.0, 800.0);
    let painted = shell.painted_settings_lines().join("\n");
    assert!(painted.contains("请重新输入"), "{painted}");
    assert!(painted.contains("密文不会当作明文使用"), "{painted}");
    assert!(!painted.contains("Q0lQSEVSVEVYVA"), "{painted}");
    assert!(!painted.contains(&ciphertext), "{painted}");
    shell.save_settings_from_draft().unwrap();
    assert_eq!(raw(&database, "apiKey").as_deref(), Some(ciphertext.as_str()));
    assert_eq!(raw(&database, "apiModel").as_deref(), Some("glm-4.5"));

    shell.settings.draft.api_key = ciphertext.clone();
    let rejected = shell.save_settings_from_draft().unwrap_err();
    assert!(rejected.message.contains("重新输入"));
    assert_eq!(raw(&database, "apiKey").as_deref(), Some(ciphertext.as_str()));
    let _ = fs::remove_dir_all(root);
}

#[test]
fn unavailable_keyring_shows_plaintext_fallback() {
    let root = sandbox();
    let mut shell = ShellModel::boot(&root).unwrap();
    company(&mut shell, &root, "密钥环降级企业");
    shell.use_memory_secrets(false);
    shell.open_settings();
    drive_frame(&mut shell, 1280.0, 800.0);
    let painted = shell.painted_settings_lines().join("\n");
    assert!(
        painted.contains("操作系统密钥环不可用"),
        "{painted}"
    );
    shell.settings.draft.api_key = "sk-plain-fallback".into();
    shell.settings.draft.api_enabled = true;
    shell.save_settings_from_draft().unwrap();
    let database = db_file(&shell);
    assert_eq!(raw(&database, "apiKey").as_deref(), Some("sk-plain-fallback"));
    drive_frame(&mut shell, 1280.0, 800.0);
    let painted = shell.painted_settings_lines().join("\n");
    assert!(painted.contains("明文"), "{painted}");
    let _ = fs::remove_dir_all(root);
}

#[test]
fn saved_secrets_go_to_the_keyring_marker() {
    let root = sandbox();
    let mut shell = ShellModel::boot(&root).unwrap();
    company(&mut shell, &root, "密钥环企业");
    shell.use_memory_secrets(true);
    shell.open_settings();
    shell.settings.draft.api_key = "sk-new-UNIQUE-secret".into();
    shell.settings.draft.api_token_plan = "tp-new-UNIQUE-token".into();
    shell.settings.draft.open_weather_map_api_key = "weather-UNIQUE".into();
    shell.settings.draft.api_provider = ApiProviderId::Qwen;
    shell.save_settings_from_draft().unwrap();
    let database = db_file(&shell);
    for key in ["apiKey", "apiTokenPlan", "openWeatherMapApiKey"] {
        assert_eq!(raw(&database, key).as_deref(), Some(KEYRING_MARKER));
    }
    let dump = String::from_utf8_lossy(&fs::read(&database).unwrap()).into_owned();
    assert!(!dump.contains("UNIQUE"));
    assert_eq!(shell.loaded_weather_secret(), "weather-UNIQUE");
    let _ = fs::remove_dir_all(root);
}

#[test]
fn embedding_stays_model_unavailable() {
    let root = sandbox();
    let mut shell = ShellModel::boot(&root).unwrap();
    company(&mut shell, &root, "向量不可用企业");
    shell.use_memory_secrets(true);
    shell.open_settings();
    shell.set_settings_tab(SettingsTab::Model);
    drive_frame(&mut shell, 1280.0, 800.0);
    let painted = shell.painted_settings_lines().join("\n");
    assert!(painted.contains("模型未加载"), "{painted}");
    assert!(painted.contains("MODEL_UNAVAILABLE"), "{painted}");
    assert!(painted.contains("tokenizer"), "{painted}");
    assert_eq!(shell.embedding_error_code(), MODEL_UNAVAILABLE);
    assert!(!shell.embedding_status().ready);
    assert!(!shell.embedding_status().embedding_available);
    let _ = fs::remove_dir_all(root);
}

#[test]
fn ping_uses_sixty_second_timeout() {
    let root = sandbox();
    let mut shell = ShellModel::boot(&root).unwrap();
    company(&mut shell, &root, "连通测试企业");
    shell.use_memory_secrets(true);
    let transport = Arc::new(ScriptedTransport::ok());
    shell.set_ping_transport(transport.clone());
    shell.open_settings();
    shell.settings.draft = AppSettings {
        api_provider: ApiProviderId::Anthropic,
        api_auth_method: AuthMethod::ApiKey,
        api_key: "sk-ping".into(),
        api_enabled: true,
        ..AppSettings::default()
    };
    shell.start_api_ping();
    shell.wait_for_api_ping();
    let result = shell.settings.test_result.clone().expect("ping result");
    assert!(result.success, "{result:?}");
    assert_eq!(*transport.timeout.lock().unwrap(), Some(PING_TIMEOUT));
    let _ = fs::remove_dir_all(root);
}

#[test]
fn company_switch_cancels_in_flight_ping() {
    let root = sandbox();
    let mut shell = ShellModel::boot(&root).unwrap();
    company(&mut shell, &root, "甲企业");
    let first = shell.active_company().unwrap();
    shell.show_create_form();
    company(&mut shell, &root, "乙企业");
    let second = shell.active_company().unwrap();
    shell.switch_company(&first.id).unwrap();
    shell.use_memory_secrets(true);
    let transport = Arc::new(ParkingTransport {
        started: Mutex::new(false),
    });
    shell.set_ping_transport(transport);
    shell.open_settings();
    shell.settings.draft.api_key = "sk-switch".into();
    shell.start_api_ping();
    assert!(shell.settings.testing);
    shell.switch_company(&second.id).unwrap();
    assert!(!shell.settings.testing);
    assert!(!shell.settings_open());
    let _ = fs::remove_dir_all(root);
}

struct ParkingTransport {
    started: Mutex<bool>,
}

#[async_trait]
impl HttpTransport for ParkingTransport {
    async fn post(&self, request: HttpRequest) -> Result<HttpResponse, TransportError> {
        *self.started.lock().unwrap() = true;
        request.cancel.cancelled().await;
        Err(TransportError::CallerAbort)
    }
}
