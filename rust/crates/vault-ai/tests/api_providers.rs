use serde_json::json;
use vault_ai::{
    build_request, parse_response_text, provider_config, provider_list, requires_user_base_url,
    resolve_endpoint, ApiProtocol, ApiProviderId, AppSettings, AuthHeader, AuthMethod,
    ResolvedEndpoint,
};

fn settings(provider: ApiProviderId, auth: AuthMethod) -> AppSettings {
    AppSettings {
        api_provider: provider,
        api_auth_method: auth,
        ..AppSettings::default()
    }
}

#[test]
fn ten_providers_keep_url_protocol_auth_and_both_modes() {
    let expected = [
        (
            ApiProviderId::Anthropic,
            "Anthropic Claude",
            "https://api.anthropic.com/v1/messages",
            "claude-sonnet-4-20250514",
            ApiProtocol::Anthropic,
            AuthHeader::XApiKey,
            "https://api.anthropic.com/v1/messages",
            ApiProtocol::Anthropic,
            AuthHeader::XApiKey,
        ),
        (
            ApiProviderId::OpenAi,
            "OpenAI GPT",
            "https://api.openai.com/v1/chat/completions",
            "gpt-4o",
            ApiProtocol::OpenAi,
            AuthHeader::Bearer,
            "",
            ApiProtocol::OpenAi,
            AuthHeader::Bearer,
        ),
        (
            ApiProviderId::Gemini,
            "Google Gemini",
            "https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent",
            "gemini-1.5-flash",
            ApiProtocol::Gemini,
            AuthHeader::QueryKey,
            "",
            ApiProtocol::OpenAi,
            AuthHeader::Bearer,
        ),
        (
            ApiProviderId::Deepseek,
            "Deepseek 深度求索",
            "https://api.deepseek.com/v1/chat/completions",
            "deepseek-chat",
            ApiProtocol::OpenAi,
            AuthHeader::Bearer,
            "https://api.deepseek.com/anthropic",
            ApiProtocol::Anthropic,
            AuthHeader::XApiKey,
        ),
        (
            ApiProviderId::Qwen,
            "通义千问 Qwen",
            "https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions",
            "qwen-plus",
            ApiProtocol::OpenAi,
            AuthHeader::Bearer,
            "https://token-plan.cn-beijing.maas.aliyuncs.com/apps/anthropic",
            ApiProtocol::Anthropic,
            AuthHeader::XApiKey,
        ),
        (
            ApiProviderId::Glm,
            "智谱 GLM",
            "https://open.bigmodel.cn/api/paas/v4/chat/completions",
            "glm-4.5",
            ApiProtocol::OpenAi,
            AuthHeader::Bearer,
            "https://open.bigmodel.cn/api/anthropic",
            ApiProtocol::Anthropic,
            AuthHeader::XApiKey,
        ),
        (
            ApiProviderId::Kimi,
            "Kimi (Moonshot)",
            "https://api.moonshot.cn/v1/chat/completions",
            "moonshot-v1-8k",
            ApiProtocol::OpenAi,
            AuthHeader::Bearer,
            "https://api.moonshot.cn/anthropic",
            ApiProtocol::Anthropic,
            AuthHeader::XApiKey,
        ),
        (
            ApiProviderId::Minimax,
            "Minimax",
            "https://api.minimax.chat/v1/text/chatcompletion_v2",
            "MiniMax-Text-01",
            ApiProtocol::OpenAi,
            AuthHeader::Bearer,
            "https://api.minimax.io/anthropic",
            ApiProtocol::Anthropic,
            AuthHeader::XApiKey,
        ),
        (
            ApiProviderId::Mimo,
            "小米 MiMo",
            "https://api.xiaomimimo.com/v1/chat/completions",
            "MiMo-V2-Flash",
            ApiProtocol::OpenAi,
            AuthHeader::Bearer,
            "https://token-plan-cn.xiaomimimo.com/anthropic",
            ApiProtocol::Anthropic,
            AuthHeader::XApiKey,
        ),
        (
            ApiProviderId::Custom,
            "自定义",
            "",
            "",
            ApiProtocol::OpenAi,
            AuthHeader::Bearer,
            "",
            ApiProtocol::OpenAi,
            AuthHeader::Bearer,
        ),
    ];
    assert_eq!(provider_list().len(), 10);
    for (index, item) in expected.iter().enumerate() {
        let config = provider_list()[index];
        assert_eq!(config.id, item.0);
        assert_eq!(provider_config(item.0).label, item.1);
        assert_eq!(config.api_key_mode.base_url, item.2);
        assert_eq!(config.api_key_mode.default_model, item.3);
        assert_eq!(config.api_key_mode.protocol, item.4);
        assert_eq!(config.api_key_mode.auth_header, item.5);
        assert_eq!(config.token_plan_mode.base_url, item.6);
        assert_eq!(config.token_plan_mode.default_model, item.3);
        assert_eq!(config.token_plan_mode.protocol, item.7);
        assert_eq!(config.token_plan_mode.auth_header, item.8);
    }
}

#[test]
fn glm_token_plan_uses_anthropic_endpoint_and_token() {
    let mut input = settings(ApiProviderId::Glm, AuthMethod::TokenPlan);
    input.api_token_plan = "tp-abc".to_string();
    let resolved = resolve_endpoint(&input);
    assert_eq!(
        resolved.url,
        "https://open.bigmodel.cn/api/anthropic/v1/messages"
    );
    assert_eq!(resolved.protocol, ApiProtocol::Anthropic);
    assert_eq!(resolved.auth_header, AuthHeader::XApiKey);
    assert_eq!(resolved.credential, "tp-abc");
}

#[test]
fn glm_api_key_uses_openai_endpoint_and_key() {
    let mut input = settings(ApiProviderId::Glm, AuthMethod::ApiKey);
    input.api_key = "sk-xyz".to_string();
    let resolved = resolve_endpoint(&input);
    assert_eq!(
        resolved.url,
        "https://open.bigmodel.cn/api/paas/v4/chat/completions"
    );
    assert_eq!(resolved.protocol, ApiProtocol::OpenAi);
    assert_eq!(resolved.auth_header, AuthHeader::Bearer);
    assert_eq!(resolved.credential, "sk-xyz");
}

#[test]
fn mimo_api_key_uses_xiaomi_endpoint() {
    let mut input = settings(ApiProviderId::Mimo, AuthMethod::ApiKey);
    input.api_key = "k".to_string();
    let resolved = resolve_endpoint(&input);
    assert_eq!(
        resolved.url,
        "https://api.xiaomimimo.com/v1/chat/completions"
    );
}

#[test]
fn mimo_token_plan_uses_anthropic_endpoint() {
    let mut input = settings(ApiProviderId::Mimo, AuthMethod::TokenPlan);
    input.api_token_plan = "tok_xxx".to_string();
    let resolved = resolve_endpoint(&input);
    assert_eq!(
        resolved.url,
        "https://token-plan-cn.xiaomimimo.com/anthropic/v1/messages"
    );
    assert_eq!(resolved.protocol, ApiProtocol::Anthropic);
    assert_eq!(resolved.auth_header, AuthHeader::XApiKey);
}

#[test]
fn deepseek_qwen_minimax_and_kimi_token_plans_append_messages() {
    let cases = [
        (
            ApiProviderId::Deepseek,
            "https://api.deepseek.com/anthropic/v1/messages",
        ),
        (
            ApiProviderId::Qwen,
            "https://token-plan.cn-beijing.maas.aliyuncs.com/apps/anthropic/v1/messages",
        ),
        (
            ApiProviderId::Minimax,
            "https://api.minimax.io/anthropic/v1/messages",
        ),
        (
            ApiProviderId::Kimi,
            "https://api.moonshot.cn/anthropic/v1/messages",
        ),
    ];
    for (provider, url) in cases {
        let mut input = settings(provider, AuthMethod::TokenPlan);
        input.api_token_plan = "tok_xxx".to_string();
        let resolved = resolve_endpoint(&input);
        assert_eq!(resolved.url, url);
        assert_eq!(resolved.protocol, ApiProtocol::Anthropic);
        assert_eq!(resolved.auth_header, AuthHeader::XApiKey);
    }
}

#[test]
fn gemini_api_key_substitutes_model_and_query_key() {
    let mut input = settings(ApiProviderId::Gemini, AuthMethod::ApiKey);
    input.api_key = "secretkey".to_string();
    input.api_model = "gemini-1.5-flash".to_string();
    let resolved = resolve_endpoint(&input);
    assert!(resolved
        .url
        .contains("models/gemini-1.5-flash:generateContent"));
    assert!(resolved.url.contains("key=secretkey"));
    assert_eq!(resolved.auth_header, AuthHeader::QueryKey);
}

#[test]
fn gemini_encodes_model_and_key_and_keeps_existing_query() {
    let mut input = settings(ApiProviderId::Gemini, AuthMethod::ApiKey);
    input.api_key = "a+b c/d".to_string();
    input.api_model = "gemini flash".to_string();
    input.api_base_url = "https://example.test/models/{model}:generateContent?alt=json".to_string();
    let resolved = resolve_endpoint(&input);
    assert!(resolved
        .url
        .contains("models/gemini%20flash:generateContent"));
    assert!(resolved.url.contains("alt=json&key=a%2Bb%20c%2Fd"));
}

#[test]
fn base_url_and_model_override_provider_defaults() {
    let mut input = settings(ApiProviderId::Glm, AuthMethod::ApiKey);
    input.api_key = "k".to_string();
    input.api_base_url = "https://proxy.example.com/v1".to_string();
    let resolved = resolve_endpoint(&input);
    assert_eq!(resolved.url, "https://proxy.example.com/v1");

    input.api_base_url.clear();
    input.api_model = "glm-4-plus".to_string();
    let resolved = resolve_endpoint(&input);
    assert_eq!(resolved.model, "glm-4-plus");
}

#[test]
fn requires_user_base_url_matches_settings_cases() {
    let true_cases = [
        (ApiProviderId::Custom, AuthMethod::ApiKey),
        (ApiProviderId::Custom, AuthMethod::TokenPlan),
        (ApiProviderId::OpenAi, AuthMethod::TokenPlan),
        (ApiProviderId::Gemini, AuthMethod::TokenPlan),
    ];
    let false_cases = [
        (ApiProviderId::Glm, AuthMethod::TokenPlan),
        (ApiProviderId::Kimi, AuthMethod::TokenPlan),
        (ApiProviderId::Mimo, AuthMethod::TokenPlan),
        (ApiProviderId::Qwen, AuthMethod::TokenPlan),
        (ApiProviderId::Minimax, AuthMethod::TokenPlan),
        (ApiProviderId::Deepseek, AuthMethod::TokenPlan),
        (ApiProviderId::Anthropic, AuthMethod::ApiKey),
        (ApiProviderId::OpenAi, AuthMethod::ApiKey),
    ];
    for (provider, method) in true_cases {
        assert!(
            requires_user_base_url(provider, method),
            "{provider:?} {method:?}"
        );
    }
    for (provider, method) in false_cases {
        assert!(
            !requires_user_base_url(provider, method),
            "{provider:?} {method:?}"
        );
    }
}

#[test]
fn build_request_matches_each_protocol() {
    let anthropic = ResolvedEndpoint {
        url: "https://open.bigmodel.cn/api/anthropic".to_string(),
        model: "glm-4.5".to_string(),
        protocol: ApiProtocol::Anthropic,
        auth_header: AuthHeader::XApiKey,
        credential: "tp-abc".to_string(),
        provider_id: ApiProviderId::Glm,
    };
    let built = build_request(&anthropic, "你好", 1024);
    assert_eq!(built.header("x-api-key"), Some("tp-abc"));
    assert_eq!(built.header("anthropic-version"), Some("2023-06-01"));
    assert_eq!(built.header("Content-Type"), Some("application/json"));
    let parsed: serde_json::Value = serde_json::from_str(&built.body).unwrap();
    assert_eq!(parsed["model"], "glm-4.5");
    assert_eq!(parsed["max_tokens"], 1024);
    assert_eq!(
        parsed["messages"],
        json!([{ "role": "user", "content": "你好" }])
    );

    let openai = ResolvedEndpoint {
        url: "https://api.openai.com/v1/chat/completions".to_string(),
        model: "gpt-4o".to_string(),
        protocol: ApiProtocol::OpenAi,
        auth_header: AuthHeader::Bearer,
        credential: "sk-test".to_string(),
        provider_id: ApiProviderId::OpenAi,
    };
    let built = build_request(&openai, "hello", 512);
    assert_eq!(built.header("Authorization"), Some("Bearer sk-test"));
    assert_eq!(built.header("Content-Type"), Some("application/json"));
    let parsed: serde_json::Value = serde_json::from_str(&built.body).unwrap();
    assert_eq!(parsed["model"], "gpt-4o");
    assert_eq!(parsed["max_tokens"], 512);
    assert_eq!(
        parsed["messages"],
        json!([{ "role": "user", "content": "hello" }])
    );

    let gemini = ResolvedEndpoint {
        url: "https://generativelanguage.googleapis.com/v1beta/models/gemini-1.5-flash:generateContent?key=secretkey".to_string(),
        model: "gemini-1.5-flash".to_string(),
        protocol: ApiProtocol::Gemini,
        auth_header: AuthHeader::QueryKey,
        credential: "secretkey".to_string(),
        provider_id: ApiProviderId::Gemini,
    };
    let built = build_request(&gemini, "hi", 256);
    assert_eq!(built.header("Authorization"), None);
    assert_eq!(built.header("x-api-key"), None);
    assert_eq!(built.header("Content-Type"), Some("application/json"));
    let parsed: serde_json::Value = serde_json::from_str(&built.body).unwrap();
    assert_eq!(parsed["contents"][0]["parts"][0]["text"], "hi");
    assert_eq!(parsed["generationConfig"]["maxOutputTokens"], 256);
}

#[test]
fn parse_response_text_reads_each_protocol_and_missing_fields() {
    assert_eq!(
        parse_response_text(
            ApiProtocol::Anthropic,
            &json!({ "content": [{ "text": "A" }] })
        ),
        "A"
    );
    assert_eq!(
        parse_response_text(
            ApiProtocol::OpenAi,
            &json!({ "choices": [{ "message": { "content": "B" } }] })
        ),
        "B"
    );
    assert_eq!(
        parse_response_text(
            ApiProtocol::Gemini,
            &json!({ "candidates": [{ "content": { "parts": [{ "text": "C" }] } }] })
        ),
        "C"
    );
    assert_eq!(parse_response_text(ApiProtocol::Anthropic, &json!({})), "");
    assert_eq!(parse_response_text(ApiProtocol::OpenAi, &json!({})), "");
    assert_eq!(parse_response_text(ApiProtocol::Gemini, &json!({})), "");
    assert_eq!(
        parse_response_text(ApiProtocol::Anthropic, &serde_json::Value::Null),
        ""
    );
}

#[test]
fn anthropic_urls_are_rewritten_and_openai_urls_are_left_alone() {
    let cases = [
        (
            ApiProviderId::Mimo,
            AuthMethod::TokenPlan,
            "https://token-plan-cn.xiaomimimo.com/v1",
            "https://token-plan-cn.xiaomimimo.com/anthropic/v1/messages",
            ApiProtocol::Anthropic,
        ),
        (
            ApiProviderId::Mimo,
            AuthMethod::TokenPlan,
            "https://token-plan-cn.xiaomimimo.com/v1/",
            "https://token-plan-cn.xiaomimimo.com/anthropic/v1/messages",
            ApiProtocol::Anthropic,
        ),
        (
            ApiProviderId::Deepseek,
            AuthMethod::TokenPlan,
            "https://api.deepseek.com/v1/chat/completions",
            "https://api.deepseek.com/anthropic/v1/messages",
            ApiProtocol::Anthropic,
        ),
        (
            ApiProviderId::Kimi,
            AuthMethod::TokenPlan,
            "https://api.moonshot.cn/v1",
            "https://api.moonshot.cn/anthropic/v1/messages",
            ApiProtocol::Anthropic,
        ),
        (
            ApiProviderId::Mimo,
            AuthMethod::TokenPlan,
            "https://token-plan-cn.xiaomimimo.com/anthropic",
            "https://token-plan-cn.xiaomimimo.com/anthropic/v1/messages",
            ApiProtocol::Anthropic,
        ),
        (
            ApiProviderId::Anthropic,
            AuthMethod::ApiKey,
            "https://api.anthropic.com/v1/messages",
            "https://api.anthropic.com/v1/messages",
            ApiProtocol::Anthropic,
        ),
        (
            ApiProviderId::Glm,
            AuthMethod::TokenPlan,
            "https://open.bigmodel.cn/api/anthropic/v1/messages",
            "https://open.bigmodel.cn/api/anthropic/v1/messages",
            ApiProtocol::Anthropic,
        ),
        (
            ApiProviderId::Custom,
            AuthMethod::ApiKey,
            "https://my-proxy.example.com/v1",
            "https://my-proxy.example.com/v1",
            ApiProtocol::OpenAi,
        ),
        (
            ApiProviderId::Custom,
            AuthMethod::ApiKey,
            "https://my-proxy.example.com/v1/",
            "https://my-proxy.example.com/v1/",
            ApiProtocol::OpenAi,
        ),
    ];
    for (provider, method, base_url, expected, protocol) in cases {
        let mut input = settings(provider, method);
        input.api_key = "sk-xxx".to_string();
        input.api_token_plan = "tok_xxx".to_string();
        input.api_model = "gpt-4o".to_string();
        input.api_base_url = base_url.to_string();
        let resolved = resolve_endpoint(&input);
        assert_eq!(resolved.url, expected, "{base_url}");
        assert_eq!(resolved.protocol, protocol);
    }
}

#[test]
fn debug_output_does_not_include_the_full_secret() {
    let mut input = settings(ApiProviderId::Gemini, AuthMethod::ApiKey);
    input.api_key = "secret-UNIQUE-tail".to_string();
    let rendered = format!("{:?}", resolve_endpoint(&input));
    assert!(rendered.contains("credential_prefix"));
    assert!(rendered.contains("secr"));
    assert!(!rendered.contains("UNIQUE"));
    let settings_debug = format!("{input:?}");
    assert!(!settings_debug.contains("UNIQUE"));
}
