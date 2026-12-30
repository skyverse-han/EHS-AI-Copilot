//! egui 企业窗口、法规工作台、文档导入、报告、Excel、Vault、备份、法规版本、风险整改、危险作业许可、安全培训与模型设置。
//! 中文字体随程序带上，深浅色可以在窗口里切换。

mod desk;
mod export_desk;
mod i18n;
mod model_http;
mod export_view;
mod import;
mod import_view;
mod model;
mod permit_desk;
mod permit_view;
mod regulations_desk;
mod regulations_view;
mod report_md;
mod risk_desk;
mod risk_view;
mod settings_desk;
mod settings_view;
mod training_desk;
mod training_view;

#[cfg(test)]
mod permit_ui_tests;
#[cfg(test)]
mod risk_ui_tests;
#[cfg(test)]
mod settings_ui_tests;
#[cfg(test)]
mod training_ui_tests;
#[cfg(test)]
mod window_gaps_tests;
#[cfg(test)]
mod library_gaps_tests;
mod theme;
mod view;
mod workbench;

use std::sync::Arc;

use egui::{FontData, FontDefinitions, FontFamily};

pub use desk::{
    visible_row_range, CategoryChoice, ManualJudgment, NavigationTicket, ReasoningLogLine,
    RegulationSummary, SearchHit, ARTICLE_ROW_HEIGHT, COMPACT_MAX_WIDTH, SCORE_DISCLAIMER,
};
pub use export_desk::{ExportPane, SavedReport, SuggestionLine};
pub use import::ArticleRecord;
pub use i18n::Locale;
pub use model::{CompactPane, Screen, SessionSnapshot, SetupForm, ShellModel};
pub use risk_desk::RiskStep;
pub use report_md::{parse_report_markdown, ReportBlock};
pub use settings_desk::SettingsTab;

pub fn run() -> eframe::Result<()> {
    let user_data = vault_session::resolve_user_data_dir().unwrap_or_else(|error| {
        eprintln!("{error}");
        std::process::exit(1);
    });
    std::fs::create_dir_all(&user_data).ok();
    let options = eframe::NativeOptions {
        viewport: egui::ViewportBuilder::default()
            .with_inner_size([1100.0, 760.0])
            .with_min_inner_size([360.0, 360.0])
            .with_title("EHS management system"),
        ..Default::default()
    };
    eframe::run_native(
        "EHS management system",
        options,
        Box::new(move |cc| {
            install_cjk_font(&cc.egui_ctx);
            let model = ShellModel::boot(&user_data).unwrap_or_else(|error| {
                eprintln!("{error}");
                std::process::exit(1);
            });
            Ok(Box::new(ShellApp { model }))
        }),
    )
}

fn install_cjk_font(ctx: &egui::Context) {
    let mut fonts = FontDefinitions::default();
    fonts.font_data.insert(
        "NotoSansCJKsc".to_owned(),
        Arc::new(FontData::from_static(include_bytes!(
            "../../../assets/NotoSansCJKsc-Regular.otf"
        ))),
    );
    for family in [FontFamily::Proportional, FontFamily::Monospace] {
        fonts
            .families
            .entry(family)
            .or_default()
            .insert(0, "NotoSansCJKsc".to_owned());
    }
    ctx.set_fonts(fonts);
}

struct ShellApp {
    model: ShellModel,
}

impl eframe::App for ShellApp {
    fn update(&mut self, ctx: &egui::Context, _frame: &mut eframe::Frame) {
        view::show(ctx, &mut self.model);
    }
}

/// 无窗口跑一帧，用来确认条款表只画出可见行。
pub fn drive_frame(model: &mut ShellModel, width: f32, height: f32) {
    let _ = drive_frame_texts(model, width, height);
}

/// 跑一帧并收集仍落在窗口内的可见文字。
pub fn drive_frame_texts(model: &mut ShellModel, width: f32, height: f32) -> Vec<String> {
    let ctx = egui::Context::default();
    install_cjk_font(&ctx);
    let mut raw = egui::RawInput::default();
    let screen = egui::Rect::from_min_size(egui::Pos2::ZERO, egui::vec2(width, height));
    raw.screen_rect = Some(screen);
    raw.predicted_dt = 1.0 / 60.0;
    let output = ctx.run(raw, |ctx| view::show(ctx, model));
    let mut texts = Vec::new();
    for clipped in output.shapes {
        collect_visible_text(&clipped.shape, clipped.clip_rect, screen, &mut texts);
    }
    texts
}

fn collect_visible_text(
    shape: &egui::Shape,
    clip: egui::Rect,
    screen: egui::Rect,
    texts: &mut Vec<String>,
) {
    match shape {
        egui::Shape::Vec(shapes) => {
            for child in shapes {
                collect_visible_text(child, clip, screen, texts);
            }
        }
        egui::Shape::Text(text) => {
            let bounds = text.galley.rect.translate(text.pos.to_vec2());
            if bounds.intersects(clip) && bounds.intersects(screen) {
                texts.push(text.galley.text().to_owned());
            }
        }
        _ => {}
    }
}
