//! 三个企业屏幕：创建、选择、配置丢失后从目录恢复。不画法规、风险、许可、培训工作台。

use egui::{Color32, CornerRadius, Frame, RichText, Stroke, TextEdit};

use crate::model::{Screen, ShellModel, INDUSTRIES, UNAVAILABLE_FEATURES};
use crate::theme::Palette;

pub fn show(ctx: &egui::Context, model: &mut ShellModel) {
    let palette = if model.is_dark() { Palette::dark() } else { Palette::light() };
    ctx.set_visuals(palette.visuals());
    egui::CentralPanel::default().show(ctx, |ui| {
        ui.horizontal(|ui| {
            ui.label(RichText::new("EHS management system").color(palette.text_heading).strong());
            ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                let label = if model.is_dark() { "使用浅色" } else { "使用深色" };
                if ui.button(label).clicked() {
                    model.toggle_theme();
                }
            });
        });
        ui.add_space(12.0);
        ui.vertical_centered(|ui| {
            ui.set_max_width(560.0);
            card(ui, palette, |ui| match model.screen() {
                Screen::Setup => setup_screen(ui, model, palette, model.startup_kind() == "first_time" && !model.creating),
                Screen::Selection => list_screen(ui, model, palette, false),
                Screen::Recovery => list_screen(ui, model, palette, true),
                Screen::Ready => ready_screen(ui, model, palette),
            });
        });
    });
}

fn card(ui: &mut egui::Ui, palette: Palette, body: impl FnOnce(&mut egui::Ui)) {
    Frame::new()
        .fill(palette.bg_card)
        .stroke(Stroke::new(1.0_f32, palette.border))
        .corner_radius(CornerRadius::same(16))
        .inner_margin(24.0)
        .show(ui, |ui| {
            ui.set_min_width(480.0);
            body(ui);
        });
}

fn setup_screen(ui: &mut egui::Ui, model: &mut ShellModel, palette: Palette, welcome: bool) {
    if model.creating {
        if ui.button("返回企业选择").clicked() {
            model.back_to_list();
            return;
        }
    }
    ui.heading(RichText::new(if welcome { "欢迎使用 EHS management system" } else { "新增公司" }).color(palette.text_heading));
    ui.label(RichText::new("请填写公司信息并选择数据存储路径").color(palette.text_secondary));
    ui.add_space(12.0);
    labeled(ui, palette, "公司名称 *");
    ui.add(TextEdit::singleline(&mut model.form.name).hint_text("如：XX科技有限公司").desired_width(f32::INFINITY));
    labeled(ui, palette, "所属行业");
    egui::ComboBox::from_id_salt("industry")
        .selected_text(if model.form.industry.is_empty() { "请选择行业" } else { model.form.industry.as_str() })
        .width(ui.available_width())
        .show_ui(ui, |ui| {
            if ui.selectable_label(model.form.industry.is_empty(), "请选择行业").clicked() {
                model.form.industry.clear();
            }
            for industry in INDUSTRIES {
                ui.selectable_value(&mut model.form.industry, (*industry).to_string(), *industry);
            }
        });
    ui.horizontal(|ui| {
        ui.vertical(|ui| {
            labeled(ui, palette, "联系人");
            ui.add(TextEdit::singleline(&mut model.form.contact_person).hint_text("姓名").desired_width(180.0));
        });
        ui.vertical(|ui| {
            labeled(ui, palette, "联系邮箱");
            ui.add(TextEdit::singleline(&mut model.form.contact_email).hint_text("email@example.com").desired_width(220.0));
        });
    });
    labeled(ui, palette, "数据存储路径");
    ui.horizontal(|ui| {
        ui.add(TextEdit::singleline(&mut model.form.base_path).hint_text("留空使用默认路径，或点击浏览选择").desired_width(ui.available_width() - 88.0));
        if ui.button("浏览").clicked() {
            if let Some(path) = rfd::FileDialog::new().set_title("选择数据存储根目录").pick_folder() {
                model.form.base_path = path.display().to_string();
                model.error = None;
            }
        }
    });
    ui.label(RichText::new(if model.form.base_path.trim().is_empty() {
        "使用应用默认数据目录（推荐）".to_string()
    } else {
        "公司数据将存储在所选目录下的企业文件夹".to_string()
    }).color(palette.text_muted).size(12.0));
    show_error(ui, model, palette);
    ui.add_space(8.0);
    let label = if model.busy { "创建中..." } else if welcome { "开始使用" } else { "创建公司" };
    if ui.add_enabled(model.name_is_valid() && !model.busy, egui::Button::new(RichText::new(label).color(Color32::WHITE)).fill(palette.accent)).clicked() {
        let _ = model.submit_create();
    }
    if welcome {
        ui.add_space(8.0);
        ui.separator();
        ui.label(RichText::new("已有数据？").color(palette.text_muted));
        if ui.button("浏览并导入已有企业数据").clicked() {
            import_directory(model);
        }
    }
    ui.add_space(8.0);
    ui.label(RichText::new("所有数据将存储在本地，确保隐私安全").color(palette.text_muted).size(12.0));
}

fn list_screen(ui: &mut egui::Ui, model: &mut ShellModel, palette: Palette, recovery: bool) {
    ui.heading(RichText::new(if recovery { "发现已有企业数据" } else { "选择企业工作区" }).color(palette.text_heading));
    ui.label(RichText::new(if recovery {
        "检测到本地存在企业数据，请选择要进入的企业"
    } else {
        "请选择要进入的企业工作区"
    }).color(palette.text_secondary));
    ui.add_space(8.0);
    show_error(ui, model, palette);
    if model.busy {
        ui.label("正在加载...");
    }
    egui::ScrollArea::vertical().max_height(280.0).show(ui, |ui| {
        let companies = model.companies().to_vec();
        if companies.is_empty() {
            ui.label(RichText::new("没有可进入的企业").color(palette.text_muted));
        }
        for company in companies {
            let text = format!(
                "{}\n{} · {}\n{}",
                company.company_name,
                if company.industry.is_empty() { "未设置行业" } else { company.industry.as_str() },
                if company.created_at == 0 { "创建于未知".to_string() } else { format!("创建于 {}", company.created_at) },
                company.data_path
            );
            if ui.add_enabled(!model.busy, egui::Button::new(text)).clicked() {
                let _ = model.recover(&company.data_path);
            }
            ui.add_space(6.0);
        }
    });
    ui.separator();
    ui.horizontal(|ui| {
        if ui.button("浏览导入").clicked() {
            import_directory(model);
        }
        if ui.button("创建新公司").clicked() {
            model.show_create_form();
        }
    });
}

fn ready_screen(ui: &mut egui::Ui, model: &mut ShellModel, palette: Palette) {
    ui.heading(RichText::new("企业已就绪").color(palette.text_heading));
    if let Some(company) = model.active_company() {
        ui.label(RichText::new(company.name).color(palette.text_primary).strong());
        if !company.industry.is_empty() {
            ui.label(RichText::new(company.industry).color(palette.text_secondary));
        }
        ui.label(RichText::new(company.data_path).color(palette.text_muted).size(12.0));
    }
    ui.add_space(8.0);
    ui.label(RichText::new("这一阶段只打开企业库。下面的模块尚未实现。").color(palette.text_secondary));
    for (id, _label) in UNAVAILABLE_FEATURES {
        if ui.button(*_label).clicked() {
            let _ = model.open_unavailable(id);
        }
    }
    show_error(ui, model, palette);
}

fn import_directory(model: &mut ShellModel) {
    let Some(path) = rfd::FileDialog::new().set_title("选择公司数据目录").pick_folder() else {
        return;
    };
    let validation = model.validate_directory(&path);
    if validation.valid && !validation.has_multiple {
        let _ = model.recover(&path.display().to_string());
    } else if validation.valid && validation.has_multiple {
        model.error = Some("该目录包含多家企业，请进入子目录后再导入".to_string());
    } else {
        model.error = Some(validation.error.unwrap_or_else(|| "未在此目录中找到有效的 EHS management system 数据".to_string()));
    }
}

fn labeled(ui: &mut egui::Ui, palette: Palette, text: &str) {
    ui.add_space(6.0);
    ui.label(RichText::new(text).color(palette.text_secondary));
}

fn show_error(ui: &mut egui::Ui, model: &ShellModel, palette: Palette) {
    if let Some(error) = model.error() {
        ui.add_space(8.0);
        ui.label(RichText::new(error).color(palette.danger));
    }
}
