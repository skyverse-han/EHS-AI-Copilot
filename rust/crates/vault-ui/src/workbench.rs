//! 法规工作台：左侧法规，中间虚拟条款表，右侧检索和关键词重合。风险分级、危险作业许可和安全培训各走一套三栏。

use egui::{Color32, RichText, ScrollArea, TextEdit};

use crate::desk::{
    visible_row_range, ManualJudgment, ARTICLE_ROW_HEIGHT, COMPACT_MAX_WIDTH, SCORE_DISCLAIMER,
};
use crate::model::{CompactPane, ShellModel, UNAVAILABLE_FEATURES};
use crate::theme::Palette;

pub fn show(ctx: &egui::Context, model: &mut ShellModel, palette: Palette) {
    model.ensure_compliance_loaded();
    handle_shortcuts(ctx, model);
    let compact = is_compact(ctx);
    top_bar(ctx, model, palette, compact);
    if model.training_open() {
        model.ensure_training_loaded();
        crate::training_view::show(ctx, model, palette, compact);
    } else if model.permit_open() {
        model.ensure_permit_loaded();
        crate::permit_view::show(ctx, model, palette, compact);
    } else if model.risk_open() {
        model.ensure_risk_loaded();
        crate::risk_view::show(ctx, model, palette, compact);
    } else if compact {
        egui::CentralPanel::default().show(ctx, |ui| match model.compact_pane {
            CompactPane::Navigation => navigation(ui, model, palette),
            CompactPane::Work => articles(ui, model, palette),
            CompactPane::Detail => details(ui, model, palette),
        });
    } else {
        if !model.left_collapsed {
            egui::SidePanel::left("compliance-nav")
                .resizable(true)
                .default_width(280.0)
                .width_range(200.0..=420.0)
                .show(ctx, |ui| navigation(ui, model, palette));
        }
        if !model.right_collapsed {
            egui::SidePanel::right("compliance-detail")
                .resizable(true)
                .default_width(360.0)
                .width_range(240.0..=520.0)
                .show(ctx, |ui| details(ui, model, palette));
        }
        egui::CentralPanel::default().show(ctx, |ui| articles(ui, model, palette));
    }
    non_compliance_dialog(ctx, model, palette);
    article_remediation_dialog(ctx, model, palette);
    crate::import_view::show(ctx, model, palette);
    crate::export_view::show(ctx, model, palette);
    crate::regulations_view::show(ctx, model, palette);
    crate::settings_view::show(ctx, model, palette);
    company_dialog(ctx, model, palette);
    metadata_dialog(ctx, model, palette);
}

fn is_compact(ctx: &egui::Context) -> bool {
    let width = ctx.screen_rect().width();
    width > 0.0 && width < COMPACT_MAX_WIDTH
}

fn handle_shortcuts(ctx: &egui::Context, model: &mut ShellModel) {
    let compact = is_compact(ctx);
    let side = ctx.input_mut(|input| {
        let shift = egui::Modifiers::COMMAND | egui::Modifiers::SHIFT;
        if input.consume_key(shift, egui::Key::B) {
            Some(true)
        } else if input.consume_key(egui::Modifiers::COMMAND, egui::Key::B) {
            Some(false)
        } else {
            None
        }
    });
    let Some(right) = side else {
        return;
    };
    if model.non_compliance_open() {
        return;
    }
    if compact {
        model.compact_pane = if right {
            if model.compact_pane == CompactPane::Detail {
                CompactPane::Work
            } else {
                CompactPane::Detail
            }
        } else if model.compact_pane == CompactPane::Navigation {
            CompactPane::Work
        } else {
            CompactPane::Navigation
        };
    } else if right {
        model.right_collapsed = !model.right_collapsed;
    } else {
        model.left_collapsed = !model.left_collapsed;
    }
}

fn top_bar(ctx: &egui::Context, model: &mut ShellModel, palette: Palette, compact: bool) {
    egui::TopBottomPanel::top("compliance-bar").show(ctx, |ui| {
        ui.horizontal_wrapped(|ui| {
            if ui
                .selectable_label(
                    !model.risk_open() && !model.permit_open() && !model.training_open(),
                    model.tr("法规合规"),
                )
                .clicked()
            {
                model.open_compliance_module();
            }
            if ui.selectable_label(model.risk_open(), model.tr("风险分级")).clicked() {
                model.open_risk_module();
            }
            if ui
                .selectable_label(model.permit_open(), model.tr("危险作业许可"))
                .clicked()
            {
                model.open_permit_module();
            }
            if ui
                .selectable_label(model.training_open(), model.tr("安全培训"))
                .clicked()
            {
                model.open_training_module();
            }
            if let Some(company) = model.active_company() {
                if ui
                    .button(RichText::new(company.name).color(palette.text_primary))
                    .clicked()
                {
                    model.open_company_dialog();
                }
            }
            if ui.button(model.tr("切换企业")).clicked() {
                model.open_company_dialog();
            }
            if ui.button(model.tr("简体中文")).clicked() {
                model.set_locale(crate::i18n::Locale::ZhCn);
            }
            if ui.button("English").clicked() {
                model.set_locale(crate::i18n::Locale::En);
            }
            let theme = if model.is_dark() {
                crate::i18n::tr(model.locale, "使用浅色")
            } else {
                crate::i18n::tr(model.locale, "使用深色")
            };
            if ui.button(theme).clicked() {
                model.toggle_theme();
            }
        });
        ui.horizontal_wrapped(|ui| {
            if compact {
                if ui
                    .selectable_label(model.compact_pane == CompactPane::Navigation, model.tr("导航"))
                    .clicked()
                {
                    model.compact_pane = CompactPane::Navigation;
                }
                if ui
                    .selectable_label(model.compact_pane == CompactPane::Work, model.tr("工作区"))
                    .clicked()
                {
                    model.compact_pane = CompactPane::Work;
                }
                if ui
                    .selectable_label(model.compact_pane == CompactPane::Detail, model.tr("详情"))
                    .clicked()
                {
                    model.compact_pane = CompactPane::Detail;
                }
            } else {
                let left = if model.left_collapsed {
                    crate::i18n::tr(model.locale, "展开导航")
                } else {
                    crate::i18n::tr(model.locale, "隐藏导航")
                };
                if ui.button(left).on_hover_text("Ctrl+B").clicked() {
                    model.left_collapsed = !model.left_collapsed;
                }
                let right = if model.right_collapsed {
                    crate::i18n::tr(model.locale, "展开详情")
                } else {
                    crate::i18n::tr(model.locale, "隐藏详情")
                };
                if ui.button(right).on_hover_text("Ctrl+Shift+B").clicked() {
                    model.right_collapsed = !model.right_collapsed;
                }
            }
            if ui.button(model.tr("导入文档")).clicked() {
                model.open_import();
            }
            if ui.button(model.tr("合规报告")).clicked() {
                model.open_export(crate::export_desk::ExportPane::Report);
            }
            if ui.button("Excel").clicked() {
                model.open_export(crate::export_desk::ExportPane::Excel);
            }
            if ui.button("Vault").clicked() {
                model.open_export(crate::export_desk::ExportPane::Vault);
            }
            if ui.button(model.tr("备份")).clicked() {
                model.open_export(crate::export_desk::ExportPane::Backup);
            }
            if ui.button(model.tr("法规版本")).clicked() {
                model.open_versions();
            }
            if ui.button(model.tr("适用范围")).clicked() {
                model.open_scope_dialog();
            }
            if ui.button(model.tr("设置")).clicked() {
                model.open_settings();
            }
            for (id, label) in UNAVAILABLE_FEATURES {
                if ui.button(*label).clicked() {
                    let _ = model.open_unavailable(id);
                }
            }
        });
        if let Some(error) = model.error() {
            ui.label(RichText::new(error).color(palette.danger));
        }
        if let Some(notice) = model.scope.notice.clone() {
            ui.label(RichText::new(notice).color(palette.success));
        }
    });
}

fn navigation(ui: &mut egui::Ui, model: &mut ShellModel, palette: Palette) {
    ui.heading(RichText::new(model.tr("法规")).color(palette.text_heading));
    ui.label(
        RichText::new(model.tr("录入法规名称后即可记条款。分类由人工指定。"))
            .color(palette.text_muted)
            .size(12.0),
    );
    ui.add(
        TextEdit::singleline(&mut model.desk.regulation_name)
            .hint_text(crate::i18n::tr(model.locale, "法规名称"))
            .desired_width(f32::INFINITY),
    );
    let choices = model.category_choices();
    let mut category = model.desk.category_id.clone();
    let selected = choices
        .iter()
        .find(|choice| choice.id == category)
        .map(|choice| choice.name.as_str())
        .map(|name| model.tr(name))
        .unwrap_or_else(|| model.tr("不指定分类"));
    egui::ComboBox::from_id_salt("regulation-category")
        .selected_text(selected)
        .width(ui.available_width())
        .show_ui(ui, |ui| {
            ui.selectable_value(&mut category, String::new(), model.tr("不指定分类"));
            for choice in &choices {
                ui.selectable_value(&mut category, choice.id.clone(), choice.name.as_str());
            }
        });
    model.desk.category_id = category;
    let name = model.desk.regulation_name.clone();
    let category_id = model.desk.category_id.clone();
    if ui
        .add_enabled(!name.trim().is_empty(), egui::Button::new(model.tr("录入法规")))
        .clicked()
    {
        let category = if category_id.trim().is_empty() {
            None
        } else {
            Some(category_id.as_str())
        };
        let _ = model.create_regulation(&name, category);
    }
    ui.horizontal_wrapped(|ui| {
        if ui.button(model.tr("编辑法规信息")).clicked() {
            let _ = model.open_regulation_metadata();
        }
        if ui.button(model.tr("批量删除")).clicked() {
            if let Err(error) = model.delete_selected_regulations() {
                model.error = Some(error.message);
            }
        }
    });
    ui.separator();
    let files = model.regulations();
    if files.is_empty() {
        ui.label(RichText::new(model.tr("还没有法规。")).color(palette.text_muted));
        return;
    }
    let height = ui.available_height().max(120.0);
    ScrollArea::vertical()
        .max_height(height)
        .show_rows(ui, 56.0, files.len(), |ui, range| {
            for file in &files[range] {
                ui.horizontal(|ui| {
                    let mut checked = model
                        .desk
                        .selected_file_ids
                        .iter()
                        .any(|id| id == &file.id);
                    if ui.checkbox(&mut checked, "").changed() {
                        model.toggle_file_selection(&file.id);
                    }
                    let selected = model.desk.selected_file_id.as_deref() == Some(file.id.as_str());
                    let category = file
                        .category_name
                        .as_deref()
                        .map(|name| model.tr(name))
                        .unwrap_or_else(|| model.tr("未分类"));
                    let text = format!(
                        "{}\n{}",
                        file.name,
                        model.trf("{} · {} 条", &[category, file.article_count.to_string()])
                    );
                    if ui.selectable_label(selected, text).clicked() {
                        let _ = model.select_file(&file.id);
                    }
                });
            }
        });
}

fn articles(ui: &mut egui::Ui, model: &mut ShellModel, palette: Palette) {
    ui.heading(RichText::new(model.tr("条款")).color(palette.text_heading));
    let counts = model.status_counts();
    ui.label(
        RichText::new(model.trf(
            "人工判定 · 合规 {} · 不合规 {} · 不适用 {} · 未判定 {}",
            &[
                counts[1].2.to_string(),
                counts[2].2.to_string(),
                counts[3].2.to_string(),
                counts[4].2.to_string(),
            ],
        ))
        .color(palette.text_secondary),
    );
    ui.horizontal_wrapped(|ui| {
        for (filter, label, count) in counts {
            let text = format!("{count} {}", model.tr(label));
            if ui
                .selectable_label(model.desk.filter == filter, text)
                .clicked()
            {
                model.set_filter(filter);
            }
        }
    });
    if model.desk.selected_file_id.is_none() {
        ui.label(RichText::new(model.tr("请先在左侧录入一部法规。")).color(palette.text_muted));
        return;
    }
    ui.add(
        TextEdit::singleline(&mut model.desk.article_number)
            .hint_text(crate::i18n::tr(model.locale, "条款编号，如第一条"))
            .desired_width(220.0),
    );
    ui.add(
        TextEdit::multiline(&mut model.desk.article_content)
            .hint_text(crate::i18n::tr(model.locale, "条款内容"))
            .desired_rows(3)
            .desired_width(f32::INFINITY),
    );
    let number = model.desk.article_number.clone();
    let content = model.desk.article_content.clone();
    if ui
        .add_enabled(
            !number.trim().is_empty() && !content.trim().is_empty(),
            egui::Button::new(model.tr("确认添加")),
        )
        .clicked()
    {
        let _ = model.create_article(&number, &content);
    }
    ui.horizontal_wrapped(|ui| {
        if ui.button(model.tr("批量合规")).clicked() {
            let _ = model.batch_judge_selected(ManualJudgment::Compliant);
        }
        if ui.button(model.tr("批量不合规")).clicked() {
            let _ = model.batch_judge_selected(ManualJudgment::NonCompliant);
        }
        if ui.button(model.tr("批量不适用")).clicked() {
            let _ = model.batch_judge_selected(ManualJudgment::NotApplicable);
        }
        if ui.button(model.tr("批量未判定")).clicked() {
            let _ = model.batch_judge_selected(ManualJudgment::Unassessed);
        }
    });
    if model.desk.selected_article_id.is_some() {
        ui.label(RichText::new(model.tr("条文")).color(palette.text_secondary));
        ui.add(
            TextEdit::multiline(&mut model.desk.article_edit)
                .desired_rows(3)
                .desired_width(f32::INFINITY),
        );
        if ui.button(model.tr("保存条文")).clicked() {
            let _ = model.save_selected_article_text();
        }
        ui.label(RichText::new(model.tr("备注")).color(palette.text_secondary));
        ui.add(
            TextEdit::multiline(&mut model.desk.note_edit)
                .desired_rows(2)
                .desired_width(f32::INFINITY),
        );
        if ui.button(model.tr("保存备注")).clicked() {
            let _ = model.save_selected_article_note();
        }
        ui.label(RichText::new(model.tr("证据附件")).color(palette.text_secondary));
        ui.add(
            TextEdit::singleline(&mut model.desk.evidence_note)
                .hint_text(crate::i18n::tr(model.locale, "附件备注"))
                .desired_width(f32::INFINITY),
        );
        if ui.button(model.tr("选择附件")).clicked() {
            if let Some(path) = rfd::FileDialog::new().set_title(model.tr("选择条款附件")).pick_file() {
                let _ = model.add_selected_article_evidence(&path);
            }
        }
        let evidence = model.desk.evidence.clone();
        for item in evidence {
            ui.horizontal(|ui| {
                ui.label(format!("{} · {}", item.file_name, item.sha256));
                if ui.button(model.tr("删除")).clicked() {
                    let _ = model.delete_article_evidence_item(&item.id);
                }
            });
        }
        if let Some(article_id) = model.desk.selected_article_id.clone() {
            if model.article_status_label(&article_id) == Some("不合规")
                && ui.button(model.tr("创建整改工单")).clicked()
            {
                let _ = model.open_article_remediation();
            }
        }
    } else if let Some(text) = selected_text(model) {
        ui.label(RichText::new(snippet(&text, 180)).color(palette.text_primary));
    }
    if model.article_count() == 0 {
        ui.label(RichText::new(model.tr("这部法规还没有条款。")).color(palette.text_muted));
        model.note_painted(0.0, 0.0, Vec::new());
        return;
    }
    let viewport = ui.available_height().clamp(ARTICLE_ROW_HEIGHT, 10_000.0);
    let scroll = model.desk.article_scroll;
    let total = model.filtered_indexes().len();
    if total == 0 {
        ui.label(RichText::new(model.tr("没有符合筛选的条款。")).color(palette.text_muted));
        model.note_painted(scroll, viewport, Vec::new());
        return;
    }
    let range = visible_row_range(total, scroll, viewport);
    let rows = model.article_views(range.clone());
    let mut painted = Vec::new();
    let output = ScrollArea::vertical()
        .id_salt("article-rows")
        .scroll_offset(egui::vec2(0.0, scroll))
        .auto_shrink([false, false])
        .show(ui, |ui| {
            if range.start > 0 {
                ui.add_space(range.start as f32 * ARTICLE_ROW_HEIGHT);
            }
            for row in &rows {
                painted.push(row.id.clone());
                article_row(ui, model, palette, row);
            }
            let tail = total.saturating_sub(range.end);
            if tail > 0 {
                ui.add_space(tail as f32 * ARTICLE_ROW_HEIGHT);
            }
        });
    model.note_painted(scroll, viewport, painted);
    model.desk.article_scroll = output.state.offset.y.max(0.0);
}

fn article_row(
    ui: &mut egui::Ui,
    model: &mut ShellModel,
    palette: Palette,
    row: &crate::desk::ArticleRow,
) {
    let width = ui.available_width().max(1.0);
    ui.push_id(&row.id, |ui| {
        ui.allocate_ui_with_layout(
            egui::vec2(width, ARTICLE_ROW_HEIGHT),
            egui::Layout::left_to_right(egui::Align::Center),
            |ui| {
                let mut checked = model
                    .desk
                    .selected_article_ids
                    .iter()
                    .any(|id| id == &row.id);
                if ui.checkbox(&mut checked, "").changed() {
                    model.toggle_article_selection(&row.id);
                }
                let selected = model.desk.selected_article_id.as_deref() == Some(row.id.as_str());
                ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                    for judgment in [
                        ManualJudgment::Unassessed,
                        ManualJudgment::NotApplicable,
                        ManualJudgment::NonCompliant,
                        ManualJudgment::Compliant,
                    ] {
                        if status_button(ui, model, palette, judgment, row.judgment == judgment)
                            .clicked()
                        {
                            let _ = model.judge(&row.id, judgment);
                        }
                    }
                    let label = RichText::new(format!("{} {}", row.number, snippet(&row.content, 18)))
                        .size(13.0);
                    if ui
                        .add(egui::SelectableLabel::new(selected, label))
                        .clicked()
                    {
                        let _ = model.select_article(&row.id);
                    }
                });
            },
        );
    });
}

fn status_button(
    ui: &mut egui::Ui,
    model: &ShellModel,
    palette: Palette,
    judgment: ManualJudgment,
    active: bool,
) -> egui::Response {
    let color = match judgment {
        ManualJudgment::Compliant => palette.success,
        ManualJudgment::NonCompliant => palette.danger,
        ManualJudgment::NotApplicable => palette.info,
        ManualJudgment::Unassessed => palette.warning,
    };
    let label = model.tr(judgment.label());
    let text = if active {
        RichText::new(label)
            .size(12.0)
            .color(Color32::WHITE)
    } else {
        RichText::new(label).size(12.0).color(color)
    };
    let mut button = egui::Button::new(text);
    if active {
        button = button.fill(color);
    }
    ui.add(button)
}

fn details(ui: &mut egui::Ui, model: &mut ShellModel, palette: Palette) {
    ScrollArea::vertical().show(ui, |ui| {
        ui.heading(RichText::new(model.tr("检索")).color(palette.text_heading));
        ui.label(RichText::new(model.tr(SCORE_DISCLAIMER)).color(palette.warning));
        ui.add(
            TextEdit::singleline(&mut model.desk.search_query)
                .hint_text(crate::i18n::tr(model.locale, "检索词"))
                .desired_width(f32::INFINITY),
        );
        let query = model.desk.search_query.clone();
        if ui
            .add_enabled(!query.trim().is_empty(), egui::Button::new(model.tr("检索")))
            .clicked()
        {
            let _ = model.search();
        }
        let hits = model.desk.search_hits.clone();
        if hits.is_empty() {
            ui.label(
                RichText::new(model.tr("输入检索词后查找条款。这里的分数不是合规结论。"))
                    .color(palette.text_muted),
            );
        } else {
            ui.label(
                RichText::new(model.trf("找到 {} 条", &[hits.len().to_string()]))
                    .color(palette.text_secondary),
            );
            ScrollArea::vertical().max_height(220.0).show_rows(
                ui,
                48.0,
                hits.len(),
                |ui, range| {
                    for hit in &hits[range] {
                        let score = hit
                            .score
                            .map(|score| {
                                model
                                    .tr("检索排序分 {score:.2}，不是合规结论")
                                    .replace("{score:.2}", &format!("{score:.2}"))
                            })
                            .unwrap_or_else(|| model.tr("文本匹配，没有合规结论"));
                        let text = format!(
                            "{}\n{} {}\n{score}",
                            hit.regulation_name, hit.article_number, hit.snippet
                        );
                        if ui.button(text).clicked() {
                            let ticket = model.navigation_ticket();
                            let _ = model.complete_navigation(
                                &ticket,
                                &hit.regulation_file_id,
                                &hit.article_id,
                            );
                        }
                    }
                },
            );
        }
        ui.separator();
        ui.heading(RichText::new(model.tr("关键词候选")).color(palette.text_heading));
        ui.label(
            RichText::new(model.tr("文本重合只帮助查找相似条款，不能代替人工四态判定。"))
                .color(palette.text_muted)
                .size(12.0),
        );
        let keywords = model.keyword_hits().to_vec();
        if model.desk.selected_article_id.is_none() {
            ui.label(
                RichText::new(model.tr("选择一条条款后，这里列出与其他条款的文本重合。"))
                    .color(palette.text_muted),
            );
        } else if keywords.is_empty() {
            ui.label(
                RichText::new(model.tr("没有与其他条款重合的关键词。")).color(palette.text_muted),
            );
        } else {
            for hit in &keywords {
                let text = format!(
                    "{} {} {}\n{}",
                    hit.regulation_name,
                    hit.article_number,
                    model.tr(&hit.overlap_label()),
                    hit.snippet
                );
                if ui.button(text).clicked() {
                    let ticket = model.navigation_ticket();
                    let _ = model.complete_navigation(
                        &ticket,
                        &hit.regulation_file_id,
                        &hit.article_id,
                    );
                }
            }
        }
        ui.separator();
        ui.heading(RichText::new(model.tr("推理建议")).color(palette.text_heading));
        if model.desk.selected_article_id.is_some()
            && ui.button(model.tr("生成建议")).clicked()
        {
            let _ = model.generate_selected_reasoning();
        }
        for line in model.reasoning_lines() {
            ui.label(RichText::new(model.tr(line)).color(palette.text_secondary).size(12.0));
        }
        if model.desk.selected_article_id.is_some() && model.conclusion_absent() {
            ui.label(
                RichText::new(model.tr("没有合规结论。需要人工判定。")).color(palette.text_secondary),
            );
        }
        let logs = model.reasoning_logs().to_vec();
        if logs.is_empty() && model.desk.selected_article_id.is_some() {
            ui.label(
                RichText::new(model.tr("还没有可采纳或覆盖的推理日志。"))
                    .color(palette.text_muted)
                    .size(12.0),
            );
        }
        for log in logs {
            ui.label(RichText::new(&log.conclusion).color(palette.text_secondary).size(12.0));
            if log.user_action.is_none() {
                ui.horizontal_wrapped(|ui| {
                    if ui.button(model.tr("采纳")).clicked() {
                        let _ = model.adopt_selected_reasoning(&log.id);
                    }
                    if ui.button(model.tr("覆盖建议")).clicked() {
                        let _ = model.override_selected_reasoning(&log.id);
                    }
                    if ui.button(model.tr("跳过")).clicked() {
                        let _ = model.skip_selected_reasoning(&log.id);
                    }
                });
            } else if let Some(action) = &log.user_action {
                let label = match action.as_str() {
                    "accepted" => crate::i18n::tr(model.locale, "已采纳"),
                    "overridden" => crate::i18n::tr(model.locale, "已覆盖"),
                    "skipped" => crate::i18n::tr(model.locale, "已跳过"),
                    other => other.to_string(),
                };
                ui.label(RichText::new(label).color(palette.success).size(12.0));
            }
        }
        if model.desk.selected_article_id.is_some() {
            ui.label(RichText::new(model.tr("覆盖原因")).color(palette.text_secondary));
            ui.add(
                TextEdit::singleline(&mut model.desk.override_reason)
                    .hint_text(crate::i18n::tr(model.locale, "覆盖建议必须填写原因"))
                    .desired_width(f32::INFINITY),
            );
            ui.horizontal_wrapped(|ui| {
                if ui
                    .selectable_label(model.desk.override_compliant, model.tr("覆盖为合规"))
                    .clicked()
                {
                    model.desk.override_compliant = true;
                }
                if ui
                    .selectable_label(!model.desk.override_compliant, model.tr("覆盖为不合规"))
                    .clicked()
                {
                    model.desk.override_compliant = false;
                }
            });
        }
        ui.separator();
        ui.heading(RichText::new(model.tr("嵌入")).color(palette.text_heading));
        let state = if model.embedding_available() {
            crate::i18n::tr(model.locale, "可用")
        } else {
            crate::i18n::tr(model.locale, "不可用")
        };
        ui.label(
            RichText::new(format!("{} {}", model.tr("嵌入"), state))
                .color(palette.text_secondary),
        );
        ui.label(
            RichText::new(model.tr(model.embedding_reason()))
                .color(palette.text_muted)
                .size(12.0),
        );
        if ui.button(model.tr("检查嵌入")).clicked() {
            model.probe_embedding();
        }
        if let Some(code) = model.embedding_code() {
            ui.label(RichText::new(code).color(palette.danger).size(12.0));
        }
    });
}

fn non_compliance_dialog(ctx: &egui::Context, model: &mut ShellModel, palette: Palette) {
    let Some(mut draft) = model.desk.draft.clone() else {
        return;
    };
    let mut action = 0;
    egui::Window::new(model.tr("不合规详情"))
        .collapsible(false)
        .resizable(false)
        .anchor(egui::Align2::CENTER_CENTER, egui::Vec2::ZERO)
        .show(ctx, |ui| {
            ui.label(
                RichText::new(model.tr("请填写不合规条款的详细信息和整改计划"))
                    .color(palette.text_muted),
            );
            ui.label(model.tr("不合规情况描述 *"));
            ui.add(
                TextEdit::multiline(&mut draft.description)
                    .hint_text(model.tr("请描述不合规的具体情况..."))
                    .desired_rows(3)
                    .desired_width(360.0),
            );
            ui.label(model.tr("整改措施"));
            ui.add(
                TextEdit::multiline(&mut draft.remediation_plan)
                    .desired_rows(3)
                    .desired_width(360.0),
            );
            ui.label(model.tr("整改负责人"));
            ui.add(
                TextEdit::singleline(&mut draft.responsible_person)
                    .hint_text(model.tr("姓名"))
                    .desired_width(360.0),
            );
            ui.label(model.tr("计划完成时间"));
            ui.add(
                TextEdit::singleline(&mut draft.deadline)
                    .hint_text(model.tr("例如 2026-12-31"))
                    .desired_width(360.0),
            );
            ui.horizontal(|ui| {
                if ui.button(model.tr("取消")).clicked() {
                    action = 2;
                }
                if ui
                    .add_enabled(
                        !draft.description.trim().is_empty(),
                        egui::Button::new(model.tr("确认")),
                    )
                    .clicked()
                {
                    action = 1;
                }
            });
        });
    model.desk.draft = Some(draft);
    if action == 1 {
        let _ = model.confirm_non_compliance();
    } else if action == 2 {
        model.cancel_non_compliance();
    }
}

fn article_remediation_dialog(ctx: &egui::Context, model: &mut ShellModel, palette: Palette) {
    if !model.article_remediation_open() {
        return;
    }
    let mut action = 0;
    egui::Window::new(model.tr("创建整改工单"))
        .collapsible(false)
        .resizable(false)
        .anchor(egui::Align2::CENTER_CENTER, egui::Vec2::ZERO)
        .show(ctx, |ui| {
            ui.label(RichText::new(model.tr("整改标题")).color(palette.text_secondary));
            ui.add(
                TextEdit::singleline(&mut model.desk.article_rem_title).desired_width(360.0),
            );
            ui.label(RichText::new(model.tr("不合规情况描述 *")).color(palette.text_secondary));
            ui.add(
                TextEdit::multiline(&mut model.desk.article_rem_description)
                    .desired_rows(3)
                    .desired_width(360.0),
            );
            ui.label(RichText::new(model.tr("整改负责人")).color(palette.text_secondary));
            ui.add(
                TextEdit::singleline(&mut model.desk.article_rem_person).desired_width(360.0),
            );
            ui.label(RichText::new(model.tr("计划完成时间")).color(palette.text_secondary));
            let deadline_hint = model.tr("例如 2026-12-31");
            ui.add(
                TextEdit::singleline(&mut model.desk.article_rem_deadline)
                    .hint_text(deadline_hint)
                    .desired_width(360.0),
            );
            ui.label(RichText::new(model.tr("整改措施")).color(palette.text_secondary));
            ui.add(
                TextEdit::multiline(&mut model.desk.article_rem_plan)
                    .desired_rows(2)
                    .desired_width(360.0),
            );
            ui.label(RichText::new(model.tr("操作人")).color(palette.text_secondary));
            ui.add(
                TextEdit::singleline(&mut model.desk.article_rem_actor).desired_width(360.0),
            );
            ui.horizontal(|ui| {
                if ui.button(model.tr("取消")).clicked() {
                    action = 2;
                }
                if ui.button(model.tr("建立整改单")).clicked() {
                    action = 1;
                }
            });
        });
    if action == 1 {
        let _ = model.create_article_remediation();
    } else if action == 2 {
        model.close_article_remediation();
    }
}

fn company_dialog(ctx: &egui::Context, model: &mut ShellModel, palette: Palette) {
    if !model.company_dialog_open {
        return;
    }
    let mut open = true;
    let companies = model.listed_companies();
    let mut switch_to = None;
    let mut delete_id = None;
    let mut save_path = false;
    let mut pick_path = false;
    egui::Window::new(model.tr("切换企业"))
        .open(&mut open)
        .collapsible(false)
        .resizable(true)
        .default_size([420.0, 420.0])
        .show(ctx, |ui| {
            ui.label(RichText::new(model.tr("企业")).color(palette.text_heading));
            for company in &companies {
                ui.horizontal(|ui| {
                    ui.label(&company.name);
                    if ui.button(model.tr("切换")).clicked() {
                        switch_to = Some(company.id.clone());
                    }
                    if ui.button(model.tr("删除")).clicked() {
                        delete_id = Some(company.id.clone());
                    }
                });
            }
            if let Some(id) = model.company_delete_id.clone() {
                ui.label(RichText::new(model.tr("确认删除这家企业？")).color(palette.danger));
                if ui.button(model.tr("确认")).clicked() {
                    delete_id = Some(id);
                    model.company_delete_id = Some(String::new());
                }
                if ui.button(model.tr("取消")).clicked() {
                    model.company_delete_id = None;
                }
            }
            ui.separator();
            ui.label(RichText::new(model.tr("改数据目录")).color(palette.text_secondary));
            ui.add(
                TextEdit::singleline(&mut model.company_path_draft).desired_width(f32::INFINITY),
            );
            ui.horizontal(|ui| {
                if ui.button(model.tr("选择新的数据目录")).clicked() {
                    pick_path = true;
                }
                if ui.button(model.tr("保存数据目录")).clicked() {
                    save_path = true;
                }
            });
        });
    if !open {
        model.close_company_dialog();
    }
    if pick_path {
        if let Some(path) = rfd::FileDialog::new().pick_folder() {
            model.company_path_draft = path.to_string_lossy().into_owned();
        }
    }
    if let Some(id) = switch_to {
        if let Err(error) = model.switch_active_company(&id) {
            model.error = Some(error.message);
        }
    }
    if let Some(id) = delete_id {
        if model.company_delete_id.as_deref() == Some("") {
            if let Err(error) = model.delete_listed_company(&id) {
                model.error = Some(error.message);
            }
        } else {
            model.company_delete_id = Some(id);
        }
    }
    if save_path {
        let path = model.company_path_draft.clone();
        if let Err(error) = model.change_active_data_path(&path) {
            model.error = Some(error.message);
        }
    }
}

fn metadata_dialog(ctx: &egui::Context, model: &mut ShellModel, palette: Palette) {
    if !model.desk.metadata_open {
        return;
    }
    let mut open = true;
    let mut save = false;
    egui::Window::new(model.tr("编辑法规信息"))
        .open(&mut open)
        .collapsible(false)
        .show(ctx, |ui| {
            ui.label(RichText::new(model.tr("法规名称")).color(palette.text_secondary));
            ui.add(TextEdit::singleline(&mut model.desk.edit_name).desired_width(320.0));
            ui.label(RichText::new(model.tr("发布机关")).color(palette.text_secondary));
            ui.add(TextEdit::singleline(&mut model.desk.edit_org).desired_width(320.0));
            ui.label(RichText::new(model.tr("发布日期")).color(palette.text_secondary));
            ui.add(TextEdit::singleline(&mut model.desk.edit_publish).desired_width(320.0));
            ui.label(RichText::new(model.tr("生效日期")).color(palette.text_secondary));
            ui.add(TextEdit::singleline(&mut model.desk.edit_effective).desired_width(320.0));
            let choices = model.category_choices();
            egui::ComboBox::from_id_salt("edit-regulation-category")
                .selected_text(if model.desk.edit_category.is_empty() {
                    model.tr("不指定分类")
                } else {
                    choices
                        .iter()
                        .find(|choice| choice.id == model.desk.edit_category)
                        .map(|choice| choice.name.clone())
                        .unwrap_or_else(|| model.desk.edit_category.clone())
                })
                .show_ui(ui, |ui| {
                    let none = model.tr("不指定分类");
                    ui.selectable_value(&mut model.desk.edit_category, String::new(), none);
                    for choice in &choices {
                        ui.selectable_value(
                            &mut model.desk.edit_category,
                            choice.id.clone(),
                            choice.name.as_str(),
                        );
                    }
                });
            if ui.button(model.tr("保存法规信息")).clicked() {
                save = true;
            }
        });
    if !open {
        model.desk.metadata_open = false;
    }
    if save {
        let _ = model.save_regulation_metadata();
    }
}

fn selected_text(model: &ShellModel) -> Option<String> {
    let id = model.desk.selected_article_id.as_deref()?;
    model
        .desk
        .articles
        .iter()
        .find(|article| article.id == id)
        .map(|article| article.content.clone())
}

fn snippet(text: &str, max: usize) -> String {
    let count = text.chars().count();
    if count <= max {
        return text.to_string();
    }
    let head: String = text.chars().take(max).collect();
    format!("{head}…")
}
