//! egui 企业窗口。中文字体随程序带上，深浅色可以在窗口里切换。

mod model;
mod theme;
mod view;

use std::sync::Arc;

use egui::{FontData, FontDefinitions, FontFamily};

pub use model::{Screen, SessionSnapshot, SetupForm, ShellModel};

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
            .with_title("ComplianceVault - AI 法规合规智能体检系统"),
        ..Default::default()
    };
    eframe::run_native(
        "ComplianceVault - AI 法规合规智能体检系统",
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
        Arc::new(FontData::from_static(include_bytes!("../../../assets/NotoSansCJKsc-Regular.otf"))),
    );
    for family in [FontFamily::Proportional, FontFamily::Monospace] {
        fonts.families.entry(family).or_default().insert(0, "NotoSansCJKsc".to_owned());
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
