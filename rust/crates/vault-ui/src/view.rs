//! 企业屏幕：创建、选择、配置丢失后从目录恢复。企业就绪后进入法规工作台。

use egui::{Color32, CornerRadius, Frame, RichText, Stroke, TextEdit};

use crate::model::{Screen, ShellModel, INDUSTRIES};
use crate::theme::Palette;
use crate::workbench;

pub fn show(ctx: &egui::Context, model: &mut ShellModel) {
    let palette = if model.is_dark() { Palette::dark() } else { Palette::light() };
    ctx.set_visuals(palette.visuals());
    if model.screen() == Screen::Ready {
        workbench::show(ctx, model, palette);
        return;
    }
    egui::CentralPanel::default().show(ctx, |ui| {
        ui.horizontal_wrapped(|ui| {
            ui.label(RichText::new("EHS management system").color(palette.text_heading).strong());
            if ui.button(model.tr("简体中文")).clicked() {
                model.set_locale(crate::i18n::Locale::ZhCn);
            }
            if ui.button("English").clicked() {
                model.set_locale(crate::i18n::Locale::En);
            }
            let label = if model.is_dark() { crate::i18n::tr(model.locale, "使用浅色") } else { crate::i18n::tr(model.locale, "使用深色") };
            if ui.button(label).clicked() {
                model.toggle_theme();
            }
        });
        ui.add_space(12.0);
        ui.vertical_centered(|ui| {
            ui.set_max_width(560.0);
            card(ui, palette, |ui| match model.screen() {
                Screen::Setup => setup_screen(ui, model, palette, model.startup_kind() == "first_time" && !model.creating),
                Screen::Selection => list_screen(ui, model, palette, false),
                Screen::Recovery => list_screen(ui, model, palette, true),
                Screen::Ready => {}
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
        if ui.button(model.tr("返回企业选择")).clicked() {
            model.back_to_list();
            return;
        }
    }
    ui.heading(RichText::new(if welcome {
        model.tr("欢迎使用 EHS management system")
    } else {
        model.tr("新增公司")
    }).color(palette.text_heading));
    ui.label(RichText::new(model.tr("请填写公司信息并选择数据存储路径")).color(palette.text_secondary));
    ui.add_space(12.0);
    labeled(ui, model, palette, crate::i18n::tr(model.locale, "公司名称 *"));
    ui.add(TextEdit::singleline(&mut model.form.name).hint_text(crate::i18n::tr(model.locale, "如：XX科技有限公司")).desired_width(f32::INFINITY));
    labeled(ui, model, palette, crate::i18n::tr(model.locale, "所属行业"));
    let industry_text = if model.form.industry.is_empty() {
        model.tr("请选择行业")
    } else {
        model.tr(&model.form.industry)
    };
    egui::ComboBox::from_id_salt("industry")
        .selected_text(industry_text)
        .width(ui.available_width())
        .show_ui(ui, |ui| {
            if ui.selectable_label(model.form.industry.is_empty(), model.tr("请选择行业")).clicked() {
                model.form.industry.clear();
            }
            for industry in INDUSTRIES {
                ui.selectable_value(&mut model.form.industry, (*industry).to_string(), crate::i18n::tr(model.locale, industry));
            }
        });
    ui.horizontal(|ui| {
        ui.vertical(|ui| {
            labeled(ui, model, palette, crate::i18n::tr(model.locale, "联系人"));
            ui.add(TextEdit::singleline(&mut model.form.contact_person).hint_text(crate::i18n::tr(model.locale, "姓名")).desired_width(180.0));
        });
        ui.vertical(|ui| {
            labeled(ui, model, palette, crate::i18n::tr(model.locale, "联系邮箱"));
            ui.add(TextEdit::singleline(&mut model.form.contact_email).hint_text("email@example.com").desired_width(220.0));
        });
    });
    labeled(ui, model, palette, crate::i18n::tr(model.locale, "数据存储路径"));
    ui.horizontal(|ui| {
        ui.add(TextEdit::singleline(&mut model.form.base_path).hint_text(crate::i18n::tr(model.locale, "留空使用默认路径，或点击浏览选择")).desired_width(ui.available_width() - 88.0));
        if ui.button(model.tr("浏览")).clicked() {
            if let Some(path) = rfd::FileDialog::new().set_title(model.tr("选择数据存储根目录")).pick_folder() {
                model.form.base_path = path.display().to_string();
                model.error = None;
            }
        }
    });
    ui.label(RichText::new(if model.form.base_path.trim().is_empty() {
        model.tr("使用应用默认数据目录（推荐）")
    } else {
        model.tr("公司数据将存储在所选目录下的企业文件夹")
    }).color(palette.text_muted).size(12.0));
    show_error(ui, model, palette);
    ui.add_space(8.0);
    let label = if model.busy {
        model.tr("创建中...")
    } else if welcome {
        model.tr("开始使用")
    } else {
        model.tr("创建公司")
    };
    if ui.add_enabled(model.name_is_valid() && !model.busy, egui::Button::new(RichText::new(label).color(Color32::WHITE)).fill(palette.accent)).clicked() {
        let _ = model.submit_create();
    }
    if welcome {
        ui.add_space(8.0);
        ui.separator();
        ui.label(RichText::new(model.tr("已有数据？")).color(palette.text_muted));
        if ui.button(model.tr("浏览并导入已有企业数据")).clicked() {
            import_directory(model);
        }
    }
    ui.add_space(8.0);
    ui.label(RichText::new(model.tr("所有数据将存储在本地，确保隐私安全")).color(palette.text_muted).size(12.0));
}

fn list_screen(ui: &mut egui::Ui, model: &mut ShellModel, palette: Palette, recovery: bool) {
    ui.heading(RichText::new(if recovery {
        model.tr("发现已有企业数据")
    } else {
        model.tr("选择企业工作区")
    }).color(palette.text_heading));
    ui.label(RichText::new(if recovery {
        model.tr("检测到本地存在企业数据，请选择要进入的企业")
    } else {
        model.tr("请选择要进入的企业工作区")
    }).color(palette.text_secondary));
    ui.add_space(8.0);
    show_error(ui, model, palette);
    if model.busy {
        ui.label(model.tr("正在加载..."));
    }
    egui::ScrollArea::vertical().max_height(280.0).show(ui, |ui| {
        let companies = model.companies().to_vec();
        if companies.is_empty() {
            ui.label(RichText::new(model.tr("没有可进入的企业")).color(palette.text_muted));
        }
        for company in companies {
            let industry = if company.industry.is_empty() {
                model.tr("未设置行业")
            } else {
                model.tr(&company.industry)
            };
            let created = if company.created_at == 0 {
                model.tr("创建于未知")
            } else {
                model.trf("创建于 {}", &[company.created_at.to_string()])
            };
            let text = format!(
                "{}\n{} · {}\n{}",
                company.company_name, industry, created, company.data_path
            );
            if ui.add_enabled(!model.busy, egui::Button::new(text)).clicked() {
                let _ = model.recover(&company.data_path);
            }
            ui.add_space(6.0);
        }
    });
    ui.separator();
    ui.horizontal_wrapped(|ui| {
        if ui.button(model.tr("浏览导入")).clicked() {
            import_directory(model);
        }
        if ui.button(model.tr("创建新公司")).clicked() {
            model.show_create_form();
        }
    });
}

fn import_directory(model: &mut ShellModel) {
    let Some(path) = rfd::FileDialog::new().set_title(model.tr("选择公司数据目录")).pick_folder() else {
        return;
    };
    let validation = model.validate_directory(&path);
    if validation.valid && !validation.has_multiple {
        let _ = model.recover(&path.display().to_string());
    } else if validation.valid && validation.has_multiple {
        model.error = Some(crate::i18n::tr(model.locale, "该目录包含多家企业，请进入子目录后再导入").to_string());
    } else {
        model.error = Some(validation.error.unwrap_or_else(|| crate::i18n::tr(model.locale, "未在此目录中找到有效的 EHS management system 数据").to_string()));
    }
}

fn labeled(ui: &mut egui::Ui, model: &ShellModel, palette: Palette, text: impl AsRef<str>) {
    ui.add_space(6.0);
    ui.label(RichText::new(model.tr(text.as_ref())).color(palette.text_secondary));
}

fn show_error(ui: &mut egui::Ui, model: &ShellModel, palette: Palette) {
    if let Some(error) = model.error() {
        ui.add_space(8.0);
        ui.label(RichText::new(model.tr(error)).color(palette.danger));
    }
}
