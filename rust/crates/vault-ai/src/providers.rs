use serde_json::{json, Value};

use crate::redact::{credential_disclosure, encode_uri_component};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, serde::Serialize, serde::Deserialize)]
pub enum ApiProviderId {
    #[serde(rename = "anthropic")]
    Anthropic,
    #[serde(rename = "openai")]
    OpenAi,
    #[serde(rename = "gemini")]
    Gemini,
    #[serde(rename = "deepseek")]
    Deepseek,
    #[serde(rename = "qwen")]
    Qwen,
    #[serde(rename = "glm")]
    Glm,
    #[serde(rename = "kimi")]
    Kimi,
    #[serde(rename = "minimax")]
    Minimax,
    #[serde(rename = "mimo")]
    Mimo,
    #[serde(rename = "custom")]
    Custom,
}

impl ApiProviderId {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Anthropic => "anthropic",
            Self::OpenAi => "openai",
            Self::Gemini => "gemini",
            Self::Deepseek => "deepseek",
            Self::Qwen => "qwen",
            Self::Glm => "glm",
            Self::Kimi => "kimi",
            Self::Minimax => "minimax",
            Self::Mimo => "mimo",
            Self::Custom => "custom",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        Some(match value {
            "anthropic" => Self::Anthropic,
            "openai" => Self::OpenAi,
            "gemini" => Self::Gemini,
            "deepseek" => Self::Deepseek,
            "qwen" => Self::Qwen,
            "glm" => Self::Glm,
            "kimi" => Self::Kimi,
            "minimax" => Self::Minimax,
            "mimo" => Self::Mimo,
            "custom" => Self::Custom,
            _ => return None,
        })
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, serde::Serialize, serde::Deserialize)]
pub enum AuthMethod {
    #[serde(rename = "api_key")]
    ApiKey,
    #[serde(rename = "token_plan")]
    TokenPlan,
}

impl AuthMethod {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::ApiKey => "api_key",
            Self::TokenPlan => "token_plan",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "api_key" => Some(Self::ApiKey),
            "token_plan" => Some(Self::TokenPlan),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, serde::Serialize, serde::Deserialize)]
pub enum ApiProtocol {
    #[serde(rename = "anthropic")]
    Anthropic,
    #[serde(rename = "openai")]
    OpenAi,
    #[serde(rename = "gemini")]
    Gemini,
}

impl ApiProtocol {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Anthropic => "anthropic",
            Self::OpenAi => "openai",
            Self::Gemini => "gemini",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, serde::Serialize, serde::Deserialize)]
pub enum AuthHeader {
    #[serde(rename = "x-api-key")]
    XApiKey,
    #[serde(rename = "bearer")]
    Bearer,
    #[serde(rename = "query-key")]
    QueryKey,
}

impl AuthHeader {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::XApiKey => "x-api-key",
            Self::Bearer => "bearer",
            Self::QueryKey => "query-key",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ProviderMode {
    pub base_url: &'static str,
    pub default_model: &'static str,
    pub protocol: ApiProtocol,
    pub auth_header: AuthHeader,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ProviderConfig {
    pub id: ApiProviderId,
    pub label: &'static str,
    pub api_key_mode: ProviderMode,
    pub token_plan_mode: ProviderMode,
}

const ANTHROPIC_MODE: ProviderMode = ProviderMode {
    base_url: "https://api.anthropic.com/v1/messages",
    default_model: "claude-sonnet-4-20250514",
    protocol: ApiProtocol::Anthropic,
    auth_header: AuthHeader::XApiKey,
};

const PROVIDERS: [ProviderConfig; 10] = [
    ProviderConfig {
        id: ApiProviderId::Anthropic,
        label: "Anthropic Claude",
        api_key_mode: ANTHROPIC_MODE,
        token_plan_mode: ANTHROPIC_MODE,
    },
    ProviderConfig {
        id: ApiProviderId::OpenAi,
        label: "OpenAI GPT",
        api_key_mode: ProviderMode {
            base_url: "https://api.openai.com/v1/chat/completions",
            default_model: "gpt-4o",
            protocol: ApiProtocol::OpenAi,
            auth_header: AuthHeader::Bearer,
        },
        token_plan_mode: ProviderMode {
            base_url: "",
            default_model: "gpt-4o",
            protocol: ApiProtocol::OpenAi,
            auth_header: AuthHeader::Bearer,
        },
    },
    ProviderConfig {
        id: ApiProviderId::Gemini,
        label: "Google Gemini",
        api_key_mode: ProviderMode {
            base_url:
                "https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent",
            default_model: "gemini-1.5-flash",
            protocol: ApiProtocol::Gemini,
            auth_header: AuthHeader::QueryKey,
        },
        token_plan_mode: ProviderMode {
            base_url: "",
            default_model: "gemini-1.5-flash",
            protocol: ApiProtocol::OpenAi,
            auth_header: AuthHeader::Bearer,
        },
    },
    ProviderConfig {
        id: ApiProviderId::Deepseek,
        label: "Deepseek 深度求索",
        api_key_mode: ProviderMode {
            base_url: "https://api.deepseek.com/v1/chat/completions",
            default_model: "deepseek-chat",
            protocol: ApiProtocol::OpenAi,
            auth_header: AuthHeader::Bearer,
        },
        token_plan_mode: ProviderMode {
            base_url: "https://api.deepseek.com/anthropic",
            default_model: "deepseek-chat",
            protocol: ApiProtocol::Anthropic,
            auth_header: AuthHeader::XApiKey,
        },
    },
    ProviderConfig {
        id: ApiProviderId::Qwen,
        label: "通义千问 Qwen",
        api_key_mode: ProviderMode {
            base_url: "https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions",
            default_model: "qwen-plus",
            protocol: ApiProtocol::OpenAi,
            auth_header: AuthHeader::Bearer,
        },
        token_plan_mode: ProviderMode {
            base_url: "https://token-plan.cn-beijing.maas.aliyuncs.com/apps/anthropic",
            default_model: "qwen-plus",
            protocol: ApiProtocol::Anthropic,
            auth_header: AuthHeader::XApiKey,
        },
    },
    ProviderConfig {
        id: ApiProviderId::Glm,
        label: "智谱 GLM",
        api_key_mode: ProviderMode {
            base_url: "https://open.bigmodel.cn/api/paas/v4/chat/completions",
            default_model: "glm-4.5",
            protocol: ApiProtocol::OpenAi,
            auth_header: AuthHeader::Bearer,
        },
        token_plan_mode: ProviderMode {
            base_url: "https://open.bigmodel.cn/api/anthropic",
            default_model: "glm-4.5",
            protocol: ApiProtocol::Anthropic,
            auth_header: AuthHeader::XApiKey,
        },
    },
    ProviderConfig {
        id: ApiProviderId::Kimi,
        label: "Kimi (Moonshot)",
        api_key_mode: ProviderMode {
            base_url: "https://api.moonshot.cn/v1/chat/completions",
            default_model: "moonshot-v1-8k",
            protocol: ApiProtocol::OpenAi,
            auth_header: AuthHeader::Bearer,
        },
        token_plan_mode: ProviderMode {
            base_url: "https://api.moonshot.cn/anthropic",
            default_model: "moonshot-v1-8k",
            protocol: ApiProtocol::Anthropic,
            auth_header: AuthHeader::XApiKey,
        },
    },
    ProviderConfig {
        id: ApiProviderId::Minimax,
        label: "Minimax",
        api_key_mode: ProviderMode {
            base_url: "https://api.minimax.chat/v1/text/chatcompletion_v2",
            default_model: "MiniMax-Text-01",
            protocol: ApiProtocol::OpenAi,
            auth_header: AuthHeader::Bearer,
        },
        token_plan_mode: ProviderMode {
            base_url: "https://api.minimax.io/anthropic",
            default_model: "MiniMax-Text-01",
            protocol: ApiProtocol::Anthropic,
            auth_header: AuthHeader::XApiKey,
        },
    },
    ProviderConfig {
        id: ApiProviderId::Mimo,
        label: "小米 MiMo",
        api_key_mode: ProviderMode {
            base_url: "https://api.xiaomimimo.com/v1/chat/completions",
            default_model: "MiMo-V2-Flash",
            protocol: ApiProtocol::OpenAi,
            auth_header: AuthHeader::Bearer,
        },
        token_plan_mode: ProviderMode {
            base_url: "https://token-plan-cn.xiaomimimo.com/anthropic",
            default_model: "MiMo-V2-Flash",
            protocol: ApiProtocol::Anthropic,
            auth_header: AuthHeader::XApiKey,
        },
    },
    ProviderConfig {
        id: ApiProviderId::Custom,
        label: "自定义",
        api_key_mode: ProviderMode {
            base_url: "",
            default_model: "",
            protocol: ApiProtocol::OpenAi,
            auth_header: AuthHeader::Bearer,
        },
        token_plan_mode: ProviderMode {
            base_url: "",
            default_model: "",
            protocol: ApiProtocol::OpenAi,
            auth_header: AuthHeader::Bearer,
        },
    },
];

pub fn provider_list() -> &'static [ProviderConfig] {
    &PROVIDERS
}

pub fn provider_config(id: ApiProviderId) -> &'static ProviderConfig {
    provider_list()
        .iter()
        .find(|config| config.id == id)
        .expect("provider id is one of the ten registered vendors")
}

pub fn active_mode(config: &ProviderConfig, auth_method: AuthMethod) -> ProviderMode {
    match auth_method {
        AuthMethod::TokenPlan => config.token_plan_mode,
        AuthMethod::ApiKey => config.api_key_mode,
    }
}

#[derive(Clone, PartialEq, Eq)]
pub struct ResolvedEndpoint {
    pub url: String,
    pub model: String,
    pub protocol: ApiProtocol,
    pub auth_header: AuthHeader,
    pub credential: String,
    pub provider_id: ApiProviderId,
}

impl std::fmt::Debug for ResolvedEndpoint {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let disclosure = crate::redact::credential_disclosure(&self.credential);
        formatter
            .debug_struct("ResolvedEndpoint")
            .field(
                "url",
                &crate::redact::redact_credential(&self.url, &self.credential),
            )
            .field("model", &self.model)
            .field("protocol", &self.protocol)
            .field("auth_header", &self.auth_header)
            .field("credential_length", &disclosure.length)
            .field("credential_prefix", &disclosure.prefix)
            .field("provider_id", &self.provider_id)
            .finish()
    }
}

#[derive(Clone, PartialEq, Eq)]
pub struct AppSettings {
    pub vault_path: String,
    pub api_key: String,
    pub api_token_plan: String,
    pub open_weather_map_api_key: String,
    pub api_provider: ApiProviderId,
    pub api_auth_method: AuthMethod,
    pub api_model: String,
    pub api_base_url: String,
    pub api_enabled: bool,
    pub auto_reasoning: bool,
    pub confidence_threshold: i64,
    pub model_path: String,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            vault_path: String::new(),
            api_key: String::new(),
            api_token_plan: String::new(),
            open_weather_map_api_key: String::new(),
            api_provider: ApiProviderId::Anthropic,
            api_auth_method: AuthMethod::ApiKey,
            api_model: String::new(),
            api_base_url: String::new(),
            api_enabled: false,
            auto_reasoning: false,
            confidence_threshold: 50,
            model_path: String::new(),
        }
    }
}

impl std::fmt::Debug for AppSettings {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("AppSettings")
            .field("vault_path", &self.vault_path)
            .field("api_key", &credential_disclosure(&self.api_key))
            .field(
                "api_token_plan",
                &credential_disclosure(&self.api_token_plan),
            )
            .field(
                "open_weather_map_api_key",
                &credential_disclosure(&self.open_weather_map_api_key),
            )
            .field("api_provider", &self.api_provider)
            .field("api_auth_method", &self.api_auth_method)
            .field("api_model", &self.api_model)
            .field("api_base_url", &self.api_base_url)
            .field("api_enabled", &self.api_enabled)
            .field("auto_reasoning", &self.auto_reasoning)
            .field("confidence_threshold", &self.confidence_threshold)
            .field("model_path", &self.model_path)
            .finish()
    }
}

pub fn resolve_endpoint(settings: &AppSettings) -> ResolvedEndpoint {
    let config = provider_config(settings.api_provider);
    let mode = active_mode(config, settings.api_auth_method);
    let base_url = if settings.api_base_url.is_empty() {
        mode.base_url.to_string()
    } else {
        settings.api_base_url.clone()
    };
    let model = if settings.api_model.is_empty() {
        mode.default_model.to_string()
    } else {
        settings.api_model.clone()
    };
    let credential = match settings.api_auth_method {
        AuthMethod::TokenPlan => settings.api_token_plan.clone(),
        AuthMethod::ApiKey => settings.api_key.clone(),
    };

    let mut url = sanitize_endpoint(&base_url, mode.protocol);
    url = ensure_anthropic_path(&url, mode.protocol);
    if mode.protocol == ApiProtocol::Gemini {
        if let Some(position) = url.find("{model}") {
            let encoded = encode_uri_component(&model);
            url = format!(
                "{}{encoded}{}",
                &url[..position],
                &url[position + "{model}".len()..]
            );
        }
    }
    if mode.auth_header == AuthHeader::QueryKey && !credential.is_empty() {
        let separator = if url.contains('?') { '&' } else { '?' };
        url = format!("{url}{separator}key={}", encode_uri_component(&credential));
    }

    ResolvedEndpoint {
        url,
        model,
        protocol: mode.protocol,
        auth_header: mode.auth_header,
        credential,
        provider_id: settings.api_provider,
    }
}

/// anthropic 协议下，把误填的 OpenAI `/v1` 或 `/v1/chat/completions` 改成 `/anthropic`。
fn sanitize_endpoint(url: &str, protocol: ApiProtocol) -> String {
    if protocol != ApiProtocol::Anthropic {
        return url.to_string();
    }
    if url.contains("/anthropic") || url.contains("/messages") {
        return url.to_string();
    }
    if let Some(stripped) = url.strip_suffix("/v1/chat/completions") {
        return format!("{stripped}/anthropic");
    }
    if url.ends_with("/v1") || url.ends_with("/v1/") {
        let trimmed = url.trim_end_matches('/');
        if let Some(stripped) = trimmed.strip_suffix("/v1") {
            return format!("{stripped}/anthropic");
        }
    }
    url.to_string()
}

/// 厂商给的 anthropic base 通常停在 `/anthropic`，实际请求要到 `/v1/messages`。
fn ensure_anthropic_path(url: &str, protocol: ApiProtocol) -> String {
    if protocol != ApiProtocol::Anthropic {
        return url.to_string();
    }
    if url.ends_with("/v1/messages") {
        return url.to_string();
    }
    format!("{}/v1/messages", url.trim_end_matches('/'))
}

pub fn requires_user_base_url(provider: ApiProviderId, auth_method: AuthMethod) -> bool {
    if provider == ApiProviderId::Custom {
        return true;
    }
    auth_method == AuthMethod::TokenPlan
        && matches!(provider, ApiProviderId::OpenAi | ApiProviderId::Gemini)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BuiltRequest {
    pub headers: Vec<(String, String)>,
    pub body: String,
}

impl BuiltRequest {
    pub fn header(&self, name: &str) -> Option<&str> {
        self.headers
            .iter()
            .find(|(key, _)| key == name)
            .map(|(_, value)| value.as_str())
    }
}

pub fn build_request(resolved: &ResolvedEndpoint, prompt: &str, max_tokens: u32) -> BuiltRequest {
    let mut headers = Vec::new();
    let body = match resolved.protocol {
        ApiProtocol::Anthropic => {
            match resolved.auth_header {
                AuthHeader::XApiKey => {
                    headers.push(("x-api-key".to_string(), resolved.credential.clone()))
                }
                AuthHeader::Bearer => headers.push((
                    "Authorization".to_string(),
                    format!("Bearer {}", resolved.credential),
                )),
                AuthHeader::QueryKey => {}
            }
            headers.push(("anthropic-version".to_string(), "2023-06-01".to_string()));
            headers.push(("Content-Type".to_string(), "application/json".to_string()));
            json!({
                "model": resolved.model,
                "max_tokens": max_tokens,
                "messages": [{ "role": "user", "content": prompt }],
            })
        }
        ApiProtocol::OpenAi => {
            headers.push((
                "Authorization".to_string(),
                format!("Bearer {}", resolved.credential),
            ));
            headers.push(("Content-Type".to_string(), "application/json".to_string()));
            json!({
                "model": resolved.model,
                "max_tokens": max_tokens,
                "messages": [{ "role": "user", "content": prompt }],
            })
        }
        ApiProtocol::Gemini => {
            headers.push(("Content-Type".to_string(), "application/json".to_string()));
            json!({
                "contents": [{ "parts": [{ "text": prompt }] }],
                "generationConfig": { "maxOutputTokens": max_tokens },
            })
        }
    };
    BuiltRequest {
        headers,
        body: body.to_string(),
    }
}

pub fn parse_response_text(protocol: ApiProtocol, data: &Value) -> String {
    let text = match protocol {
        ApiProtocol::Anthropic => data.pointer("/content/0/text"),
        ApiProtocol::OpenAi => data.pointer("/choices/0/message/content"),
        ApiProtocol::Gemini => data.pointer("/candidates/0/content/parts/0/text"),
    };
    match text {
        Some(Value::String(value)) => value.clone(),
        _ => String::new(),
    }
}
