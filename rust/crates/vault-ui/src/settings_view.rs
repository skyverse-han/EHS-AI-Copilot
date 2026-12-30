//! 设置对话框。文案是简体中文。十家厂商、API Key 与 Token Plan 都在这里配置。

use egui::{RichText, ScrollArea, TextEdit};
use vault_ai::{ApiProviderId, AuthMethod, SensitiveKey};

use crate::model::ShellModel;
use crate::settings_desk::{
    active_provider_mode, draft_requires_base_url, provider_labels, SettingsTab,
    BASE_URL_REQUIRED_NOTICE, KEYRING_FALLBACK_NOTICE, LEGACY_REENTRY_NOTICE,
};
use crate::theme::Palette;

enum Act {
    None,
    Close,
    Save,
    Tab(SettingsTab),
    Provider(ApiProviderId),
    Auth(AuthMethod),
    Ping,
    ToggleSecret,
    Theme(bool),
}

pub fn show(ctx: &egui::Context, model: &mut ShellModel, palette: Palette) {
    model.poll_settings_ping();
    if !model.settings.open {
        return;
    }
    model.settings.painted.clear();
    let mut open = true;
    let mut action = Act::None;
    egui::Window::new(model.tr("设置"))
        .open(&mut open)
        .default_size([640.0, 680.0])
        .min_size([420.0, 420.0])
        .resizable(true)
        .collapsible(false)
        .show(ctx, |ui| {
            paint(model, "设置");
            ui.horizontal(|ui| {
                tab_button(ui, model, SettingsTab::General, crate::i18n::tr(model.locale, "通用"), &mut action);
                tab_button(ui, model, SettingsTab::Api, crate::i18n::tr(model.locale, "API 配置"), &mut action);
                tab_button(ui, model, SettingsTab::Model, crate::i18n::tr(model.locale, "语义模型"), &mut action);
            });
            ui.separator();
            ScrollArea::vertical().max_height(520.0).show(ui, |ui| {
                match model.settings.tab {
                    SettingsTab::General => general_tab(ui, model, palette, &mut action),
                    SettingsTab::Api => api_tab(ui, model, palette, &mut action),
                    SettingsTab::Model => model_tab(ui, model, palette),
                }
            });
            ui.separator();
            if let Some(error) = model.settings.error.clone() {
                paint(model, &error);
                ui.label(RichText::new(error).color(palette.danger));
            }
            if let Some(notice) = model.settings.notice.clone() {
                paint(model, &notice);
                ui.label(RichText::new(notice).color(palette.success));
            }
            ui.horizontal(|ui| {
                if ui.button(crate::i18n::tr(model.locale, "保存设置")).clicked() {
                    action = Act::Save;
                }
                if ui.button(crate::i18n::tr(model.locale, "关闭")).clicked() {
                    action = Act::Close;
                }
            });
        });
    if !open {
        action = Act::Close;
    }
    apply(model, action);
}

fn tab_button(
    ui: &mut egui::Ui,
    model: &mut ShellModel,
    tab: SettingsTab,
    label: impl AsRef<str>,
    action: &mut Act,
) {
    let label = label.as_ref();
    paint(model, label);
    if ui.selectable_label(model.settings.tab == tab, model.tr(label)).clicked() {
        *action = Act::Tab(tab);
    }
}

fn general_tab(ui: &mut egui::Ui, model: &mut ShellModel, palette: Palette, action: &mut Act) {
    paint(model, "外观模式");
    ui.label(RichText::new(crate::i18n::tr(model.locale, "外观模式")).color(palette.text_secondary));
    ui.horizontal(|ui| {
        if ui.selectable_label(model.dark, crate::i18n::tr(model.locale, "深色")).clicked() {
            *action = Act::Theme(true);
        }
        if ui.selectable_label(!model.dark, crate::i18n::tr(model.locale, "浅色")).clicked() {
            *action = Act::Theme(false);
        }
    });
    ui.add_space(8.0);
    paint(model, "界面语言");
    ui.label(RichText::new(model.tr("界面语言")).color(palette.text_secondary));
    ui.horizontal(|ui| {
        if ui
            .selectable_label(model.locale == crate::i18n::Locale::ZhCn, crate::i18n::tr(model.locale, "简体中文"))
            .clicked()
        {
            model.set_locale(crate::i18n::Locale::ZhCn);
        }
        if ui
            .selectable_label(model.locale == crate::i18n::Locale::En, "English")
            .clicked()
        {
            model.set_locale(crate::i18n::Locale::En);
        }
    });
    ui.add_space(8.0);
    paint(model, "上传文件后自动执行推理");
    ui.checkbox(
        &mut model.settings.draft.auto_reasoning,
        crate::i18n::tr(model.locale, "上传文件后自动执行推理"),
    );
    ui.add_space(8.0);
    paint(model, "置信度阈值");
    ui.label(RichText::new(crate::i18n::tr(model.locale, "置信度阈值")).color(palette.text_secondary));
    let mut threshold = model.settings.draft.confidence_threshold as i32;
    ui.add(egui::Slider::new(&mut threshold, 0..=100).suffix("%"));
    model.settings.draft.confidence_threshold = i64::from(threshold);
    ui.label(
        RichText::new(crate::i18n::tr(model.locale, "低于此置信度的推理结果将标记为「建议人工复核」"))
            .color(palette.text_muted)
            .size(12.0),
    );
}

fn api_tab(ui: &mut egui::Ui, model: &mut ShellModel, palette: Palette, action: &mut Act) {
    paint(model, "启用 API 模式");
    ui.checkbox(&mut model.settings.draft.api_enabled, crate::i18n::tr(model.locale, "启用 API 模式"));
    ui.label(
        RichText::new(crate::i18n::tr(model.locale, "启用后将使用外部 API 进行推理"))
            .color(palette.text_muted)
            .size(12.0),
    );

    if !model.settings.keyring_available {
        paint(model, KEYRING_FALLBACK_NOTICE);
        ui.label(RichText::new(model.tr(KEYRING_FALLBACK_NOTICE)).color(palette.warning));
    } else {
        let line = model.trf(
            "密钥保存在操作系统密钥环（{}）",
            &[model.keyring_service_name().to_string()],
        );
        paint(model, &line);
        ui.label(RichText::new(line).color(palette.text_muted).size(12.0));
    }
    if !model.settings.secrets_needing_reentry.is_empty() {
        paint(model, LEGACY_REENTRY_NOTICE);
        ui.label(RichText::new(model.tr(LEGACY_REENTRY_NOTICE)).color(palette.warning));
        let needing = model.settings.secrets_needing_reentry.clone();
        for key in needing {
            let line = model.trf(
                "请重新输入{}",
                &[crate::i18n::tr(model.locale, sensitive_label(key))],
            );
            paint(model, &line);
            ui.label(RichText::new(line).color(palette.warning).size(12.0));
        }
    }
    if !model.settings.plaintext_secrets.is_empty() && !model.settings.keyring_available {
        paint(model, "当前密钥以明文保存在本机设置中");
        ui.label(
            RichText::new(crate::i18n::tr(model.locale, "当前密钥以明文保存在本机设置中"))
                .color(palette.warning)
                .size(12.0),
        );
    }

    ui.add_space(8.0);
    paint(model, "API 提供商");
    ui.label(RichText::new(crate::i18n::tr(model.locale, "API 提供商")).color(palette.text_secondary));
    let current = crate::i18n::tr(model.locale, provider_config_label(model.settings.draft.api_provider));
    for (_, label) in provider_labels() {
        paint(model, label);
    }
    egui::ComboBox::from_id_salt("api-provider")
        .selected_text(current)
        .width(ui.available_width())
        .show_ui(ui, |ui| {
            for (id, label) in provider_labels() {
                if ui
                    .selectable_label(model.settings.draft.api_provider == id, label)
                    .clicked()
                {
                    *action = Act::Provider(id);
                }
            }
        });

    ui.add_space(8.0);
    paint(model, "鉴权方式");
    ui.label(RichText::new(crate::i18n::tr(model.locale, "鉴权方式")).color(palette.text_secondary));
    ui.horizontal(|ui| {
        paint(model, "API Key");
        if ui
            .selectable_label(
                model.settings.draft.api_auth_method == AuthMethod::ApiKey,
                "API Key",
            )
            .clicked()
        {
            *action = Act::Auth(AuthMethod::ApiKey);
        }
        paint(model, "Token Plan（套餐令牌）");
        if ui
            .selectable_label(
                model.settings.draft.api_auth_method == AuthMethod::TokenPlan,
                crate::i18n::tr(model.locale, "Token Plan（套餐令牌）"),
            )
            .clicked()
        {
            *action = Act::Auth(AuthMethod::TokenPlan);
        }
    });

    let mode = active_provider_mode(&model.settings.draft);
    ui.add_space(8.0);
    paint(model, "模型名");
    ui.label(RichText::new(crate::i18n::tr(model.locale, "模型名")).color(palette.text_secondary));
    let model_hint = if mode.default_model.is_empty() {
        crate::i18n::tr(model.locale, "请输入模型名")
    } else {
        mode.default_model.to_string()
    };
    ui.add(
        TextEdit::singleline(&mut model.settings.draft.api_model)
            .hint_text(model_hint)
            .desired_width(f32::INFINITY),
    );
    ui.label(
        RichText::new(crate::i18n::tr(model.locale, "留空则使用上方占位符所示的官方默认模型"))
            .color(palette.text_muted)
            .size(12.0),
    );

    ui.add_space(8.0);
    paint(model, "Base URL");
    ui.label(RichText::new("Base URL").color(palette.text_secondary));
    let url_hint = if mode.base_url.is_empty() {
        crate::i18n::tr(model.locale, "请填写端点 URL")
    } else {
        mode.base_url.to_string()
    };
    ui.add(
        TextEdit::singleline(&mut model.settings.draft.api_base_url)
            .hint_text(url_hint)
            .desired_width(f32::INFINITY),
    );
    if draft_requires_base_url(&model.settings.draft) && model.settings.draft.api_base_url.trim().is_empty()
    {
        paint(model, BASE_URL_REQUIRED_NOTICE);
        ui.label(RichText::new(BASE_URL_REQUIRED_NOTICE).color(palette.warning).size(12.0));
    } else if !draft_requires_base_url(&model.settings.draft)
        && model.settings.draft.api_base_url.trim().is_empty()
    {
        paint(model, "已使用官方端点，留空即可");
        ui.label(
            RichText::new(crate::i18n::tr(model.locale, "已使用官方端点，留空即可"))
                .color(palette.success)
                .size(12.0),
        );
    }
    ui.label(
        RichText::new(crate::i18n::tr(model.locale, "留空则使用上方占位符所示的官方默认端点"))
            .color(palette.text_muted)
            .size(12.0),
    );

    ui.add_space(8.0);
    let credential_label = if model.settings.draft.api_auth_method == AuthMethod::TokenPlan {
        crate::i18n::tr(model.locale, "Token Plan 令牌")
    } else {
        "API Key".to_string()
    };
    paint(model, credential_label.clone());
    ui.label(RichText::new(credential_label).color(palette.text_secondary));
    let password = !model.settings.show_credential;
    if model.settings.draft.api_auth_method == AuthMethod::TokenPlan {
        ui.add(
            TextEdit::singleline(&mut model.settings.draft.api_token_plan)
                .password(password)
                .hint_text(crate::i18n::tr(model.locale, "套餐令牌..."))
                .desired_width(f32::INFINITY),
        );
        if model.settings_need_reentry(SensitiveKey::ApiTokenPlan) {
            paint(model, "请重新输入 Token Plan 令牌");
            ui.label(
                RichText::new(crate::i18n::tr(model.locale, "请重新输入 Token Plan 令牌"))
                    .color(palette.warning)
                    .size(12.0),
            );
        }
    } else {
        ui.add(
            TextEdit::singleline(&mut model.settings.draft.api_key)
                .password(password)
                .hint_text("sk-...")
                .desired_width(f32::INFINITY),
        );
        if model.settings_need_reentry(SensitiveKey::ApiKey) {
            paint(model, "请重新输入 API Key");
            ui.label(
                RichText::new(crate::i18n::tr(model.locale, "请重新输入 API Key"))
                    .color(palette.warning)
                    .size(12.0),
            );
        }
    }
    let toggle = if model.settings.show_credential {
        crate::i18n::tr(model.locale, "隐藏令牌")
    } else {
        crate::i18n::tr(model.locale, "显示令牌")
    };
    if ui.button(toggle).clicked() {
        *action = Act::ToggleSecret;
    }
    ui.label(
        RichText::new(crate::i18n::tr(model.locale, "凭证仅存储在本地，不会上传到任何服务器。"))
            .color(palette.text_muted)
            .size(12.0),
    );

    ui.add_space(8.0);
    let ping_label = if model.settings.testing {
        crate::i18n::tr(model.locale, "测试中…")
    } else {
        crate::i18n::tr(model.locale, "测试连接")
    };
    paint(model, ping_label.clone());
    if ui.button(ping_label).clicked() && !model.settings.testing {
        *action = Act::Ping;
    }
    ui.label(
        RichText::new(model.trf(
            "连通测试超时 {} 秒，推理超时 {} 秒。",
            &[
                model.ping_timeout_secs().to_string(),
                model.reasoning_timeout_secs().to_string(),
            ],
        ))
        .color(palette.text_muted)
        .size(12.0),
    );
    paint(
        model,
        &format!(
            "连通测试超时 {} 秒，推理超时 {} 秒。",
            model.ping_timeout_secs(),
            model.reasoning_timeout_secs()
        ),
    );
    if let Some(result) = model.settings.test_result.clone() {
        let line = if result.success {
            model.trf("✓ 连接成功 · {}ms", &[result.latency_ms.to_string()])
        } else {
            model.trf(
                "✗ 连接失败 · HTTP {} · {}",
                &[
                    if result.http_status == 0 {
                        "N/A".to_string()
                    } else {
                        result.http_status.to_string()
                    },
                    result.error.unwrap_or(result.status_text),
                ],
            )
        };
        paint(model, &line);
        ui.label(RichText::new(line).color(if result.success {
            palette.success
        } else {
            palette.danger
        }));
    }

    ui.add_space(12.0);
    ui.separator();
    paint(model, "天气服务配置（OpenWeatherMap）");
    ui.label(RichText::new(crate::i18n::tr(model.locale, "天气服务配置（OpenWeatherMap）")).color(palette.text_heading));
    paint(model, "OpenWeatherMap API Key");
    ui.label(RichText::new("OpenWeatherMap API Key").color(palette.text_secondary));
    ui.add(
        TextEdit::singleline(&mut model.settings.draft.open_weather_map_api_key)
            .password(password)
            .hint_text(crate::i18n::tr(model.locale, "输入 OpenWeatherMap API Key..."))
            .desired_width(f32::INFINITY),
    );
    if model.settings_need_reentry(SensitiveKey::OpenWeatherMapApiKey) {
        paint(model, "请重新输入 OpenWeatherMap API Key");
        ui.label(
            RichText::new(crate::i18n::tr(model.locale, "请重新输入 OpenWeatherMap API Key"))
                .color(palette.warning)
                .size(12.0),
        );
    }
    ui.label(
        RichText::new(crate::i18n::tr(model.locale, "用于危险作业许可管理模块的天气数据获取。"))
            .color(palette.text_muted)
            .size(12.0),
    );
}

fn model_tab(ui: &mut egui::Ui, model: &mut ShellModel, palette: Palette) {
    let status = model.embedding_status();
    paint(model, "模型状态");
    ui.label(RichText::new(crate::i18n::tr(model.locale, "模型状态")).color(palette.text_heading));
    paint(model, "模型未加载");
    ui.label(RichText::new(crate::i18n::tr(model.locale, "模型未加载")).color(palette.danger));
    paint(model, &status.reason);
    ui.label(RichText::new(model.tr(&status.reason)).color(palette.danger).size(12.0));
    let code = model.trf("错误码 {}", &[model.embedding_error_code().to_string()]);
    paint(model, &code);
    ui.label(RichText::new(code).color(palette.danger).size(12.0));
    if !status.path.is_empty() {
        let path = model.trf("路径: {}", &[status.path.clone()]);
        paint(model, &path);
        ui.label(RichText::new(path).color(palette.text_muted).size(12.0));
    }
    ui.add_space(8.0);
    paint(model, "模型文件路径");
    ui.label(RichText::new(crate::i18n::tr(model.locale, "模型文件路径")).color(palette.text_secondary));
    ui.add(
        TextEdit::singleline(&mut model.settings.draft.model_path)
            .hint_text("all-MiniLM-L6-v2/model.onnx")
            .desired_width(f32::INFINITY),
    );
    ui.label(
        RichText::new(crate::i18n::tr(model.locale, "本地向量仍然不可用。关键词检索不依赖这份模型文件。"))
            .color(palette.text_muted)
            .size(12.0),
    );
}

fn apply(model: &mut ShellModel, action: Act) {
    match action {
        Act::None => {}
        Act::Close => model.close_settings(),
        Act::Save => {
            let _ = model.save_settings_from_draft();
        }
        Act::Tab(tab) => model.set_settings_tab(tab),
        Act::Provider(id) => model.select_provider(id),
        Act::Auth(method) => model.select_auth_method(method),
        Act::Ping => model.start_api_ping(),
        Act::ToggleSecret => model.settings.show_credential = !model.settings.show_credential,
        Act::Theme(dark) => model.set_theme(dark),
    }
}

fn paint(model: &mut ShellModel, line: impl AsRef<str>) {
    model.settings.painted.push(line.as_ref().to_string());
}

fn provider_config_label(id: ApiProviderId) -> &'static str {
    provider_labels()
        .into_iter()
        .find(|(provider, _)| *provider == id)
        .map(|(_, label)| label)
        .unwrap_or("自定义")
}

fn sensitive_label(key: SensitiveKey) -> &'static str {
    match key {
        SensitiveKey::ApiKey => " API Key",
        SensitiveKey::ApiTokenPlan => " Token Plan 令牌",
        SensitiveKey::OpenWeatherMapApiKey => " OpenWeatherMap API Key",
    }
}
