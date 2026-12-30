//! 版本差异和适用范围对话框。文案是简体中文，字体沿用企业窗口已经装上的中文字体。

use egui::{RichText, ScrollArea, TextEdit};
use vault_regulations::{
    ChangeKind, LegalStatus, RegulationVersionChange, RegulationVersionFile, ReviewStatus,
};

use crate::model::ShellModel;
use crate::regulations_desk::{pair_already_linked, ScopeRow};
use crate::theme::Palette;

enum VersionAction {
    None,
    Link,
    SelectComparison(String),
    SelectChange(String),
    Review(ReviewStatus),
    BeginEdit(String),
    CancelEdit,
    SaveMetadata,
    OpenArticle { file_id: String, article_id: String },
}

enum ScopeAction {
    None,
    Toggle { file_id: String, checked: bool },
    Confirm,
    Cancel,
}

pub fn show(ctx: &egui::Context, model: &mut ShellModel, palette: Palette) {
    if model.versions_open() {
        show_versions(ctx, model, palette);
    }
    if model.scope_should_refresh() {
        let as_of = model.scope.as_of.clone();
        let _ = model.set_scope_as_of(&as_of);
    }
    if model.scope_open() {
        show_scope(ctx, model, palette);
    }
    if model.scope_open() {
        model.note_invalid_scope_date();
    }
}

fn show_versions(ctx: &egui::Context, model: &mut ShellModel, palette: Palette) {
    model.ensure_visible_change();
    model.versions.painted.clear();
    let files = model.version_files();
    let comparisons = model.version_comparisons();
    let changes = model.visible_version_changes();
    let mut open = true;
    let mut action = VersionAction::None;
    egui::Window::new(model.tr("法规版本"))
        .open(&mut open)
        .default_size([980.0, 680.0])
        .min_size([640.0, 420.0])
        .resizable(true)
        .collapsible(false)
        .show(ctx, |ui| {
            version_body(
                ui,
                model,
                palette,
                &files,
                &comparisons,
                &changes,
                &mut action,
            );
        });
    if !open {
        model.close_versions();
    }
    apply_version(model, action);
}

fn version_body(
    ui: &mut egui::Ui,
    model: &mut ShellModel,
    palette: Palette,
    files: &[RegulationVersionFile],
    comparisons: &[vault_regulations::RegulationVersionComparison],
    changes: &[RegulationVersionChange],
    action: &mut VersionAction,
) {
    ScrollArea::vertical().show(ui, |ui| {
        let linked_heading = model.tr("关联法规版本");
        paint(model, &linked_heading);
        ui.heading(RichText::new(linked_heading).color(palette.text_heading));
        if let Some(error) = model.versions.error.clone() {
            paint(model, &error);
            ui.label(RichText::new(error).color(palette.danger));
        }
        if let Some(notice) = model.versions.notice.clone() {
            paint(model, &notice);
            ui.label(RichText::new(notice).color(palette.success));
        }
        if files.len() < 2 {
            let hint = crate::i18n::tr(model.locale, "入库两份法规后即可关联版本。");
            paint(model, hint.clone());
            ui.label(RichText::new(hint).color(palette.text_muted));
        } else {
            link_form(ui, model, palette, files);
            if ui.button(crate::i18n::tr(model.locale, "关联版本")).clicked() {
                *action = VersionAction::Link;
            }
            let hint = if pair_already_linked(
                &model.versions.older_file_id,
                &model.versions.newer_file_id,
                comparisons,
            ) {
                crate::i18n::tr(model.locale, "这两份法规已关联，提交可打开现有对比。")
            } else {
                crate::i18n::tr(model.locale, "已有版本链只能从最新关联版本添加未关联法规。")
            };
            paint(model, hint.clone());
            ui.label(RichText::new(hint).color(palette.text_muted).size(12.0));
        }
        if comparisons.is_empty() {
            return;
        }
        ui.separator();
        paint(model, "版本对比");
        ui.label(
            RichText::new(crate::i18n::tr(model.locale, "版本对比"))
                .color(palette.text_heading)
                .strong(),
        );
        let selected = comparisons
            .iter()
            .find(|item| item.id == model.versions.comparison_id)
            .or_else(|| comparisons.first());
        let selected_label = selected
            .map(|item| comparison_label(item, files))
            .unwrap_or_default();
        egui::ComboBox::from_id_salt("version-comparison")
            .selected_text(selected_label)
            .width(ui.available_width())
            .show_ui(ui, |ui| {
                for item in comparisons {
                    let label = comparison_label(item, files);
                    if ui
                        .selectable_label(item.id == model.versions.comparison_id, label)
                        .clicked()
                    {
                        *action = VersionAction::SelectComparison(item.id.clone());
                    }
                }
            });
        ui.add_space(8.0);
        diff_section(ui, model, palette, changes, action);
        history_section(ui, model, palette, files, action);
    });
}

fn link_form(
    ui: &mut egui::Ui,
    model: &mut ShellModel,
    palette: Palette,
    files: &[RegulationVersionFile],
) {
    ui.label(RichText::new(crate::i18n::tr(model.locale, "旧版法规")).color(palette.text_secondary));
    file_combo(
        ui,
        model.locale,
        "older-file",
        &mut model.versions.older_file_id,
        &model.versions.newer_file_id,
        files,
    );
    ui.label(RichText::new(crate::i18n::tr(model.locale, "新版法规")).color(palette.text_secondary));
    file_combo(
        ui,
        model.locale,
        "newer-file",
        &mut model.versions.newer_file_id,
        &model.versions.older_file_id,
        files,
    );
    ui.label(RichText::new(crate::i18n::tr(model.locale, "旧版标签（可选）")).color(palette.text_secondary));
    ui.add(
        TextEdit::singleline(&mut model.versions.older_label)
            .hint_text(crate::i18n::tr(model.locale, "如：2022 版"))
            .desired_width(f32::INFINITY),
    );
    ui.label(RichText::new(crate::i18n::tr(model.locale, "新版标签（可选）")).color(palette.text_secondary));
    ui.add(
        TextEdit::singleline(&mut model.versions.newer_label)
            .hint_text(crate::i18n::tr(model.locale, "如：2026 版"))
            .desired_width(f32::INFINITY),
    );
}

fn file_combo(
    ui: &mut egui::Ui,
    locale: crate::i18n::Locale,
    salt: &str,
    selected: &mut String,
    other: &str,
    files: &[RegulationVersionFile],
) {
    let label = files
        .iter()
        .find(|file| file.id == *selected)
        .map(file_option)
        .unwrap_or_else(|| crate::i18n::tr(locale, "选择已入库法规").to_string());
    egui::ComboBox::from_id_salt(salt)
        .selected_text(label)
        .width(ui.available_width())
        .show_ui(ui, |ui| {
            if ui
                .selectable_label(selected.is_empty(), crate::i18n::tr(locale, "选择已入库法规"))
                .clicked()
            {
                selected.clear();
            }
            for file in files.iter().filter(|file| file.id != other) {
                let text = file_option(file);
                if ui.selectable_label(file.id == *selected, text).clicked() {
                    *selected = file.id.clone();
                }
            }
        });
}

fn diff_section(
    ui: &mut egui::Ui,
    model: &mut ShellModel,
    palette: Palette,
    changes: &[RegulationVersionChange],
    action: &mut VersionAction,
) {
    let diff_heading = model.tr("条款差异");
    paint(model, &diff_heading);
    ui.heading(RichText::new(diff_heading).color(palette.text_heading));
    let detail = model.versions.detail.clone();
    if let Some(detail) = &detail {
        let mut added = 0;
        let mut removed = 0;
        let mut changed = 0;
        let mut ambiguous = 0;
        for change in &detail.changes {
            match change.kind {
                ChangeKind::Added => added += 1,
                ChangeKind::Removed => removed += 1,
                ChangeKind::Changed => changed += 1,
                ChangeKind::Ambiguous => ambiguous += 1,
            }
        }
        let summary = model.trf(
            "{} 条未变 · {} 条修改 · {} 条新增 · {} 条删除{} · {} 条待复核",
            &[
                detail.comparison.unchanged_count.to_string(),
                changed.to_string(),
                added.to_string(),
                removed.to_string(),
                if ambiguous > 0 {
                    model
                        .tr(" · {ambiguous} 条待人工辨认")
                        .replace("{ambiguous}", &ambiguous.to_string())
                } else {
                    String::new()
                },
                detail.comparison.pending_count.to_string(),
            ],
        );
        paint(model, &summary);
        ui.label(RichText::new(summary).color(palette.text_muted).size(12.0));
    }
    ui.horizontal(|ui| {
        ui.label(RichText::new(crate::i18n::tr(model.locale, "筛选差异")).color(palette.text_secondary));
        let filter_label = crate::i18n::tr(model.locale, filter_label(&model.versions.filter));
        egui::ComboBox::from_id_salt("change-filter")
            .selected_text(filter_label)
            .show_ui(ui, |ui| {
                for (id, label) in FILTERS {
                    if ui
                        .selectable_label(model.versions.filter == *id, crate::i18n::tr(model.locale, label))
                        .clicked()
                    {
                        model.versions.filter = (*id).to_string();
                    }
                }
            });
    });
    paint(model, "差异列表");
    if changes.is_empty() {
        let empty = if model.version_changes().is_empty() {
            crate::i18n::tr(model.locale, "两版没有发现条款差异。")
        } else {
            crate::i18n::tr(model.locale, "没有符合筛选条件的差异。")
        };
        paint(model, empty.clone());
        ui.label(RichText::new(empty).color(palette.text_muted));
        return;
    }
    let selected_id = model.versions.selected_change_id.clone();
    ScrollArea::vertical()
        .id_salt("diff-list")
        .max_height(220.0)
        .show_rows(ui, 40.0, changes.len(), |ui, range| {
            for change in &changes[range] {
                let label = format!(
                    "{} · {} · {}",
                    change_number(change),
                    crate::i18n::tr(model.locale, change_label(change.kind)),
                    crate::i18n::tr(model.locale, review_label(change.status))
                );
                paint(model, &label);
                let selected = change.id == selected_id;
                if ui.selectable_label(selected, label).clicked() {
                    *action = VersionAction::SelectChange(change.id.clone());
                }
            }
        });
    let Some(detail) = model.versions.change.clone() else {
        return;
    };
    let title = format!(
        "{} · {}",
        change_number(&detail.change),
        crate::i18n::tr(model.locale, change_label(detail.change.kind))
    );
    paint(model, &title);
    ui.heading(RichText::new(title).color(palette.text_heading));
    if let Some(instruction) = change_instruction(detail.change.kind) {
        paint(model, instruction);
        ui.label(
            RichText::new(crate::i18n::tr(model.locale, instruction))
                .color(palette.text_muted)
                .size(12.0),
        );
    }
    ui.columns(2, |columns| {
        article_side(
            &mut columns[0],
            model,
            palette,
            crate::i18n::tr(model.locale, "旧版条款"),
            &detail.before,
            action,
        );
        article_side(
            &mut columns[1],
            model,
            palette,
            crate::i18n::tr(model.locale, "新版条款"),
            &detail.after,
            action,
        );
    });
    let impact_title = model.trf("引用影响（{}）", &[detail.impacts.len().to_string()]);
    paint(model, "引用影响");
    paint(model, &impact_title);
    ui.label(
        RichText::new(impact_title)
            .color(palette.text_heading)
            .strong(),
    );
    if detail.impacts.is_empty() {
        let empty = crate::i18n::tr(model.locale, "关联时没有找到该旧版条款的评价或引用记录。");
        paint(model, empty.clone());
        ui.label(RichText::new(empty).color(palette.text_muted));
    } else {
        for impact in &detail.impacts {
            let line = format!(
                "{} {}",
                crate::i18n::tr(model.locale, impact_label(&impact.kind)),
                if impact.title.is_empty() {
                    impact.entity_id.as_str()
                } else {
                    impact.title.as_str()
                }
            );
            paint(model, &line);
            ui.label(line);
        }
    }
    paint(model, "复核记录");
    paint(model, "复核说明");
    ui.label(RichText::new(crate::i18n::tr(model.locale, "复核说明")).color(palette.text_secondary));
    ui.add(
        TextEdit::multiline(&mut model.versions.review_note)
            .desired_rows(3)
            .desired_width(f32::INFINITY),
    );
    ui.horizontal(|ui| {
        if detail.change.status == ReviewStatus::Reviewed {
            if ui.button(crate::i18n::tr(model.locale, "重新待复核")).clicked() {
                *action = VersionAction::Review(ReviewStatus::Pending);
            }
            if ui.button(crate::i18n::tr(model.locale, "保存复核说明")).clicked() {
                *action = VersionAction::Review(ReviewStatus::Reviewed);
            }
        } else if ui.button(crate::i18n::tr(model.locale, "标记已复核")).clicked() {
            *action = VersionAction::Review(ReviewStatus::Reviewed);
        }
        let status = model.trf(
            "复核状态：{}",
            &[crate::i18n::tr(
                model.locale,
                review_label(detail.change.status),
            )],
        );
        paint(model, &status);
        ui.label(RichText::new(status).color(palette.text_muted));
    });
}

fn article_side(
    ui: &mut egui::Ui,
    model: &mut ShellModel,
    palette: Palette,
    title: impl AsRef<str>,
    articles: &[vault_regulations::RegulationVersionArticle],
    action: &mut VersionAction,
) {
    let title = title.as_ref();
    paint(model, title);
    ui.label(RichText::new(crate::i18n::tr(model.locale, title)).color(palette.text_heading).strong());
    if articles.is_empty() {
        let empty = crate::i18n::tr(model.locale, "此版本无对应条款。");
        paint(model, empty.clone());
        ui.label(RichText::new(empty).color(palette.text_muted));
        return;
    }
    for article in articles {
        let heading = [article.number.as_str(), article.title.as_str()]
            .into_iter()
            .filter(|part| !part.is_empty())
            .collect::<Vec<_>>()
            .join(" · ");
        let heading = if heading.is_empty() {
            crate::i18n::tr(model.locale, "无编号条款").to_string()
        } else {
            heading
        };
        paint(model, &heading);
        ui.label(RichText::new(heading).strong());
        let status = model.trf(
            "关联时评价：{}",
            &[crate::i18n::tr(
                model.locale,
                assessment_label(&article.assessment_status),
            )],
        );
        paint(model, &status);
        ui.label(RichText::new(status).color(palette.text_muted).size(12.0));
        let content = if article.content.is_empty() {
            crate::i18n::tr(model.locale, "无正文").to_string()
        } else {
            article.content.clone()
        };
        paint(model, &content);
        ui.label(content);
        let button = model.tr("打开{title}").replace("{title}", &title);
        if ui.button(button).clicked() {
            *action = VersionAction::OpenArticle {
                file_id: article.file_id.clone(),
                article_id: article.article_id.clone(),
            };
        }
    }
}

fn history_section(
    ui: &mut egui::Ui,
    model: &mut ShellModel,
    palette: Palette,
    files: &[RegulationVersionFile],
    action: &mut VersionAction,
) {
    let Some(comparison) = model
        .version_comparisons()
        .into_iter()
        .find(|item| item.id == model.versions.comparison_id)
    else {
        return;
    };
    let series = files
        .iter()
        .find(|file| file.id == comparison.older_file_id)
        .and_then(|file| file.version.as_ref())
        .map(|version| version.series_id.clone());
    let Some(series) = series else {
        return;
    };
    let mut series_files = files
        .iter()
        .filter(|file| {
            file.version
                .as_ref()
                .is_some_and(|version| version.series_id == series)
        })
        .cloned()
        .collect::<Vec<_>>();
    series_files.sort_by_key(|file| {
        file.version
            .as_ref()
            .map(|version| version.sequence)
            .unwrap_or(0)
    });
    ui.separator();
    let history_heading = model.tr("版本历史");
    paint(model, &history_heading);
    ui.heading(RichText::new(history_heading).color(palette.text_heading));
    for file in &series_files {
        let Some(version) = &file.version else {
            continue;
        };
        let latest = if version.is_latest {
            crate::i18n::tr(model.locale, " · 最新关联版本")
        } else {
            String::new()
        };
        let heading = model
            .tr("{} · 第 {} 版{latest}")
            .replace("{}", &version.label)
            .replacen("{}", &version.sequence.to_string(), 1)
            .replace("{latest}", &latest);
        paint(model, &heading);
        ui.label(RichText::new(heading).strong());
        let name = if file.file_name != file.title && !file.file_name.is_empty() {
            format!("{} · {}", file.title, file.file_name)
        } else {
            file.title.clone()
        };
        paint(model, &name);
        ui.label(RichText::new(name).color(palette.text_secondary));
        for (label, value) in [
            (crate::i18n::tr(model.locale, "法律效力"), version.legal_status.label()),
            (crate::i18n::tr(model.locale, "文号"), version.document_number.as_deref().unwrap_or("—")),
            (crate::i18n::tr(model.locale, "地区"), version.jurisdiction.as_deref().unwrap_or("—")),
            (crate::i18n::tr(model.locale, "发文机构"), file.publish_org.as_deref().unwrap_or("—")),
            (crate::i18n::tr(model.locale, "发布日期"), file.publish_date.as_deref().unwrap_or("—")),
            (crate::i18n::tr(model.locale, "生效日期"), file.effective_date.as_deref().unwrap_or("—")),
            (crate::i18n::tr(model.locale, "失效日期"), version.expires_on.as_deref().unwrap_or("—")),
        ] {
            let line = format!("{label}：{value}");
            paint(model, &line);
            ui.label(RichText::new(line).size(12.0));
        }
        ui.horizontal(|ui| {
            if ui.button(crate::i18n::tr(model.locale, "打开法规")).clicked() {
                *action = VersionAction::OpenArticle {
                    file_id: file.id.clone(),
                    article_id: String::new(),
                };
            }
            if ui.button(crate::i18n::tr(model.locale, "编辑版本资料")).clicked() {
                *action = VersionAction::BeginEdit(file.id.clone());
            }
        });
        if model.versions.editing_file_id.as_deref() == Some(file.id.as_str()) {
            metadata_form(ui, model, palette, action);
        }
        ui.add_space(8.0);
    }
}

fn metadata_form(
    ui: &mut egui::Ui,
    model: &mut ShellModel,
    palette: Palette,
    action: &mut VersionAction,
) {
    ui.label(RichText::new(crate::i18n::tr(model.locale, "版本标签")).color(palette.text_secondary));
    ui.add(TextEdit::singleline(&mut model.versions.edit_label).desired_width(f32::INFINITY));
    ui.label(RichText::new(crate::i18n::tr(model.locale, "文号")).color(palette.text_secondary));
    ui.add(
        TextEdit::singleline(&mut model.versions.edit_document_number).desired_width(f32::INFINITY),
    );
    ui.label(RichText::new(crate::i18n::tr(model.locale, "地区")).color(palette.text_secondary));
    ui.add(
        TextEdit::singleline(&mut model.versions.edit_jurisdiction).desired_width(f32::INFINITY),
    );
    ui.label(RichText::new(crate::i18n::tr(model.locale, "法律效力")).color(palette.text_secondary));
    let current =
        LegalStatus::parse(&model.versions.edit_legal_status).unwrap_or(LegalStatus::Unknown);
    egui::ComboBox::from_id_salt("legal-status")
        .selected_text(current.label())
        .show_ui(ui, |ui| {
            for status in LEGAL_STATUSES {
                if ui
                    .selectable_label(current == *status, status.label())
                    .clicked()
                {
                    model.versions.edit_legal_status = status.as_str().to_string();
                }
            }
        });
    ui.label(RichText::new(crate::i18n::tr(model.locale, "失效日期")).color(palette.text_secondary));
    ui.add(
        TextEdit::singleline(&mut model.versions.edit_expires_on)
            .hint_text("YYYY-MM-DD")
            .desired_width(f32::INFINITY),
    );
    ui.horizontal(|ui| {
        if ui.button(crate::i18n::tr(model.locale, "保存版本资料")).clicked() {
            *action = VersionAction::SaveMetadata;
        }
        if ui.button(crate::i18n::tr(model.locale, "取消编辑")).clicked() {
            *action = VersionAction::CancelEdit;
        }
    });
}

fn show_scope(ctx: &egui::Context, model: &mut ShellModel, palette: Palette) {
    model.scope.painted.clear();
    let rows = model.scope_rows();
    let title = if model.scope_for_report() {
        model.tr("企业整体报告 · 选择法规依据")
    } else {
        model.tr("适用范围 · 选择法规依据")
    };
    let mut open = true;
    let mut action = ScopeAction::None;
    egui::Window::new(title)
        .open(&mut open)
        .default_size([720.0, 640.0])
        .min_size([420.0, 360.0])
        .resizable(true)
        .collapsible(false)
        .show(ctx, |ui| {
            scope_body(ui, model, palette, &rows, &mut action);
        });
    if !open {
        model.close_scope();
    }
    apply_scope(model, action);
}

fn scope_body(
    ui: &mut egui::Ui,
    model: &mut ShellModel,
    palette: Palette,
    rows: &[ScopeRow],
    action: &mut ScopeAction,
) {
    let scope_heading = model.tr("选择法规依据");
    paint_scope(model, &scope_heading);
    ui.heading(RichText::new(scope_heading).color(palette.text_heading));
    ui.label(
        RichText::new(crate::i18n::tr(model.locale, "按基准日判断每部法规是建议纳入、建议排除，还是日期矛盾需要确认。"))
            .color(palette.text_secondary),
    );
    paint_scope(model, "法规依据日期");
    ui.label(RichText::new(crate::i18n::tr(model.locale, "法规依据日期")).color(palette.text_secondary));
    ui.add(
        TextEdit::singleline(&mut model.scope.as_of)
            .hint_text("YYYY-MM-DD")
            .desired_width(220.0),
    );
    paint_scope(model, "查找法规");
    ui.label(RichText::new(crate::i18n::tr(model.locale, "查找法规")).color(palette.text_secondary));
    ui.add(
        TextEdit::singleline(&mut model.scope.filter)
            .hint_text(crate::i18n::tr(model.locale, "法规名称、版本、文号或地区"))
            .desired_width(f32::INFINITY),
    );
    if let Some(error) = model.scope.error.clone() {
        paint_scope(model, &error);
        ui.label(RichText::new(error).color(palette.danger));
    }
    let summary = model.scope_summary_line();
    if model.scope.preview.is_some() {
        paint_scope(model, &summary);
        ui.label(RichText::new(summary).color(palette.text_heading).strong());
    }
    let phrase = model.scope.filter.trim().to_lowercase();
    let visible = rows
        .iter()
        .filter(|row| phrase.is_empty() || row_matches(row, &phrase))
        .cloned()
        .collect::<Vec<_>>();
    if model.scope.as_of.trim().is_empty() {
        let hint = crate::i18n::tr(model.locale, "请选择日期。");
        paint_scope(model, hint.clone());
        ui.label(hint);
    } else if model.scope.preview.is_none() && model.scope.error.is_none() {
        let hint = crate::i18n::tr(model.locale, "正在读取法规范围…");
        paint_scope(model, hint.clone());
        ui.label(hint);
    } else if visible.is_empty() && model.scope.preview.is_some() {
        let hint = if rows.is_empty() {
            crate::i18n::tr(model.locale, "当前范围内没有法规文件。")
        } else {
            crate::i18n::tr(model.locale, "没有匹配的法规。")
        };
        paint_scope(model, hint.clone());
        ui.label(hint);
    } else {
        ScrollArea::vertical().max_height(280.0).show(ui, |ui| {
            for row in &visible {
                let mut checked = row.checked;
                let badge = if row.date_conflict {
                    model
                        .tr("{} · 日期矛盾需确认")
                        .replace("{}", &crate::i18n::tr(model.locale, &row.disposition_label))
                } else {
                    row.disposition_label.clone()
                };
                let status = row.legal_status_label.clone().unwrap_or_default();
                let title = match &row.label {
                    Some(label) if !label.is_empty() => format!("{} · {label}", row.title),
                    _ => row.title.clone(),
                };
                let line = format!("{title} {badge} {status} {}", row.explanation);
                paint_scope(model, &line);
                ui.checkbox(&mut checked, line);
                if checked != row.checked {
                    *action = ScopeAction::Toggle {
                        file_id: row.file_id.clone(),
                        checked,
                    };
                }
                if row.effective_date.is_some() || row.expires_on.is_some() {
                    let dates = [
                        row.effective_date
                            .as_ref()
                            .map(|date| model.tr("生效 {date}").replace("{date}", date)),
                        row.expires_on.as_ref().map(|date| model.tr("失效 {date}").replace("{date}", date)),
                    ]
                    .into_iter()
                    .flatten()
                    .collect::<Vec<_>>()
                    .join(" · ");
                    paint_scope(model, &dates);
                    ui.label(RichText::new(dates).color(palette.text_muted).size(12.0));
                }
            }
        });
    }
    if model.scope_needs_reason() {
        paint_scope(model, "选用理由（必填）");
        ui.label(RichText::new(crate::i18n::tr(model.locale, "选用理由（必填）")).color(palette.text_secondary));
        ui.label(
            RichText::new(crate::i18n::tr(model.locale, "选择非推荐法规或同系列多个版本时，请填写选用依据"))
                .color(palette.text_muted)
                .size(12.0),
        );
        ui.add(
            TextEdit::multiline(&mut model.scope.reason)
                .desired_rows(2)
                .desired_width(f32::INFINITY),
        );
    }
    let chosen = model.scope_selected_count();
    let footer = model
        .tr("已选 {chosen} 份法规 · 请核实地区及业务适用性")
        .replace("{chosen}", &chosen.to_string());
    paint_scope(model, &footer);
    ui.label(RichText::new(footer).color(palette.text_secondary));
    ui.horizontal(|ui| {
        if ui.button(crate::i18n::tr(model.locale, "取消")).clicked() {
            *action = ScopeAction::Cancel;
        }
        let confirm = if chosen == 0 {
            crate::i18n::tr(model.locale, "不选用法规并继续")
        } else {
            crate::i18n::tr(model.locale, "确认范围并继续")
        };
        paint_scope(model, confirm.clone());
        if ui
            .add_enabled(model.scope_can_confirm(), egui::Button::new(confirm))
            .clicked()
        {
            *action = ScopeAction::Confirm;
        }
    });
}

fn apply_version(model: &mut ShellModel, action: VersionAction) {
    match action {
        VersionAction::None => {}
        VersionAction::Link => {
            let older = model.versions.older_file_id.clone();
            let newer = model.versions.newer_file_id.clone();
            let older_label = model.versions.older_label.clone();
            let newer_label = model.versions.newer_label.clone();
            let _ = model.link_versions(&older, &newer, &older_label, &newer_label);
        }
        VersionAction::SelectComparison(id) => {
            model.versions.comparison_id = id;
            model.versions.selected_change_id.clear();
            model.versions.editing_file_id = None;
            let _ = model.reload_after_comparison();
        }
        VersionAction::SelectChange(id) => {
            let _ = model.select_version_change(&id);
        }
        VersionAction::Review(status) => {
            let _ = if status == ReviewStatus::Reviewed {
                model.mark_selected_reviewed()
            } else {
                model.mark_selected_pending()
            };
        }
        VersionAction::BeginEdit(file_id) => model.begin_metadata_edit(&file_id),
        VersionAction::CancelEdit => model.versions.editing_file_id = None,
        VersionAction::SaveMetadata => {
            let _ = model.save_metadata_draft();
        }
        VersionAction::OpenArticle {
            file_id,
            article_id,
        } => {
            let article = if article_id.is_empty() {
                None
            } else {
                Some(article_id.as_str())
            };
            let _ = model.open_version_article(&file_id, article);
        }
    }
}

fn apply_scope(model: &mut ShellModel, action: ScopeAction) {
    match action {
        ScopeAction::None => {}
        ScopeAction::Toggle { file_id, checked } => model.toggle_scope_file(&file_id, checked),
        ScopeAction::Confirm => {
            let _ = model.confirm_scope();
        }
        ScopeAction::Cancel => model.close_scope(),
    }
}

fn paint(model: &mut ShellModel, line: impl AsRef<str>) {
    model.versions.painted.push(line.as_ref().to_string());
}

fn paint_scope(model: &mut ShellModel, line: impl AsRef<str>) {
    model.scope.painted.push(line.as_ref().to_string());
}

fn file_option(file: &RegulationVersionFile) -> String {
    let mut parts = vec![if file.title.is_empty() {
        file.file_name.clone()
    } else {
        file.title.clone()
    }];
    if let Some(version) = &file.version {
        if !version.label.is_empty() {
            parts.push(version.label.clone());
        }
    }
    if let Some(date) = &file.publish_date {
        if !date.is_empty() {
            parts.push(date.clone());
        }
    }
    if !file.file_name.is_empty() && file.file_name != file.title {
        parts.push(file.file_name.clone());
    }
    parts.join(" · ")
}

fn comparison_label(
    item: &vault_regulations::RegulationVersionComparison,
    files: &[RegulationVersionFile],
) -> String {
    let name = |id: &str| {
        files
            .iter()
            .find(|file| file.id == id)
            .map(file_option)
            .unwrap_or_else(|| id.to_string())
    };
    format!(
        "{} → {}",
        name(&item.older_file_id),
        name(&item.newer_file_id)
    )
}

fn change_number(change: &RegulationVersionChange) -> String {
    if change.article_number.is_empty() {
        "无编号条款".to_string()
    } else {
        change.article_number.clone()
    }
}

fn change_label(kind: ChangeKind) -> &'static str {
    match kind {
        ChangeKind::Added => "新增",
        ChangeKind::Removed => "删除",
        ChangeKind::Changed => "修改",
        ChangeKind::Ambiguous => "待人工辨认",
    }
}

fn review_label(status: ReviewStatus) -> &'static str {
    match status {
        ReviewStatus::Pending => "待复核",
        ReviewStatus::Reviewed => "已复核",
    }
}

fn change_instruction(kind: ChangeKind) -> Option<&'static str> {
    match kind {
        ChangeKind::Ambiguous => Some("条款编号缺失或重复，请阅读两侧条款并人工辨认对应关系。"),
        ChangeKind::Added | ChangeKind::Removed => {
            Some("条款改号会分别列为删除与新增，请结合正文核对。")
        }
        ChangeKind::Changed => None,
    }
}

fn impact_label(kind: &str) -> &'static str {
    match kind {
        "assessment" => "条款评价",
        "reasoning" => "推理记录",
        "risk" => "风险记录",
        "measure" => "管控措施",
        "inspection" => "排查记录",
        "training" => "培训任务",
        _ => "引用",
    }
}

fn assessment_label(status: &str) -> &'static str {
    match status {
        "compliant" => "合规",
        "non_compliant" => "不合规",
        "not_applicable" => "不适用",
        _ => "未评价",
    }
}

const FILTERS: &[(&str, &str)] = &[
    ("all", "全部差异"),
    ("pending", "待复核"),
    ("reviewed", "已复核"),
    ("added", "新增"),
    ("removed", "删除"),
    ("changed", "修改"),
    ("ambiguous", "待人工辨认"),
];

const LEGAL_STATUSES: &[LegalStatus] = &[
    LegalStatus::Unknown,
    LegalStatus::NotYetEffective,
    LegalStatus::InForce,
    LegalStatus::Superseded,
    LegalStatus::Repealed,
];

fn filter_label(filter: &str) -> &'static str {
    FILTERS
        .iter()
        .find(|(id, _)| *id == filter)
        .map(|(_, label)| *label)
        .unwrap_or("全部差异")
}

fn row_matches(row: &ScopeRow, phrase: &str) -> bool {
    [
        Some(row.title.as_str()),
        row.label.as_deref(),
        row.document_number.as_deref(),
        row.jurisdiction.as_deref(),
    ]
    .into_iter()
    .flatten()
    .any(|value| value.to_lowercase().contains(phrase))
}
