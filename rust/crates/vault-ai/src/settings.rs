use std::path::{Path, PathBuf};
use std::sync::Arc;

use rusqlite::{Connection, OptionalExtension};

use crate::paths::{same_path, validate_secure_path, PathError};
use crate::providers::{ApiProviderId, AppSettings, AuthMethod};
use crate::secrets::{KeyringSecretStore, SecretError, SecretStore};

pub const LEGACY_SAFE_STORAGE_PREFIX: &str = "enc:";
pub const KEYRING_MARKER: &str = "keyring:v1";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum SensitiveKey {
    ApiKey,
    ApiTokenPlan,
    OpenWeatherMapApiKey,
}

impl SensitiveKey {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::ApiKey => "apiKey",
            Self::ApiTokenPlan => "apiTokenPlan",
            Self::OpenWeatherMapApiKey => "openWeatherMapApiKey",
        }
    }

    fn parse(value: &str) -> Option<Self> {
        match value {
            "apiKey" => Some(Self::ApiKey),
            "apiTokenPlan" => Some(Self::ApiTokenPlan),
            "openWeatherMapApiKey" => Some(Self::OpenWeatherMapApiKey),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LoadedSettings {
    pub settings: AppSettings,
    /// `enc:` 旧密文或密钥环里已经丢了的项。字段本身是空字符串，不是密文。
    pub secrets_needing_reentry: Vec<SensitiveKey>,
    /// 密钥环不可用时留在设置表里的明文。
    pub plaintext_secrets: Vec<SensitiveKey>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SettingLookup {
    Missing,
    Value(String),
    NeedsReentry,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SettingsError {
    pub message: String,
}

impl std::fmt::Display for SettingsError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(&self.message)
    }
}

impl std::error::Error for SettingsError {}

impl From<PathError> for SettingsError {
    fn from(value: PathError) -> Self {
        Self {
            message: value.message,
        }
    }
}

#[derive(Debug, Clone, Default)]
pub struct SettingsUpdate {
    pub vault_path: Option<String>,
    pub api_key: Option<String>,
    pub api_token_plan: Option<String>,
    pub open_weather_map_api_key: Option<String>,
    pub api_provider: Option<ApiProviderId>,
    pub api_auth_method: Option<AuthMethod>,
    pub api_model: Option<String>,
    pub api_base_url: Option<String>,
    pub api_enabled: Option<bool>,
    pub auto_reasoning: Option<bool>,
    pub confidence_threshold: Option<i64>,
    pub model_path: Option<String>,
}

impl SettingsUpdate {
    pub fn from_settings(settings: &AppSettings) -> Self {
        Self {
            vault_path: Some(settings.vault_path.clone()),
            api_key: Some(settings.api_key.clone()),
            api_token_plan: Some(settings.api_token_plan.clone()),
            open_weather_map_api_key: Some(settings.open_weather_map_api_key.clone()),
            api_provider: Some(settings.api_provider),
            api_auth_method: Some(settings.api_auth_method),
            api_model: Some(settings.api_model.clone()),
            api_base_url: Some(settings.api_base_url.clone()),
            api_enabled: Some(settings.api_enabled),
            auto_reasoning: Some(settings.auto_reasoning),
            confidence_threshold: Some(settings.confidence_threshold),
            model_path: Some(settings.model_path.clone()),
        }
    }
}

pub struct SettingsDb {
    data_path: PathBuf,
    conn: Connection,
    secrets: Arc<dyn SecretStore>,
}

impl SettingsDb {
    pub fn open(data_path: impl AsRef<Path>) -> Result<Self, SettingsError> {
        Self::open_with_secrets(data_path, Arc::new(KeyringSecretStore::new()))
    }

    pub fn open_with_secrets(
        data_path: impl AsRef<Path>,
        secrets: Arc<dyn SecretStore>,
    ) -> Result<Self, SettingsError> {
        let data_path = validate_secure_path(&path_to_string(data_path.as_ref()), None)?;
        std::fs::create_dir_all(&data_path).map_err(|error| SettingsError {
            message: format!("无法创建企业目录: {error}"),
        })?;
        let database_path = data_path.join("compliance-vault.db");
        let conn = Connection::open(&database_path).map_err(sql_error)?;
        conn.busy_timeout(std::time::Duration::from_secs(5))
            .map_err(sql_error)?;
        conn.pragma_update(None, "journal_mode", "WAL")
            .map_err(sql_error)?;
        conn.pragma_update(None, "foreign_keys", "ON")
            .map_err(sql_error)?;
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT)",
        )
        .map_err(sql_error)?;
        Ok(Self {
            data_path,
            conn,
            secrets,
        })
    }

    pub fn data_path(&self) -> &Path {
        &self.data_path
    }

    pub fn get_settings(&self) -> Result<LoadedSettings, SettingsError> {
        let rows = self.rows()?;
        let mut settings = AppSettings::default();
        let mut needs_reentry = Vec::new();
        let mut plaintext = Vec::new();
        for (key, value) in &rows {
            match key.as_str() {
                "vaultPath" => settings.vault_path = value.clone(),
                "apiProvider" => {
                    if !value.is_empty() {
                        settings.api_provider =
                            ApiProviderId::parse(value).ok_or_else(|| SettingsError {
                                message: format!("无法识别的模型厂商: {value}"),
                            })?;
                    }
                }
                "apiAuthMethod" => {
                    if !value.is_empty() {
                        settings.api_auth_method =
                            AuthMethod::parse(value).ok_or_else(|| SettingsError {
                                message: format!("无法识别的鉴权方式: {value}"),
                            })?;
                    }
                }
                "apiModel" => settings.api_model = value.clone(),
                "apiBaseUrl" => settings.api_base_url = value.clone(),
                "apiEnabled" => settings.api_enabled = value == "true",
                "autoReasoning" => settings.auto_reasoning = value == "true",
                "confidenceThreshold" => {
                    if let Ok(parsed) = value.parse::<i64>() {
                        settings.confidence_threshold = parsed;
                    }
                }
                "modelPath" => settings.model_path = value.clone(),
                other => {
                    if let Some(sensitive) = SensitiveKey::parse(other) {
                        match self.read_secret(sensitive, value)? {
                            SecretRead::Empty => {
                                assign_secret(&mut settings, sensitive, String::new())
                            }
                            SecretRead::Value(secret) => {
                                assign_secret(&mut settings, sensitive, secret)
                            }
                            SecretRead::NeedsReentry => {
                                assign_secret(&mut settings, sensitive, String::new());
                                needs_reentry.push(sensitive);
                            }
                            SecretRead::Plaintext(secret) => {
                                assign_secret(&mut settings, sensitive, secret);
                                plaintext.push(sensitive);
                            }
                        }
                    }
                }
            }
        }
        let had_vault = rows.iter().any(|(key, _)| key == "vaultPath");
        let resolved_vault = self.resolve_vault_path(if had_vault {
            Some(settings.vault_path.as_str())
        } else {
            None
        })?;
        settings.vault_path = resolved_vault.display().to_string();
        Ok(LoadedSettings {
            settings,
            secrets_needing_reentry: needs_reentry,
            plaintext_secrets: plaintext,
        })
    }

    pub fn get_setting(&self, key: &str) -> Result<SettingLookup, SettingsError> {
        if key == "vaultPath" {
            let stored = self.raw_value(key)?;
            let resolved = self.resolve_vault_path(stored.as_deref())?;
            return Ok(SettingLookup::Value(resolved.display().to_string()));
        }
        let Some(stored) = self.raw_value(key)? else {
            return Ok(SettingLookup::Missing);
        };
        if let Some(sensitive) = SensitiveKey::parse(key) {
            return Ok(match self.read_secret(sensitive, &stored)? {
                SecretRead::Empty => SettingLookup::Value(String::new()),
                SecretRead::Value(value) | SecretRead::Plaintext(value) => {
                    SettingLookup::Value(value)
                }
                SecretRead::NeedsReentry => SettingLookup::NeedsReentry,
            });
        }
        Ok(SettingLookup::Value(stored))
    }

    pub fn save_settings(&self, update: &SettingsUpdate) -> Result<(), SettingsError> {
        let mut writes = Vec::new();
        if let Some(vault_path) = &update.vault_path {
            let resolved = self.resolve_vault_path(Some(vault_path))?;
            let stored = if same_path(&resolved, &self.default_vault_path()?) {
                String::new()
            } else {
                resolved.display().to_string()
            };
            writes.push(PlannedWrite::plain("vaultPath", stored));
        }
        self.plan_secret(&mut writes, SensitiveKey::ApiKey, update.api_key.as_deref())?;
        self.plan_secret(
            &mut writes,
            SensitiveKey::ApiTokenPlan,
            update.api_token_plan.as_deref(),
        )?;
        self.plan_secret(
            &mut writes,
            SensitiveKey::OpenWeatherMapApiKey,
            update.open_weather_map_api_key.as_deref(),
        )?;
        if let Some(provider) = update.api_provider {
            writes.push(PlannedWrite::plain("apiProvider", provider.as_str()));
        }
        if let Some(method) = update.api_auth_method {
            writes.push(PlannedWrite::plain("apiAuthMethod", method.as_str()));
        }
        if let Some(model) = &update.api_model {
            writes.push(PlannedWrite::plain("apiModel", model.clone()));
        }
        if let Some(base_url) = &update.api_base_url {
            writes.push(PlannedWrite::plain("apiBaseUrl", base_url.clone()));
        }
        if let Some(enabled) = update.api_enabled {
            writes.push(PlannedWrite::plain("apiEnabled", bool_string(enabled)));
        }
        if let Some(auto) = update.auto_reasoning {
            writes.push(PlannedWrite::plain("autoReasoning", bool_string(auto)));
        }
        if let Some(threshold) = update.confidence_threshold {
            writes.push(PlannedWrite::plain(
                "confidenceThreshold",
                threshold.to_string(),
            ));
        }
        if let Some(model_path) = &update.model_path {
            writes.push(PlannedWrite::plain("modelPath", model_path.clone()));
        }

        for write in &writes {
            if !write.keyring_delete {
                continue;
            }
            match self.secrets.delete(&write.account) {
                Ok(()) | Err(SecretError::Unavailable) => {}
                Err(SecretError::Failed(message)) => {
                    return Err(SettingsError {
                        message: format!("密钥环拒绝删除（{message}）"),
                    });
                }
            }
        }

        let transaction = self.conn.unchecked_transaction().map_err(sql_error)?;
        for write in &writes {
            transaction
                .execute(
                    "INSERT OR REPLACE INTO settings (key, value) VALUES (?1, ?2)",
                    rusqlite::params![write.key, write.sqlite_value],
                )
                .map_err(sql_error)?;
        }
        transaction.commit().map_err(sql_error)?;
        Ok(())
    }

    fn plan_secret(
        &self,
        writes: &mut Vec<PlannedWrite>,
        key: SensitiveKey,
        value: Option<&str>,
    ) -> Result<(), SettingsError> {
        let Some(value) = value else {
            return Ok(());
        };
        let account = self.account(key);
        if value.is_empty() {
            writes.push(PlannedWrite {
                key: key.as_str().to_string(),
                sqlite_value: String::new(),
                account,
                keyring_delete: true,
            });
            return Ok(());
        }
        match self.secrets.set(&account, value) {
            Ok(()) => {
                writes.push(PlannedWrite {
                    key: key.as_str().to_string(),
                    sqlite_value: KEYRING_MARKER.to_string(),
                    account,
                    keyring_delete: false,
                });
                Ok(())
            }
            Err(SecretError::Unavailable) => {
                if ambiguous_plaintext(value) {
                    return Err(SettingsError {
                        message: "密钥环不可用，且该密钥无法安全地按明文保存。请先恢复操作系统密钥环后重新输入。"
                            .to_string(),
                    });
                }
                writes.push(PlannedWrite {
                    key: key.as_str().to_string(),
                    sqlite_value: value.to_string(),
                    account,
                    keyring_delete: false,
                });
                Ok(())
            }
            Err(SecretError::Failed(message)) => Err(SettingsError {
                message: format!("密钥环拒绝保存（{message}）"),
            }),
        }
    }

    fn read_secret(&self, key: SensitiveKey, stored: &str) -> Result<SecretRead, SettingsError> {
        if stored.is_empty() {
            return Ok(SecretRead::Empty);
        }
        if stored.starts_with(LEGACY_SAFE_STORAGE_PREFIX) {
            return Ok(SecretRead::NeedsReentry);
        }
        if stored == KEYRING_MARKER {
            return match self.secrets.get(&self.account(key)) {
                Ok(Some(secret)) => Ok(SecretRead::Value(secret)),
                Ok(None) => Ok(SecretRead::NeedsReentry),
                Err(SecretError::Unavailable) => Ok(SecretRead::NeedsReentry),
                Err(SecretError::Failed(message)) => Err(SettingsError {
                    message: format!("密钥环读取失败（{message}）"),
                }),
            };
        }
        Ok(SecretRead::Plaintext(stored.to_string()))
    }

    fn account(&self, key: SensitiveKey) -> String {
        format!("{}::{}", self.data_path.display(), key.as_str())
    }

    fn rows(&self) -> Result<Vec<(String, String)>, SettingsError> {
        let mut statement = self
            .conn
            .prepare("SELECT key, value FROM settings")
            .map_err(sql_error)?;
        let rows = statement
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
            .map_err(sql_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(sql_error)?;
        Ok(rows)
    }

    fn raw_value(&self, key: &str) -> Result<Option<String>, SettingsError> {
        self.conn
            .query_row("SELECT value FROM settings WHERE key = ?1", [key], |row| {
                row.get(0)
            })
            .optional()
            .map_err(sql_error)
    }

    fn resolve_vault_path(&self, configured: Option<&str>) -> Result<PathBuf, SettingsError> {
        if configured.is_none() || configured == Some("") || configured == Some("vault") {
            return self.default_vault_path();
        }
        let configured = configured.unwrap_or("");
        let resolved = validate_secure_path(configured, None)?;
        if same_path(&resolved, &self.default_vault_path()?) {
            return self.default_vault_path();
        }
        Ok(resolved)
    }

    fn default_vault_path(&self) -> Result<PathBuf, SettingsError> {
        let data_path = validate_secure_path(&path_to_string(&self.data_path), None)?;
        let vault = data_path.join("vault");
        Ok(validate_secure_path(
            &path_to_string(&vault),
            Some(&data_path),
        )?)
    }
}

enum SecretRead {
    Empty,
    Value(String),
    Plaintext(String),
    NeedsReentry,
}

struct PlannedWrite {
    key: String,
    sqlite_value: String,
    account: String,
    keyring_delete: bool,
}

impl PlannedWrite {
    fn plain(key: &str, value: impl Into<String>) -> Self {
        Self {
            key: key.to_string(),
            sqlite_value: value.into(),
            account: String::new(),
            keyring_delete: false,
        }
    }
}

pub fn prepare_company_vault_for_move(data_path: impl AsRef<Path>) -> Result<(), SettingsError> {
    let root = validate_secure_path(&path_to_string(data_path.as_ref()), None)?;
    let database_path = validate_secure_path(
        &path_to_string(&root.join("compliance-vault.db")),
        Some(&root),
    )?;
    if !database_path.exists() {
        return Ok(());
    }
    let conn = Connection::open(&database_path).map_err(sql_error)?;
    let has_settings = conn
        .query_row(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'settings'",
            [],
            |_| Ok(1),
        )
        .optional()
        .map_err(sql_error)?
        .is_some();
    if !has_settings {
        return Ok(());
    }
    let stored: Option<String> = conn
        .query_row(
            "SELECT value FROM settings WHERE key = 'vaultPath'",
            [],
            |row| row.get(0),
        )
        .optional()
        .map_err(sql_error)?;
    let Some(stored) = stored else {
        return Ok(());
    };
    let stored_path = PathBuf::from(&stored);
    if !stored_path.is_absolute() || !same_path(&stored_path, &root.join("vault")) {
        return Ok(());
    }
    validate_secure_path(&stored, Some(&root))?;
    conn.execute("UPDATE settings SET value = '' WHERE key = 'vaultPath'", [])
        .map_err(sql_error)?;
    Ok(())
}

fn assign_secret(settings: &mut AppSettings, key: SensitiveKey, value: String) {
    match key {
        SensitiveKey::ApiKey => settings.api_key = value,
        SensitiveKey::ApiTokenPlan => settings.api_token_plan = value,
        SensitiveKey::OpenWeatherMapApiKey => settings.open_weather_map_api_key = value,
    }
}

fn ambiguous_plaintext(value: &str) -> bool {
    value.starts_with(LEGACY_SAFE_STORAGE_PREFIX) || value == KEYRING_MARKER
}

fn bool_string(value: bool) -> &'static str {
    if value {
        "true"
    } else {
        "false"
    }
}

fn path_to_string(path: &Path) -> String {
    path.to_string_lossy().to_string()
}

fn sql_error(error: rusqlite::Error) -> SettingsError {
    SettingsError {
        message: format!("设置数据库错误: {error}"),
    }
}
