//! 模型与密钥。
//!
//! 移植十家厂商的端点、协议（anthropic / openai / gemini）和鉴权，以及 API Key、
//! Token Plan 两种模式。连通性测试 60 秒，推理 90 秒。日志只记录密钥长度和前 4 个字符。
//! 本地嵌入固定返回 `MODEL_UNAVAILABLE`。
//!
//! Electron `safeStorage` 写出的 `enc:` 旧密文在这里解不开：对应字段为空，并标记需要重新输入。
//! 密文不会当作明文返回，读取也不会改写其他设置。

#![forbid(unsafe_code)]

mod client;
mod embedding;
mod log_sink;
mod paths;
mod providers;
mod redact;
mod secrets;
mod settings;

pub use client::{
    call_reasoning, ping_provider, ApiFailure, ApiTestResult, HttpRequest, HttpResponse,
    HttpTransport, RequestCancel, ReqwestTransport, TransportError, PING_TIMEOUT,
    REASONING_TIMEOUT,
};
pub use embedding::{
    EmbeddingModel, ModelError, ModelStatus, EMBEDDING_UNAVAILABLE_REASON, MODEL_UNAVAILABLE,
};
pub use log_sink::{LogCrateSink, LogSink, SilentLog};
pub use providers::{
    active_mode, build_request, parse_response_text, provider_config, provider_list,
    requires_user_base_url, resolve_endpoint, ApiProtocol, ApiProviderId, AppSettings, AuthHeader,
    AuthMethod, BuiltRequest, ProviderConfig, ProviderMode, ResolvedEndpoint,
};
pub use redact::{credential_disclosure, CredentialDisclosure};
pub use secrets::{
    KeyringSecretStore, MemorySecretStore, SecretError, SecretStore, KEYRING_SERVICE,
};
pub use settings::{
    prepare_company_vault_for_move, LoadedSettings, SensitiveKey, SettingLookup, SettingsDb,
    SettingsError, SettingsUpdate, KEYRING_MARKER, LEGACY_SAFE_STORAGE_PREFIX,
};
