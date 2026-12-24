//! 报告阅读、Excel、Vault 与备份对话框。文案是简体中文，字体沿用企业窗口已经装上的中文字体。

use egui::{RichText, ScrollArea, TextEdit};

use crate::export_desk::{ExcelKind, ExportPane};
use crate::model::ShellModel;
use crate::report_md::{plain, ReportBlock, Span, SpanKind};
use crate::theme::Palette;

enum Action {
    None,
    GenerateSingle,
    GenerateEnterprise,
    OpenReport(String),
    ExportReport,
    AskDelete,
    DeleteReport,
    Adopt(String),
    BrowseOutput {
        save: bool,
        filter_name: &'static str,
        extension: &'static str,
    },
    SaveTemplate,
    ImportExcel,
    ExportInventory,
    ExportCurrent,
    ExportClauses,
    BrowseVault,
    SaveVault,
    SyncCurrent,
    SyncAll,
    CreateBackup,
    BrowseArchive,
    BrowseRestore,
    InspectBackup,
    RestoreBackup,
}

pub fn show(ctx: &egui::Context, model: &mut ShellModel, palette: Palette) {
    if model.export_pane() == ExportPane::Closed {
        return;
    }
    model.exports.painted.clear();
    let pane = model.export_pane();
    let mut open = true;
    let mut action = Action::None;
    let title = match pane {
        ExportPane::Report => model.tr("合规报告"),
        ExportPane::Excel => model.tr("Excel 导入导出"),
        ExportPane::Vault => model.tr("Vault 同步"),
        ExportPane::Backup => model.tr("企业备份"),
        ExportPane::Closed => String::new(),
    };
    egui::Window::new(title)
        .open(&mut open)
        .default_size([980.0, 680.0])
        .min_size([640.0, 420.0])
        .resizable(true)
        .collapsible(false)
        .show(ctx, |ui| match pane {
            ExportPane::Report => report_window(ui, model, palette, &mut action),
            ExportPane::Excel => excel_window(ui, model, palette, &mut action),
            ExportPane::Vault => vault_window(ui, model, palette, &mut action),
            ExportPane::Backup => backup_window(ui, model, palette, &mut action),
            ExportPane::Closed => {}
        });
    if !open {
        model.close_export();
    }
    apply(model, action);
}

fn apply(model: &mut ShellModel, action: Action) {
    let path = model.exports.path_input.clone();
    let explicit = model.exports.path_explicit;
    let vault = model.exports.vault_input.clone();
    let vault_explicit = model.exports.vault_explicit;
    let archive = model.exports.restore_archive.clone();
    let target = model.exports.restore_target.clone();
    match action {
        Action::None => {}
        Action::GenerateSingle => {
            let _ = model.generate_single_report();
        }
        Action::GenerateEnterprise => {
            model.open_scope_for_report();
        }
        Action::OpenReport(id) => {
            let _ = model.open_saved_report(&id);
        }
        Action::ExportReport => {
            let _ = model.export_active_report_path(&path, explicit);
        }
        Action::AskDelete => model.exports.confirm_delete = true,
        Action::DeleteReport => {
            let _ = model.delete_active_report();
        }
        Action::Adopt(id) => {
            let _ = model.adopt_suggestion(&id);
        }
        Action::BrowseOutput {
            save,
            filter_name,
            extension,
        } => {
            let dialog = rfd::FileDialog::new().add_filter(filter_name, &[extension]);
            let picked = if save {
                dialog.save_file()
            } else {
                dialog.pick_file()
            };
            if let Some(path) = picked {
                model.exports.path_input = path.display().to_string();
                model.exports.path_explicit = true;
            }
        }
        Action::SaveTemplate => {
            let _ = model.save_import_template_path(&path, explicit);
        }
        Action::ImportExcel => {
            if path.trim().is_empty() {
                if let Some(paths) = rfd::FileDialog::new()
                    .add_filter(crate::i18n::tr(model.locale, "Excel 文件"), &["xlsx"])
                    .pick_files()
                {
                    let paths: Vec<String> = paths
                        .iter()
                        .map(|path| path.display().to_string())
                        .collect();
                    let _ = model.import_excel_path(&paths, true);
                }
            } else {
                let _ = model.import_excel_path(&[path], explicit);
            }
        }
        Action::ExportInventory => {
            let _ = model.export_excel_path(&path, explicit, ExcelKind::Inventory);
        }
        Action::ExportCurrent => {
            let _ = model.export_excel_path(&path, explicit, ExcelKind::Current);
        }
        Action::ExportClauses => {
            let _ = model.export_excel_path(&path, explicit, ExcelKind::Clauses);
        }
        Action::BrowseVault => {
            if let Some(path) = rfd::FileDialog::new()
                .set_title(crate::i18n::tr(model.locale, "选择 Vault 目录"))
                .pick_folder()
            {
                model.exports.vault_input = path.display().to_string();
                model.exports.vault_explicit = true;
            }
        }
        Action::SaveVault => {
            let _ = model.set_vault_directory_path(&vault, vault_explicit);
        }
        Action::SyncCurrent => {
            let _ = model.sync_current_regulation();
        }
        Action::SyncAll => {
            let _ = model.sync_all_regulations();
        }
        Action::CreateBackup => {
            let _ = model.create_backup_path(&path, explicit);
        }
        Action::BrowseArchive => {
            if let Some(path) = rfd::FileDialog::new()
                .add_filter(crate::i18n::tr(model.locale, "ZIP 文件"), &["zip"])
                .pick_file()
            {
                model.exports.restore_archive = path.display().to_string();
            }
        }
        Action::BrowseRestore => {
            if let Some(path) = rfd::FileDialog::new()
                .set_title(crate::i18n::tr(model.locale, "选择恢复目录"))
                .pick_folder()
            {
                model.exports.restore_target = path.display().to_string();
            }
        }
        Action::InspectBackup => {
            let _ = model.inspect_backup_at(&archive);
        }
        Action::RestoreBackup => {
            let _ = model.restore_backup_at(&archive, &target);
        }
    }
}

fn status_line(ui: &mut egui::Ui, model: &mut ShellModel, palette: Palette) {
    let error = model.error().map(str::to_string);
    let notice = model.export_notice().map(str::to_string);
    if let Some(error) = error {
        model.exports.painted.push(error.clone());
        ui.label(RichText::new(error).color(palette.danger));
    }
    if let Some(notice) = notice {
        model.exports.painted.push(notice.clone());
        ui.label(RichText::new(notice).color(palette.success));
    }
}

fn report_window(ui: &mut egui::Ui, model: &mut ShellModel, palette: Palette, action: &mut Action) {
    ui.label(
        RichText::new(crate::i18n::tr(model.locale, "评价只统计条款上已经保存的四态结论。AI 建议要等人工采纳写入结论后才计入。"))
            .color(palette.text_secondary),
    );
    model
        .exports
        .painted
        .push(crate::i18n::tr(model.locale, "评价只统计条款上已经保存的四态结论。AI 建议要等人工采纳写入结论后才计入。").into());
    status_line(ui, model, palette);
    ui.horizontal(|ui| {
        if ui.button(crate::i18n::tr(model.locale, "生成当前法规报告")).clicked() {
            *action = Action::GenerateSingle;
        }
        if ui.button(crate::i18n::tr(model.locale, "生成企业整体报告")).clicked() {
            *action = Action::GenerateEnterprise;
        }
    });
    ui.separator();
    ui.horizontal(|ui| {
        ui.vertical(|ui| {
            ui.set_width(240.0);
            ui.label(
                RichText::new(crate::i18n::tr(model.locale, "已保存的报告"))
                    .color(palette.text_heading)
                    .strong(),
            );
            let reports: Vec<(String, String)> = model
                .saved_reports()
                .iter()
                .map(|report| (report.id.clone(), report.title.clone()))
                .collect();
            if reports.is_empty() {
                let empty = crate::i18n::tr(model.locale, "暂无合规报告。在上方生成后即可阅读。");
                model.exports.painted.push(empty.clone());
                ui.label(RichText::new(empty).color(palette.text_muted));
            }
            ScrollArea::vertical()
                .max_height(ui.available_height())
                .show(ui, |ui| {
                    for (id, title) in reports {
                        let selected = model.exports.active_id.as_deref() == Some(id.as_str());
                        model.exports.painted.push(title.clone());
                        if ui.selectable_label(selected, title).clicked() {
                            *action = Action::OpenReport(id);
                        }
                    }
                });
        });
        ui.separator();
        ui.vertical(|ui| {
            paint_report(ui, model, palette);
            ui.separator();
            for line in model.suggestion_lines().to_vec() {
                ui.horizontal(|ui| {
                    model.exports.painted.push(line.label.clone());
                    ui.label(RichText::new(&line.label).color(if line.counts {
                        palette.success
                    } else {
                        palette.warning
                    }));
                    if !line.counts && ui.button(crate::i18n::tr(model.locale, "采纳")).clicked() {
                        *action = Action::Adopt(line.log_id.clone());
                    }
                });
            }
            let changed = path_row(
                ui,
                model.locale,
                &mut model.exports.path_input,
                action,
                crate::i18n::tr(model.locale, "导出为 Markdown"),
                true,
                "Markdown",
                "md",
            );
            if changed {
                model.exports.path_explicit = false;
            }
            ui.horizontal(|ui| {
                if ui.button(crate::i18n::tr(model.locale, "导出报告")).clicked() {
                    *action = Action::ExportReport;
                }
                if model.exports.confirm_delete {
                    ui.label(RichText::new(crate::i18n::tr(model.locale, "确定删除此报告？")).color(palette.danger));
                    if ui.button(crate::i18n::tr(model.locale, "确认删除")).clicked() {
                        *action = Action::DeleteReport;
                    }
                } else if ui.button(crate::i18n::tr(model.locale, "删除报告")).clicked() {
                    *action = Action::AskDelete;
                }
            });
        });
    });
}

fn paint_report(ui: &mut egui::Ui, model: &mut ShellModel, palette: Palette) {
    let blocks = model.report_blocks().to_vec();
    if blocks.is_empty() {
        let hint = crate::i18n::tr(model.locale, "选择一份报告后，在这里按 Markdown 阅读。");
        model.exports.painted.push(hint.clone());
        ui.label(RichText::new(hint).color(palette.text_muted));
        return;
    }
    ScrollArea::vertical()
        .max_height((ui.available_height() - 120.0).max(180.0))
        .show(ui, |ui| {
            ui.set_max_width(860.0);
            let mut table_index = 0;
            for block in &blocks {
                match block {
                    ReportBlock::Title(spans) => {
                        paint_spans(ui, model, spans, palette, true);
                    }
                    ReportBlock::Section { number, title } => {
                        ui.add_space(8.0);
                        ui.horizontal(|ui| {
                            if let Some(number) = number {
                                model.exports.painted.push(number.clone());
                                ui.label(
                                    RichText::new(number).color(egui::Color32::WHITE).strong(),
                                );
                            }
                            paint_spans(ui, model, title, palette, true);
                        });
                    }
                    ReportBlock::Subsection(spans) => paint_spans(ui, model, spans, palette, true),
                    ReportBlock::Rule => {
                        ui.separator();
                    }
                    ReportBlock::Quote(spans) => paint_spans(ui, model, spans, palette, false),
                    ReportBlock::Check { checked, text } => {
                        let mark = if *checked { crate::i18n::tr(model.locale, "已勾选") } else { crate::i18n::tr(model.locale, "未勾选") };
                        model.exports.painted.push(mark.clone());
                        ui.horizontal_wrapped(|ui| {
                            ui.label(RichText::new(mark).color(if *checked {
                                palette.success
                            } else {
                                palette.text_muted
                            }));
                            paint_spans(ui, model, text, palette, false);
                        });
                    }
                    ReportBlock::Bullet { nested, text } => {
                        ui.horizontal_wrapped(|ui| {
                            if *nested {
                                ui.add_space(16.0);
                            }
                            ui.label(RichText::new("·").color(palette.accent));
                            paint_spans(ui, model, text, palette, false);
                        });
                    }
                    ReportBlock::Ordered { number, text } => {
                        ui.horizontal_wrapped(|ui| {
                            model.exports.painted.push(number.clone());
                            ui.label(RichText::new(number).color(palette.accent));
                            paint_spans(ui, model, text, palette, false);
                        });
                    }
                    ReportBlock::Table { header, rows } => {
                        table_index += 1;
                        egui::Grid::new(("report-table", table_index))
                            .striped(true)
                            .show(ui, |ui| {
                                for cell in header {
                                    paint_spans(ui, model, cell, palette, true);
                                }
                                ui.end_row();
                                for row in rows {
                                    for cell in row {
                                        paint_spans(ui, model, cell, palette, false);
                                    }
                                    ui.end_row();
                                }
                            });
                    }
                    ReportBlock::Paragraph(spans) => paint_spans(ui, model, spans, palette, false),
                    ReportBlock::Gap => ui.add_space(6.0),
                }
            }
            let footer_left = crate::i18n::tr(model.locale, "ComplianceVault 合规管理系统");
            let footer_right = crate::i18n::tr(model.locale, "本报告仅供内部参考");
            model.exports.painted.push(footer_left.clone());
            model.exports.painted.push(footer_right.clone());
            ui.separator();
            ui.horizontal(|ui| {
                ui.label(
                    RichText::new(footer_left)
                        .color(palette.text_muted)
                        .size(12.0),
                );
                ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                    ui.label(
                        RichText::new(footer_right)
                            .color(palette.text_muted)
                            .size(12.0),
                    );
                });
            });
        });
}

fn paint_spans(
    ui: &mut egui::Ui,
    model: &mut ShellModel,
    spans: &[Span],
    palette: Palette,
    strong: bool,
) {
    let visible = plain(spans);
    if !visible.is_empty() {
        model.exports.painted.push(visible);
    }
    ui.horizontal_wrapped(|ui| {
        for span in spans {
            let mut text = RichText::new(&span.text);
            text = match span.kind {
                SpanKind::Strong => text.strong().color(palette.text_heading),
                SpanKind::Code => text.monospace().color(palette.accent),
                SpanKind::Text if strong => text.strong().color(palette.text_heading),
                SpanKind::Text => text.color(palette.text_primary),
            };
            ui.label(text);
        }
    });
}

fn excel_window(ui: &mut egui::Ui, model: &mut ShellModel, palette: Palette, action: &mut Action) {
    ui.label(
        RichText::new(crate::i18n::tr(model.locale, "模板可以导出后再导回。导入沿用现有表头和四态写法。"))
            .color(palette.text_secondary),
    );
    status_line(ui, model, palette);
    let changed = path_row(
        ui,
        model.locale,
        &mut model.exports.path_input,
        action,
        crate::i18n::tr(model.locale, "Excel 路径"),
        true,
        "Excel 文件",
        "xlsx",
    );
    if changed {
        model.exports.path_explicit = false;
    }
    ui.horizontal_wrapped(|ui| {
        if ui.button(crate::i18n::tr(model.locale, "下载导入模板")).clicked() {
            *action = Action::SaveTemplate;
        }
        if ui.button(crate::i18n::tr(model.locale, "导入 Excel")).clicked() {
            *action = Action::ImportExcel;
        }
        if ui.button(crate::i18n::tr(model.locale, "导出条款台账")).clicked() {
            *action = Action::ExportInventory;
        }
        if ui.button(crate::i18n::tr(model.locale, "导出当前法规条款")).clicked() {
            *action = Action::ExportCurrent;
        }
        if ui.button(crate::i18n::tr(model.locale, "导出带条款清单")).clicked() {
            *action = Action::ExportClauses;
        }
    });
}

fn vault_window(ui: &mut egui::Ui, model: &mut ShellModel, palette: Palette, action: &mut Action) {
    ui.label(
        RichText::new(crate::i18n::tr(model.locale, "同步把法规和评价写成 Vault 里的 Markdown。路径不能包含 ..、空字节，也不能经符号链接逃出允许目录。"))
            .color(palette.text_secondary),
    );
    status_line(ui, model, palette);
    let vault_changed = ui
        .horizontal(|ui| {
            let changed = ui
                .add(
                    TextEdit::singleline(&mut model.exports.vault_input)
                        .hint_text(crate::i18n::tr(model.locale, "Vault 目录的绝对路径"))
                        .desired_width(ui.available_width() - 80.0),
                )
                .changed();
            if ui.button(crate::i18n::tr(model.locale, "浏览")).clicked() {
                *action = Action::BrowseVault;
            }
            changed
        })
        .inner;
    if vault_changed {
        model.exports.vault_explicit = false;
    }
    ui.horizontal(|ui| {
        if ui.button(crate::i18n::tr(model.locale, "保存 Vault 目录")).clicked() {
            *action = Action::SaveVault;
        }
        if ui.button(crate::i18n::tr(model.locale, "同步当前法规")).clicked() {
            *action = Action::SyncCurrent;
        }
        if ui.button(crate::i18n::tr(model.locale, "同步全部法规")).clicked() {
            *action = Action::SyncAll;
        }
    });
}

fn backup_window(ui: &mut egui::Ui, model: &mut ShellModel, palette: Palette, action: &mut Action) {
    ui.label(
        RichText::new(
            crate::i18n::tr(model.locale, "备份清单版本 2。打包时剔除密钥类设置，并拒绝包含 ..、空字节或符号链接逃逸的路径。"),
        )
        .color(palette.text_secondary),
    );
    model.exports.painted.push(
        crate::i18n::tr(model.locale, "备份清单版本 2。打包时剔除密钥类设置，并拒绝包含 ..、空字节或符号链接逃逸的路径。").into(),
    );
    status_line(ui, model, palette);
    let changed = path_row(
        ui,
        model.locale,
        &mut model.exports.path_input,
        action,
        crate::i18n::tr(model.locale, "备份 ZIP"),
        true,
        "ZIP 文件",
        "zip",
    );
    if changed {
        model.exports.path_explicit = false;
    }
    if ui.button(crate::i18n::tr(model.locale, "创建备份")).clicked() {
        *action = Action::CreateBackup;
    }
    ui.separator();
    ui.label(RichText::new(crate::i18n::tr(model.locale, "检查或恢复到另一个目录")).color(palette.text_heading));
    ui.horizontal(|ui| {
        ui.add(
            TextEdit::singleline(&mut model.exports.restore_archive)
                .hint_text(crate::i18n::tr(model.locale, "备份 ZIP"))
                .desired_width(ui.available_width() - 80.0),
        );
        if ui.button(crate::i18n::tr(model.locale, "选择备份")).clicked() {
            *action = Action::BrowseArchive;
        }
    });
    ui.horizontal(|ui| {
        ui.add(
            TextEdit::singleline(&mut model.exports.restore_target)
                .hint_text(crate::i18n::tr(model.locale, "恢复目标目录"))
                .desired_width(ui.available_width() - 80.0),
        );
        if ui.button(crate::i18n::tr(model.locale, "选择目录")).clicked() {
            *action = Action::BrowseRestore;
        }
    });
    ui.horizontal(|ui| {
        if ui.button(crate::i18n::tr(model.locale, "检查备份")).clicked() {
            *action = Action::InspectBackup;
        }
        if ui.button(crate::i18n::tr(model.locale, "恢复备份")).clicked() {
            *action = Action::RestoreBackup;
        }
    });
}

fn path_row(
    ui: &mut egui::Ui,
    locale: crate::i18n::Locale,
    text: &mut String,
    action: &mut Action,
    hint: impl AsRef<str>,
    save: bool,
    filter_name: &'static str,
    extension: &'static str,
) -> bool {
    ui.horizontal(|ui| {
        let changed = ui
            .add(
                TextEdit::singleline(text)
                    .hint_text(crate::i18n::tr(locale, hint.as_ref()))
                    .desired_width(ui.available_width() - 80.0),
            )
            .changed();
        if ui.button(crate::i18n::tr(locale, "浏览")).clicked() {
            *action = Action::BrowseOutput {
                save,
                filter_name,
                extension,
            };
        }
        changed
    })
    .inner
}
