//! 导入核对屏。文案是简体中文，字体沿用企业窗口已经装上的中文字体。

use egui::{RichText, ScrollArea, TextEdit};

use crate::import::{anchor_label, review_ready, status_label};
use crate::model::ShellModel;
use crate::theme::Palette;

enum Action {
    None,
    PickDocument,
    PickPng,
    Save,
    AskCommit,
    Commit,
    CancelPrompt,
    CancelJob(String),
    RetryJob(String),
    SelectJob(String),
    AddClause,
    DeleteClause(String),
    SplitClause(String),
    Merge,
    AssignBlock(usize),
    Activate(String),
    Back,
    CancelOcr,
    Close,
}

pub fn show(ctx: &egui::Context, model: &mut ShellModel, palette: Palette) {
    model.poll_ocr();
    if !model.import_window_open() {
        return;
    }
    let mut open = true;
    let mut action = Action::None;
    let mut edited = Vec::new();
    let mut toggles = Vec::new();
    egui::Window::new(model.tr("文档导入与核对"))
        .open(&mut open)
        .default_size([1040.0, 700.0])
        .min_size([640.0, 420.0])
        .resizable(true)
        .collapsible(false)
        .show(ctx, |ui| {
            header(ui, model, palette, &mut action);
            if let Some(error) = model.error() {
                ui.label(RichText::new(error).color(palette.danger));
            }
            if let Some(notice) = model.import_notice() {
                ui.label(RichText::new(model.tr(notice)).color(palette.warning));
            }
            ui.separator();
            ui.horizontal(|ui| {
                ui.vertical(|ui| {
                    ui.set_width(280.0);
                    job_list(ui, model, palette, &mut action);
                });
                ui.separator();
                ui.vertical(|ui| {
                    review(ui, model, palette, &mut action, &mut edited, &mut toggles);
                });
            });
            ui.separator();
            ocr_panel(ui, model, palette, &mut action);
        });
    model.set_import_open(open);
    for id in edited {
        model.note_content_edited(&id);
    }
    for (id, on) in toggles {
        model.toggle_clause_selected(&id, on);
    }
    apply(model, action);
}

fn apply(model: &mut ShellModel, action: Action) {
    match action {
        Action::None => {}
        Action::PickDocument => model.pick_import_file(),
        Action::PickPng => model.pick_ocr_png(),
        Action::Save => {
            let _ = model.save_import_draft();
        }
        Action::AskCommit => model.prepare_commit_prompt(),
        Action::Commit => {
            let _ = model.commit_import();
        }
        Action::CancelPrompt => model.imports.confirm = false,
        Action::CancelJob(id) => {
            let _ = model.cancel_import(&id);
        }
        Action::RetryJob(id) => {
            let _ = model.retry_import(&id);
        }
        Action::SelectJob(id) => {
            let _ = model.select_import(&id);
        }
        Action::AddClause => model.add_review_clause(),
        Action::DeleteClause(id) => model.delete_review_clause(&id),
        Action::SplitClause(id) => model.split_review_clause(&id),
        Action::Merge => model.merge_selected_clauses(),
        Action::AssignBlock(index) => model.assign_source_block(index),
        Action::Activate(id) => model.activate_clause(&id),
        Action::Back => model.close_review(),
        Action::CancelOcr => model.cancel_ocr(),
        Action::Close => model.set_import_open(false),
    }
}

fn header(ui: &mut egui::Ui, model: &ShellModel, palette: Palette, action: &mut Action) {
    ui.horizontal_wrapped(|ui| {
        ui.label(
            RichText::new(model.tr("文档导入与核对"))
                .color(palette.text_heading)
                .strong(),
        );
        if ui.button(model.tr("上传 PDF / DOCX")).clicked() {
            *action = Action::PickDocument;
        }
        if ui.button(model.tr("选择 PNG")).clicked() {
            *action = Action::PickPng;
        }
        if ui.button(model.tr("关闭")).clicked() {
            *action = Action::Close;
        }
    });
    ui.label(
        RichText::new(
            model.tr("解析后进入待核对。确认入库前不会写入条款表；入库后的条款都是未判定，需要人工复核。"),
        )
        .color(palette.text_muted)
        .size(12.0),
    );
}

fn job_list(ui: &mut egui::Ui, model: &ShellModel, palette: Palette, action: &mut Action) {
    ui.label(RichText::new(crate::i18n::tr(model.locale, "导入任务")).color(palette.text_heading));
    ui.label(
        RichText::new(crate::i18n::tr(model.locale, "解析一次只运行一个任务。待核对还不是已判定。"))
            .color(palette.text_muted)
            .size(12.0),
    );
    let jobs: Vec<_> = model
        .imports
        .jobs
        .iter()
        .map(|job| {
            (
                job.id.clone(),
                job.file_name.clone(),
                crate::i18n::tr(model.locale, status_label(job.status)),
                job.progress,
                job.error.clone(),
                job.status,
            )
        })
        .collect();
    if jobs.is_empty() {
        ui.label(
            RichText::new(crate::i18n::tr(model.locale, "还没有导入任务。上传法规文件后，解析任务会保存在此处。"))
                .color(palette.text_muted),
        );
        return;
    }
    ScrollArea::vertical().max_height(220.0).show(ui, |ui| {
        for (id, name, label, progress, error, status) in jobs {
            let selected = model.imports.selected_id.as_deref() == Some(id.as_str());
            let title = format!("{name}\n{label} · {}%", (progress * 100.0).round() as i32);
            if ui.selectable_label(selected, title).clicked() {
                *action = Action::SelectJob(id.clone());
            }
            if let Some(error) = error {
                ui.label(RichText::new(error).color(palette.danger).size(11.0));
            }
            ui.horizontal(|ui| {
                if status == vault_docs::ImportStatus::NeedsReview
                    && ui.button(crate::i18n::tr(model.locale, "继续核对")).clicked()
                {
                    *action = Action::SelectJob(id.clone());
                }
                if matches!(
                    status,
                    vault_docs::ImportStatus::Pending
                        | vault_docs::ImportStatus::Parsing
                        | vault_docs::ImportStatus::NeedsReview
                        | vault_docs::ImportStatus::Failed
                        | vault_docs::ImportStatus::Interrupted
                ) && ui.button(crate::i18n::tr(model.locale, "取消")).clicked()
                {
                    *action = Action::CancelJob(id.clone());
                }
                if matches!(
                    status,
                    vault_docs::ImportStatus::Failed
                        | vault_docs::ImportStatus::Cancelled
                        | vault_docs::ImportStatus::Interrupted
                ) && ui.button(crate::i18n::tr(model.locale, "重试")).clicked()
                {
                    *action = Action::RetryJob(id);
                }
            });
            ui.separator();
        }
    });
}

fn review(
    ui: &mut egui::Ui,
    model: &mut ShellModel,
    palette: Palette,
    action: &mut Action,
    edited: &mut Vec<String>,
    toggles: &mut Vec<(String, bool)>,
) {
    if model.imports.show_review {
        if let Some(editor) = &model.imports.editor {
            let file_name = editor.file_name.clone();
            let count = editor.clauses.len();
            ui.horizontal(|ui| {
                ui.label(
                    RichText::new(crate::i18n::tr(model.locale, "核对法规草稿"))
                        .color(palette.text_heading)
                        .strong(),
                );
                if ui.button(crate::i18n::tr(model.locale, "返回任务")).clicked() {
                    *action = Action::Back;
                }
            });
            ui.label(
                RichText::new(
                    model
                        .tr("{file_name} · {count} 条待核对")
                        .replace("{file_name}", &file_name)
                        .replace("{count}", &count.to_string()),
                )
                .color(palette.text_muted),
            );
        }
        for warning in model.review_warnings() {
            ui.label(RichText::new(warning).color(palette.warning).size(12.0));
        }
        let show_source = model
            .imports
            .editor
            .as_ref()
            .is_some_and(|editor| editor.show_source);
        ui.horizontal(|ui| {
            if ui.selectable_label(!show_source, crate::i18n::tr(model.locale, "核对稿")).clicked() {
                model.set_review_source(false);
            }
            if ui.selectable_label(show_source, crate::i18n::tr(model.locale, "原文来源")).clicked() {
                model.set_review_source(true);
            }
        });
        if show_source {
            source_view(ui, model, palette, action);
        } else {
            draft_view(ui, model, palette, action, edited, toggles);
        }
        footer(ui, model, palette, action);
        commit_dialog(ui, model, palette, action);
        return;
    }
    if let Some(id) = model.imports.selected_id.clone() {
        let queued = crate::i18n::tr(model.locale, "排队中");
        let label = model.import_status_label(&id).unwrap_or(queued.as_str());
        ui.label(RichText::new(label).color(palette.text_heading).strong());
        if label == crate::i18n::tr(model.locale, "已入库") {
            ui.label(
                RichText::new(crate::i18n::tr(model.locale, "法规已加入当前企业法规库。条款在中间的条款表里，状态是未判定。"))
                    .color(palette.text_secondary),
            );
        } else if label == crate::i18n::tr(model.locale, "待核对") {
            ui.label(
                RichText::new(crate::i18n::tr(model.locale, "等待人工核对。这些条款还没有写入条款表。"))
                    .color(palette.text_secondary),
            );
        } else {
            ui.label(RichText::new(crate::i18n::tr(model.locale, "选择继续核对、重试或取消。")).color(palette.text_muted));
        }
        return;
    }
    ui.label(RichText::new(crate::i18n::tr(model.locale, "选择一个任务开始")).color(palette.text_heading));
    ui.label(
        RichText::new(crate::i18n::tr(model.locale, "PDF 和 DOCX 会先解析成可编辑草稿。只有点击“确认入库”后，法规和条款才会写入正式法规库，并且全部保持未判定。"))
            .color(palette.text_muted),
    );
}

fn source_view(ui: &mut egui::Ui, model: &ShellModel, palette: Palette, action: &mut Action) {
    ui.label(RichText::new(crate::i18n::tr(model.locale, "原文来源")).color(palette.text_secondary));
    if model.imports.blocks.is_empty() {
        ui.label(RichText::new(crate::i18n::tr(model.locale, "这份草稿没有可验证的页或段索引。")).color(palette.text_muted));
    }
    ScrollArea::vertical().max_height(360.0).show(ui, |ui| {
        for (index, block) in model.imports.blocks.iter().enumerate() {
            let text = format!("{}\n{}", block.label, block.excerpt);
            if ui.button(text).clicked() {
                *action = Action::AssignBlock(index);
            }
        }
        if !model.imports.normalized_text.is_empty() {
            ui.separator();
            ui.label(
                RichText::new(crate::i18n::tr(model.locale, "规范化原文"))
                    .color(palette.text_muted)
                    .size(12.0),
            );
            ui.label(
                RichText::new(snippet(&model.imports.normalized_text, 1200))
                    .color(palette.text_primary),
            );
        }
    });
}

fn draft_view(
    ui: &mut egui::Ui,
    model: &mut ShellModel,
    palette: Palette,
    action: &mut Action,
    edited: &mut Vec<String>,
    toggles: &mut Vec<(String, bool)>,
) {
    let Some(editor) = &mut model.imports.editor else {
        return;
    };
    ui.label(RichText::new(crate::i18n::tr(model.locale, "法规信息")).color(palette.text_secondary));
    ui.add(
        TextEdit::singleline(&mut editor.regulation_name)
            .hint_text(crate::i18n::tr(model.locale, "法规名称 *"))
            .desired_width(f32::INFINITY),
    );
    ui.horizontal(|ui| {
        ui.add(
            TextEdit::singleline(&mut editor.publish_org)
                .hint_text(crate::i18n::tr(model.locale, "发布机构"))
                .desired_width(180.0),
        );
        ui.add(
            TextEdit::singleline(&mut editor.publish_date)
                .hint_text(crate::i18n::tr(model.locale, "发布日期"))
                .desired_width(140.0),
        );
    });
    ui.horizontal(|ui| {
        ui.add(
            TextEdit::singleline(&mut editor.effective_date)
                .hint_text(crate::i18n::tr(model.locale, "生效日期"))
                .desired_width(140.0),
        );
        ui.add(
            TextEdit::singleline(&mut editor.source_url)
                .hint_text(crate::i18n::tr(model.locale, "来源 URL"))
                .desired_width(220.0),
        );
    });
    ui.horizontal(|ui| {
        ui.label(RichText::new(crate::i18n::tr(model.locale, "条款核对")).color(palette.text_secondary));
        if editor.selected.len() >= 2 && ui.button(crate::i18n::tr(model.locale, "合并所选")).clicked() {
            *action = Action::Merge;
        }
        if ui.button(crate::i18n::tr(model.locale, "人工新增")).clicked() {
            *action = Action::AddClause;
        }
    });
    if editor.clauses.is_empty() {
        ui.label(
            RichText::new(crate::i18n::tr(model.locale, "尚无条款。可手动新增，再从原文来源中指定页或段。"))
                .color(palette.text_muted),
        );
        return;
    }
    ScrollArea::vertical().max_height(320.0).show(ui, |ui| {
        for index in 0..editor.clauses.len() {
            let id = editor.clauses[index].id.clone();
            let active = editor.active_id.as_deref() == Some(id.as_str());
            let located = if editor.clauses[index].anchor.is_some() {
                crate::i18n::tr(model.locale, "有来源定位")
            } else {
                crate::i18n::tr(model.locale, "未定位")
            };
            ui.horizontal_wrapped(|ui| {
                let mut on = editor.selected.iter().any(|item| item == &id);
                if ui.checkbox(&mut on, "").changed() {
                    toggles.push((id.clone(), on));
                }
                if ui
                    .selectable_label(active, format!("#{} · {located}", index + 1))
                    .clicked()
                {
                    *action = Action::Activate(id.clone());
                }
                if ui.button(crate::i18n::tr(model.locale, "按 --- 拆分")).clicked() {
                    *action = Action::SplitClause(id.clone());
                }
                if ui.button(crate::i18n::tr(model.locale, "删除")).clicked() {
                    *action = Action::DeleteClause(id.clone());
                }
            });
            ui.add(
                TextEdit::singleline(&mut editor.clauses[index].article_number)
                    .hint_text(crate::i18n::tr(model.locale, "条款编号"))
                    .desired_width(f32::INFINITY),
            );
            ui.add(
                TextEdit::singleline(&mut editor.clauses[index].title)
                    .hint_text(crate::i18n::tr(model.locale, "标题（可选）"))
                    .desired_width(f32::INFINITY),
            );
            let content = ui.add(
                TextEdit::multiline(&mut editor.clauses[index].content)
                    .hint_text(crate::i18n::tr(model.locale, "条款内容"))
                    .desired_rows(3)
                    .desired_width(f32::INFINITY),
            );
            if content.changed() {
                edited.push(id.clone());
            }
            if content.gained_focus() && matches!(*action, Action::None) {
                *action = Action::Activate(id);
            }
            if let Some(anchor) = &editor.clauses[index].anchor {
                ui.label(
                    RichText::new(anchor_label(anchor))
                        .color(palette.text_muted)
                        .size(11.0),
                );
            }
            ui.add_space(6.0);
        }
    });
}

fn footer(ui: &mut egui::Ui, model: &ShellModel, palette: Palette, action: &mut Action) {
    ui.separator();
    ui.horizontal_wrapped(|ui| {
        ui.label(
            RichText::new(crate::i18n::tr(model.locale, "确认入库前可以改条款、元数据和来源定位。"))
                .color(palette.text_muted)
                .size(11.0),
        );
        if ui.button(crate::i18n::tr(model.locale, "保存核对稿")).clicked() {
            *action = Action::Save;
        }
        let ready = model.imports.editor.as_ref().is_some_and(review_ready);
        if ui
            .add_enabled(ready, egui::Button::new(crate::i18n::tr(model.locale, "确认入库")))
            .clicked()
        {
            *action = Action::AskCommit;
        }
    });
}

fn commit_dialog(ui: &mut egui::Ui, model: &ShellModel, palette: Palette, action: &mut Action) {
    if !model.commit_prompt_open() {
        return;
    }
    let name = model
        .imports
        .editor
        .as_ref()
        .map(|editor| editor.regulation_name.clone())
        .unwrap_or_default();
    let count = model
        .imports
        .editor
        .as_ref()
        .map(|editor| editor.clauses.len())
        .unwrap_or(0);
    egui::Window::new(model.tr("确认加入法规库？"))
        .collapsible(false)
        .resizable(false)
        .anchor(egui::Align2::CENTER_CENTER, egui::Vec2::ZERO)
        .show(ui.ctx(), |ui| {
            ui.label(
                RichText::new(
                    model
                        .tr("「{name}」及其 {count} 条核对稿将保存到当前企业。确认前不会成为正式法规。")
                        .replace("{name}", &name)
                        .replace("{count}", &count.to_string()),
                )
                .color(palette.text_secondary),
            );
            ui.label(
                RichText::new(crate::i18n::tr(model.locale, "这些条款需要人工复核，入库后在条款表里显示为未判定，不会直接记成合规或不合规。"))
                    .color(palette.warning),
            );
            ui.horizontal(|ui| {
                if ui.button(crate::i18n::tr(model.locale, "继续核对")).clicked() {
                    *action = Action::CancelPrompt;
                }
                if ui.button(crate::i18n::tr(model.locale, "确认入库")).clicked() {
                    *action = Action::Commit;
                }
            });
        });
}

fn ocr_panel(ui: &mut egui::Ui, model: &ShellModel, palette: Palette, action: &mut Action) {
    ui.label(RichText::new(crate::i18n::tr(model.locale, "离线 OCR")).color(palette.text_heading));
    ui.label(
        RichText::new(crate::i18n::tr(model.locale, "只接受 PNG。边长不超过 8192，像素不超过 2000 万。同时只识别一页，第二页会返回 OCR_BUSY。"))
            .color(palette.text_muted)
            .size(12.0),
    );
    ui.horizontal(|ui| {
        if ui.button(crate::i18n::tr(model.locale, "识别所选 PNG")).clicked() {
            *action = Action::PickPng;
        }
        if ui.button(crate::i18n::tr(model.locale, "取消识别")).clicked() {
            *action = Action::CancelOcr;
        }
    });
    if let Some(error) = model.ocr_error() {
        ui.label(RichText::new(error).color(palette.danger));
    }
    if !model.ocr_text().is_empty() {
        ui.label(
            RichText::new(crate::i18n::tr(model.locale, "识别结果"))
                .color(palette.text_secondary)
                .size(12.0),
        );
        ui.label(RichText::new(snippet(model.ocr_text(), 500)).color(palette.text_primary));
    }
}

fn snippet(text: &str, max: usize) -> String {
    let count = text.chars().count();
    if count <= max {
        return text.to_string();
    }
    let head: String = text.chars().take(max).collect();
    format!("{head}…")
}
