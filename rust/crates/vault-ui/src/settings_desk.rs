//! 模型与密钥设置。厂商、协议、鉴权和密钥环都走 `vault-ai`。
//! 旧版 Electron `enc:` 密文解不开时要求重新输入，不把密文当明文。
//! 本地向量继续返回 `MODEL_UNAVAILABLE`。

use std::path::PathBuf;
use std::sync::mpsc::{self, Receiver, TryRecvError};
use std::sync::Arc;
use std::thread;

use vault_ai::{
    active_mode, ping_provider, provider_config, provider_list, requires_user_base_url,
    resolve_endpoint, ApiProviderId, ApiTestResult, AppSettings, AuthMethod, EmbeddingModel,
    HttpTransport, KeyringSecretStore, MemorySecretStore, ModelStatus, RequestCancel, SecretError,
    SecretStore, SensitiveKey, SettingsDb, SettingsUpdate, SilentLog, KEYRING_SERVICE,
    LEGACY_SAFE_STORAGE_PREFIX, MODEL_UNAVAILABLE, PING_TIMEOUT, REASONING_TIMEOUT,
};
use vault_session::AppError;

use crate::model::{SessionSnapshot, ShellModel};

pub const KEYRING_FALLBACK_NOTICE: &str =
    "操作系统密钥环不可用。密钥会以明文保存在本机企业库中，请确认这台电脑的访问范围。";
pub const LEGACY_REENTRY_NOTICE: &str =
    "旧版 Electron 密文无法在此程序中解开。请重新输入对应密钥。密文不会当作明文使用。";
pub const BASE_URL_REQUIRED_NOTICE: &str = "该厂商无官方套餐端点，请在 Base URL 填写代理网关地址";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SettingsTab {
    General,
    Api,
    Model,
}

pub(crate) struct SettingsDesk {
    pub open: bool,
    pub tab: SettingsTab,
    pub draft: AppSettings,
    pub secrets_needing_reentry: Vec<SensitiveKey>,
    pub plaintext_secrets: Vec<SensitiveKey>,
    pub keyring_available: bool,
    pub show_credential: bool,
    pub testing: bool,
    pub test_result: Option<ApiTestResult>,
    pub error: Option<String>,
    pub notice: Option<String>,
    pub painted: Vec<String>,
    pub secrets: Arc<dyn SecretStore>,
    pub(crate) loaded_for: Option<String>,
    cancel: RequestCancel,
    ping_rx: Option<Receiver<(SessionSnapshot, ApiTestResult)>>,
    ping_session: Option<SessionSnapshot>,
    pub(crate) transport: Option<Arc<dyn HttpTransport>>,
}

impl Default for SettingsDesk {
    fn default() -> Self {
        Self {
            open: false,
            tab: SettingsTab::Api,
            draft: AppSettings::default(),
            secrets_needing_reentry: Vec::new(),
            plaintext_secrets: Vec::new(),
            keyring_available: true,
            show_credential: false,
            testing: false,
            test_result: None,
            error: None,
            notice: None,
            painted: Vec::new(),
            secrets: Arc::new(KeyringSecretStore::new()),
            loaded_for: None,
            cancel: RequestCancel::new(),
            ping_rx: None,
            ping_session: None,
            transport: None,
        }
    }
}

impl ShellModel {
    pub fn settings_open(&self) -> bool {
        self.settings.open
    }

    pub fn painted_settings_lines(&self) -> &[String] {
        &self.settings.painted
    }

    pub fn open_settings(&mut self) {
        self.settings.open = true;
        self.settings.tab = SettingsTab::Api;
        self.settings.error = None;
        self.settings.notice = None;
        self.settings.test_result = None;
        if let Err(error) = self.reload_settings() {
            self.settings.error = Some(error.message);
        }
    }

    pub fn close_settings(&mut self) {
        self.abort_settings_ping();
        self.settings.open = false;
        self.settings.testing = false;
    }

    pub fn set_settings_tab(&mut self, tab: SettingsTab) {
        self.settings.tab = tab;
    }

    pub fn use_memory_secrets(&mut self, available: bool) {
        self.settings.secrets = if available {
            Arc::new(MemorySecretStore::available())
        } else {
            Arc::new(MemorySecretStore::unavailable())
        };
        self.settings.loaded_for = None;
    }

    pub fn set_ping_transport(&mut self, transport: Arc<dyn HttpTransport>) {
        self.settings.transport = Some(transport);
    }

    pub fn reload_settings(&mut self) -> Result<(), AppError> {
        let company = self
            .active_company()
            .ok_or_else(|| AppError::with_code("DB_NOT_READY", "数据库路径未设置，请先调用 setDBPath()"))?;
        let db = self.open_settings_db(&company.data_path)?;
        let loaded = db
            .get_settings()
            .map_err(|error| AppError::message(error.message))?;
        self.settings.keyring_available = probe_keyring(self.settings.secrets.as_ref());
        self.settings.draft = loaded.settings;
        self.settings.secrets_needing_reentry = loaded.secrets_needing_reentry;
        self.settings.plaintext_secrets = loaded.plaintext_secrets;
        self.settings.loaded_for = Some(company.id);
        self.apply_saved_ai_to_risk();
        Ok(())
    }

    pub fn save_settings_from_draft(&mut self) -> Result<(), AppError> {
        if self.settings.testing {
            return Err(self.note_settings("连通测试进行中，请稍后再保存"));
        }
        if let Some(message) = self.validate_draft_secrets() {
            return Err(self.note_settings(message));
        }
        let company = self
            .active_company()
            .ok_or_else(|| AppError::with_code("DB_NOT_READY", "数据库路径未设置，请先调用 setDBPath()"))?;
        let db = self.open_settings_db(&company.data_path)?;
        let mut update = SettingsUpdate::from_settings(&self.settings.draft);
        omit_unfilled_reentry(&mut update, &self.settings);
        db.save_settings(&update)
            .map_err(|error| self.note_settings(error.message))?;
        self.reload_settings()?;
        self.settings.notice = Some("设置已保存".into());
        self.settings.error = None;
        self.apply_saved_ai_to_risk();
        Ok(())
    }

    pub fn select_provider(&mut self, provider: ApiProviderId) {
        if self.settings.draft.api_provider == provider {
            return;
        }
        self.settings.draft.api_provider = provider;
        self.settings.draft.api_model.clear();
        self.settings.draft.api_base_url.clear();
        self.settings.test_result = None;
    }

    pub fn select_auth_method(&mut self, method: AuthMethod) {
        if self.settings.draft.api_auth_method == method {
            return;
        }
        self.settings.draft.api_auth_method = method;
        self.settings.draft.api_model.clear();
        self.settings.draft.api_base_url.clear();
        self.settings.test_result = None;
    }

    pub fn start_api_ping(&mut self) {
        if self.settings.testing {
            return;
        }
        self.poll_settings_ping();
        let snapshot = self.capture_session();
        let settings = self.settings.draft.clone();
        let cancel = RequestCancel::new();
        self.settings.cancel = cancel.clone();
        self.settings.testing = true;
        self.settings.test_result = None;
        self.settings.error = None;
        let (tx, rx) = mpsc::channel();
        self.settings.ping_rx = Some(rx);
        self.settings.ping_session = Some(snapshot.clone());
        let transport = self.settings.transport.clone();
        thread::spawn(move || {
            let runtime = tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build();
            let result = match runtime {
                Ok(runtime) => runtime.block_on(async {
                    match transport {
                        Some(transport) => {
                            ping_provider(
                                &settings,
                                &cancel,
                                &SharedTransport(transport),
                                &SilentLog,
                            )
                            .await
                        }
                        None => {
                            ping_provider(
                                &settings,
                                &cancel,
                                &vault_ai::ReqwestTransport::new(),
                                &SilentLog,
                            )
                            .await
                        }
                    }
                }),
                Err(error) => ApiTestResult {
                    success: false,
                    latency_ms: 0,
                    http_status: 0,
                    status_text: "调用失败".into(),
                    error: Some(error.to_string()),
                },
            };
            let _ = tx.send((snapshot, result));
        });
    }

    pub fn poll_settings_ping(&mut self) {
        let Some(rx) = self.settings.ping_rx.as_ref() else {
            return;
        };
        match rx.try_recv() {
            Ok((snapshot, result)) => {
                self.settings.ping_rx = None;
                self.settings.testing = false;
                if self.accept_observed(&snapshot, ()).is_err() {
                    self.settings.test_result = Some(ApiTestResult {
                        success: false,
                        latency_ms: 0,
                        http_status: 0,
                        status_text: "已取消".into(),
                        error: Some("公司会话已变更，请重新发起请求".into()),
                    });
                    return;
                }
                self.settings.test_result = Some(result);
            }
            Err(TryRecvError::Empty) => {}
            Err(TryRecvError::Disconnected) => {
                self.settings.ping_rx = None;
                self.settings.testing = false;
                self.settings.error = Some("连通测试中断".into());
            }
        }
    }

    pub fn wait_for_api_ping(&mut self) {
        for _ in 0..400 {
            self.poll_settings_ping();
            if !self.settings.testing {
                return;
            }
            thread::sleep(std::time::Duration::from_millis(10));
        }
    }

    pub fn abort_settings_ping(&mut self) {
        self.settings.cancel.abort();
        self.settings.ping_rx = None;
        self.settings.ping_session = None;
        self.settings.testing = false;
    }

    pub fn switch_company(&mut self, id: &str) -> Result<vault_session::CompanyInfo, AppError> {
        self.abort_settings_ping();
        self.settings.open = false;
        self.settings.loaded_for = None;
        let company = self.runtime.switch_company(id)?;
        Ok(company)
    }

    pub fn embedding_status(&self) -> ModelStatus {
        let path = self.embedding_model_path();
        EmbeddingModel::init(path, &SilentLog).status()
    }

    pub fn embedding_error_code(&self) -> &'static str {
        let path = self.embedding_model_path();
        let model = EmbeddingModel::init(path, &SilentLog);
        model
            .get_embedding("消防安全")
            .err()
            .map(|error| error.code)
            .unwrap_or(MODEL_UNAVAILABLE)
    }

    pub fn loaded_weather_secret(&self) -> String {
        let Some(company) = self.active_company() else {
            return String::new();
        };
        let Ok(db) = self.open_settings_db(&company.data_path) else {
            return String::new();
        };
        match db.get_setting("openWeatherMapApiKey") {
            Ok(vault_ai::SettingLookup::Value(value))
                if !value.trim().is_empty()
                    && !value.starts_with(LEGACY_SAFE_STORAGE_PREFIX)
                    && value != vault_ai::KEYRING_MARKER =>
            {
                value
            }
            _ => String::new(),
        }
    }

    pub fn settings_need_reentry(&self, key: SensitiveKey) -> bool {
        self.settings.secrets_needing_reentry.contains(&key)
    }

    pub fn keyring_service_name(&self) -> &'static str {
        KEYRING_SERVICE
    }

    pub fn ping_timeout_secs(&self) -> u64 {
        PING_TIMEOUT.as_secs()
    }

    pub fn reasoning_timeout_secs(&self) -> u64 {
        REASONING_TIMEOUT.as_secs()
    }

    fn embedding_model_path(&self) -> PathBuf {
        let configured = self.settings.draft.model_path.trim();
        if !configured.is_empty() {
            return PathBuf::from(configured);
        }
        self.user_data
            .join("models")
            .join("all-MiniLM-L6-v2")
            .join("model.onnx")
    }

    fn open_settings_db(&self, data_path: &str) -> Result<SettingsDb, AppError> {
        SettingsDb::open_with_secrets(data_path, self.settings.secrets.clone())
            .map_err(|error| AppError::message(error.message))
    }

    fn validate_draft_secrets(&self) -> Option<String> {
        for (key, value) in [
            (SensitiveKey::ApiKey, self.settings.draft.api_key.as_str()),
            (
                SensitiveKey::ApiTokenPlan,
                self.settings.draft.api_token_plan.as_str(),
            ),
            (
                SensitiveKey::OpenWeatherMapApiKey,
                self.settings.draft.open_weather_map_api_key.as_str(),
            ),
        ] {
            if value.starts_with(LEGACY_SAFE_STORAGE_PREFIX) {
                return Some(format!(
                    "{}。请重新输入，不要把 enc: 密文当作密钥。",
                    LEGACY_REENTRY_NOTICE
                ));
            }
            if self.settings_need_reentry(key) && value.trim().is_empty() {
                continue;
            }
        }
        if requires_user_base_url(
            self.settings.draft.api_provider,
            self.settings.draft.api_auth_method,
        ) && self.settings.draft.api_base_url.trim().is_empty()
            && self.settings.draft.api_enabled
        {
            return Some(BASE_URL_REQUIRED_NOTICE.into());
        }
        None
    }

    pub(crate) fn apply_saved_ai_to_risk(&mut self) {
        let settings = self.settings.draft.clone();
        let resolved = resolve_endpoint(&settings);
        self.risk.api_enabled = settings.api_enabled;
        if settings.api_base_url.trim().is_empty() {
            self.risk.api_base_url = resolved.url;
        } else {
            self.risk.api_base_url = settings.api_base_url.clone();
        }
        self.risk.api_model = resolved.model;
        self.risk.credential = resolved.credential;
    }

    fn note_settings(&mut self, message: impl Into<String>) -> AppError {
        let message = message.into();
        self.settings.error = Some(message.clone());
        self.settings.notice = None;
        AppError::message(message)
    }
}

pub(crate) struct SharedTransport(pub Arc<dyn HttpTransport>);

#[async_trait::async_trait]
impl HttpTransport for SharedTransport {
    async fn post(
        &self,
        request: vault_ai::HttpRequest,
    ) -> Result<vault_ai::HttpResponse, vault_ai::TransportError> {
        self.0.post(request).await
    }
}

fn probe_keyring(store: &dyn SecretStore) -> bool {
    !matches!(store.get("__vault_ai_probe__"), Err(SecretError::Unavailable))
}

fn omit_unfilled_reentry(update: &mut SettingsUpdate, desk: &SettingsDesk) {
    if desk.secrets_needing_reentry.contains(&SensitiveKey::ApiKey)
        && desk.draft.api_key.trim().is_empty()
    {
        update.api_key = None;
    }
    if desk
        .secrets_needing_reentry
        .contains(&SensitiveKey::ApiTokenPlan)
        && desk.draft.api_token_plan.trim().is_empty()
    {
        update.api_token_plan = None;
    }
    if desk
        .secrets_needing_reentry
        .contains(&SensitiveKey::OpenWeatherMapApiKey)
        && desk.draft.open_weather_map_api_key.trim().is_empty()
    {
        update.open_weather_map_api_key = None;
    }
}

pub fn provider_labels() -> Vec<(ApiProviderId, &'static str)> {
    provider_list()
        .iter()
        .map(|config| (config.id, config.label))
        .collect()
}

pub fn active_provider_mode(settings: &AppSettings) -> vault_ai::ProviderMode {
    active_mode(provider_config(settings.api_provider), settings.api_auth_method)
}

pub fn draft_requires_base_url(settings: &AppSettings) -> bool {
    requires_user_base_url(settings.api_provider, settings.api_auth_method)
}
