//! 安全培训三栏。文案是简体中文。作业、章节修订和导出都走培训库。

use egui::{RichText, ScrollArea, TextEdit};

use crate::model::{CompactPane, ShellModel};
use crate::theme::Palette;
use crate::training_desk::{stage_name, status_label};
use vault_training::TrainingAudience;

enum Act {
    None,
    NewDraft,
    Create,
    Select(String),
    Delete(String),
    ApplyStage1,
    GenerateStage1,
    GenerateStage3,
    GenerateChapters,
    GenerateQuiz,
    OpenScope,
    RefreshScope,
    ToggleFile(String),
    CollectSources,
    CloseScope,
    ApplyStage3,
    SaveOutlineTitle,
    SaveChapter,
    Export,
    PickExport,
}

pub fn show(ctx: &egui::Context, model: &mut ShellModel, palette: Palette, compact: bool) {
    model.training.painted.clear();
    let mut action = Act::None;
    if compact {
        egui::CentralPanel::default().show(ctx, |ui| match model.compact_pane {
            CompactPane::Navigation => navigation(ui, model, palette, &mut action),
            CompactPane::Work => work(ui, model, palette, &mut action),
            CompactPane::Detail => detail(ui, model, palette, &mut action),
        });
    } else {
        if !model.left_collapsed {
            egui::SidePanel::left("training-nav")
                .resizable(true)
                .default_width(260.0)
                .width_range(200.0..=400.0)
                .show(ctx, |ui| navigation(ui, model, palette, &mut action));
        }
        if !model.right_collapsed {
            egui::SidePanel::right("training-detail")
                .resizable(true)
                .default_width(340.0)
                .width_range(240.0..=480.0)
                .show(ctx, |ui| detail(ui, model, palette, &mut action));
        }
        egui::CentralPanel::default().show(ctx, |ui| work(ui, model, palette, &mut action));
    }
    apply(model, action);
    if model.training.scope_open {
        scope_dialog(ctx, model, palette);
    }
}

fn apply(model: &mut ShellModel, action: Act) {
    let result = match action {
        Act::None => Ok(()),
        Act::NewDraft => {
            model.start_new_training_draft();
            Ok(())
        }
        Act::Create => model.create_training_from_form().map(|_| ()),
        Act::Select(id) => model.select_training_job(&id),
        Act::Delete(id) => model.delete_training_job(&id),
        Act::ApplyStage1 => model.apply_training_stage1_json(),
        Act::GenerateStage1 => model.generate_training_stage1_from_model(),
        Act::GenerateStage3 => model.generate_training_stage3_from_model(),
        Act::GenerateChapters => model.generate_training_chapters_from_model(),
        Act::GenerateQuiz => model.generate_training_quiz_from_model(),
        Act::OpenScope => model.open_training_scope(),
        Act::RefreshScope => model.refresh_training_scope(),
        Act::ToggleFile(id) => {
            model.toggle_training_scope_file(&id);
            Ok(())
        }
        Act::CollectSources => model.collect_training_sources_from_scope(),
        Act::CloseScope => {
            model.training.scope_open = false;
            Ok(())
        }
        Act::ApplyStage3 => model.apply_training_stage3_json(),
        Act::SaveOutlineTitle => model.save_training_outline_title(),
        Act::SaveChapter => model.save_training_chapter_from_form(),
        Act::Export => model.export_training_package_from_form().map(|_| ()),
        Act::PickExport => {
            if let Some(path) = rfd::FileDialog::new()
                .set_title(crate::i18n::tr(model.locale, "保存培训包"))
                .add_filter("ZIP", &["zip"])
                .set_file_name(crate::i18n::tr(model.locale, "培训包.zip"))
                .save_file()
            {
                model.training.export_path = path.to_string_lossy().into_owned();
            }
            Ok(())
        }
    };
    if let Err(error) = result {
        model.training.error = Some(error.message);
    }
}

fn navigation(ui: &mut egui::Ui, model: &mut ShellModel, palette: Palette, action: &mut Act) {
    heading(ui, model, palette, "安全培训管理");
    paint(model, "安全培训");
    ui.label(
        RichText::new(crate::i18n::tr(model.locale, "按受众和时长建立培训任务，从风险条目或整改工单收集法规依据。"))
            .color(palette.text_muted)
            .size(12.0),
    );
    if ui.button(crate::i18n::tr(model.locale, "新建")).clicked() {
        *action = Act::NewDraft;
    }
    ui.separator();
    heading(ui, model, palette, "任务列表");
    ScrollArea::vertical().show(ui, |ui| {
        if model.training.jobs.is_empty() {
            ui.label(RichText::new(crate::i18n::tr(model.locale, "暂无培训任务")).color(palette.text_muted));
            ui.label(
                RichText::new(crate::i18n::tr(model.locale, "点击上方「新建」开始"))
                    .color(palette.text_muted)
                    .size(12.0),
            );
        }
        let rows: Vec<(String, String, String, String)> = model
            .training
            .jobs
            .iter()
            .map(|job| {
                (
                    job.id.clone(),
                    job.input.topic.clone(),
                    model.trf(
                        "{} · {} 分钟 · {}",
                        &[
                            crate::i18n::tr(model.locale, job.input.audience.label()),
                            job.input.duration.to_string(),
                            crate::i18n::tr(model.locale, status_label(job.status)),
                        ],
                    ),
                    model.trf("阶段 {}/5", &[job.stage.to_string()]),
                )
            })
            .collect();
        let selected = model.training.current.as_ref().map(|job| job.id.clone());
        for (id, topic, line, stage) in rows {
            let active = selected.as_deref() == Some(id.as_str());
            ui.horizontal(|ui| {
                if ui.selectable_label(active, format!("{topic}\n{line}  {stage}")).clicked() {
                    *action = Act::Select(id.clone());
                }
                if ui.button(crate::i18n::tr(model.locale, "删除")).clicked() {
                    *action = Act::Delete(id);
                }
            });
        }
    });
    ui.separator();
    ui.label(
        RichText::new(model.trf(
            "共 {} 个任务 · {} 个已完成",
            &[
                model.training.jobs.len().to_string(),
                model
                    .training
                    .jobs
                    .iter()
                    .filter(|job| job.status == vault_training::JobStatus::Completed)
                    .count()
                    .to_string(),
            ],
        ))
        .color(palette.text_muted)
        .size(12.0),
    );
}

fn work(ui: &mut egui::Ui, model: &mut ShellModel, palette: Palette, action: &mut Act) {
    if let Some(job) = model.training.current.clone() {
        job_work(ui, model, palette, action, &job);
    } else {
        draft_form(ui, model, palette, action);
    }
    if let Some(error) = model.training_error().map(str::to_string) {
        paint(model, &error);
        ui.label(RichText::new(error).color(palette.danger));
    }
    if let Some(notice) = model.training_notice().map(str::to_string) {
        paint(model, &notice);
        ui.label(RichText::new(notice).color(palette.success));
    }
}

fn draft_form(ui: &mut egui::Ui, model: &mut ShellModel, palette: Palette, action: &mut Act) {
    heading(ui, model, palette, "安全培训内容生成器");
    paint(model, "测验每种题最多 40 道，并且至少一道");
    paint(model, "修订冲突不能覆盖保存");
    ui.label(
        RichText::new(crate::i18n::tr(model.locale, "阶段 1、大纲和题库走已配置模型。也可以粘贴 JSON。本地资料和章节保存直接写入企业库。"))
            .color(palette.text_muted)
            .size(12.0),
    );
    if !model.training.source_line.is_empty() {
        let line = model.training.source_line.clone();
        paint(model, &line);
        ui.label(RichText::new(line).color(palette.text_secondary));
    }
    field(ui, model.locale, palette, "培训主题", &mut model.training.topic, "例如：受限空间作业安全");
    ui.label(RichText::new(crate::i18n::tr(model.locale, "受众类型")).color(palette.text_secondary));
    ui.horizontal(|ui| {
        for (value, label) in [
            (TrainingAudience::NewEmployee, crate::i18n::tr(model.locale, "新员工")),
            (TrainingAudience::Operator, crate::i18n::tr(model.locale, "操作工")),
            (TrainingAudience::Manager, crate::i18n::tr(model.locale, "管理层")),
        ] {
            if ui
                .selectable_label(model.training.audience == value.as_str(), label)
                .clicked()
            {
                model.training.audience = value.as_str().into();
            }
        }
    });
    ui.label(RichText::new(crate::i18n::tr(model.locale, "培训时长")).color(palette.text_secondary));
    ui.horizontal(|ui| {
        for (value, label) in [("30", crate::i18n::tr(model.locale, "30 分钟")), ("60", crate::i18n::tr(model.locale, "1 小时")), ("120", crate::i18n::tr(model.locale, "2 小时")), ("240", crate::i18n::tr(model.locale, "半天（4小时）"))]
        {
            if ui
                .selectable_label(model.training.duration == value, label)
                .clicked()
            {
                model.training.duration = value.into();
            }
        }
    });
    field(ui, model.locale, palette, "行业类型（可选）", &mut model.training.industry, "制造业");
    field(ui, model.locale, palette, "特殊强调（可选）", &mut model.training.emphasis, "隔离");
    field(ui, model.locale, palette, "参与人数（可选）", &mut model.training.audience_count, "12");
    if ui.button(crate::i18n::tr(model.locale, "开始生成培训材料")).clicked() {
        *action = Act::Create;
    }
}

fn job_work(
    ui: &mut egui::Ui,
    model: &mut ShellModel,
    palette: Palette,
    action: &mut Act,
    job: &vault_training::TrainingJob,
) {
    heading(ui, model, palette, &job.input.topic);
    ui.label(
        RichText::new(model.trf(
            "{} · {} 分钟 · {} · 大纲修订 {}",
            &[
                crate::i18n::tr(model.locale, job.input.audience.label()),
                job.input.duration.to_string(),
                crate::i18n::tr(model.locale, status_label(job.status)),
                job.outline_revision.to_string(),
            ],
        ))
        .color(palette.text_secondary),
    );
    if let Some(snapshot) = &job.source_snapshot {
        let line = format!("{} · {}", snapshot.source.kind_label(), snapshot.title);
        paint(model, &line);
        ui.label(RichText::new(line).color(palette.text_secondary));
    }
    if ui.button(crate::i18n::tr(model.locale, "返回")).clicked() {
        *action = Act::NewDraft;
    }
    ui.separator();
    ui.horizontal_wrapped(|ui| {
        for stage in 1..=5 {
            ui.label(
                RichText::new(format!("{stage} {}", crate::i18n::tr(model.locale, stage_name(stage))))
                    .color(palette.text_muted)
                    .size(12.0),
            );
        }
    });
    if job.stage1_output.is_none() {
        heading(ui, model, palette, "阶段 1：需求解析");
        ui.label(RichText::new(crate::i18n::tr(model.locale, "粘贴需求解析 JSON")).color(palette.text_secondary));
        ui.add(
            TextEdit::multiline(&mut model.training.stage1_json)
                .hint_text("{\"objectives\":[],\"knowledgePoints\":[],\"searchKeywords\":[]}")
                .desired_width(f32::INFINITY)
                .desired_rows(4),
        );
        if ui.button(crate::i18n::tr(model.locale, "用已配置模型生成需求解析")).clicked() {
            *action = Act::GenerateStage1;
        }
        if ui.button(crate::i18n::tr(model.locale, "保存需求解析")).clicked() {
            *action = Act::ApplyStage1;
        }
    } else if job.stage2_output.is_none() {
        heading(ui, model, palette, "阶段 2：本地资料");
        if ui.button(crate::i18n::tr(model.locale, "继续阶段 2：本地资料")).clicked() {
            *action = Act::OpenScope;
        }
    } else if job.stage3_output.is_none() {
        heading(ui, model, palette, "阶段 3：大纲生成");
        ui.add(
            TextEdit::multiline(&mut model.training.stage3_json)
                .hint_text(crate::i18n::tr(model.locale, "粘贴培训大纲 JSON"))
                .desired_width(f32::INFINITY)
                .desired_rows(5),
        );
        if ui.button(crate::i18n::tr(model.locale, "用已配置模型生成大纲")).clicked() {
            *action = Act::GenerateStage3;
        }
        if ui.button(crate::i18n::tr(model.locale, "继续阶段 3：大纲生成")).clicked() {
            *action = Act::ApplyStage3;
        }
    } else {
        heading(ui, model, palette, "阶段 3：培训大纲");
        if let Some(outline) = &job.stage3_output {
            for (index, chapter) in outline.outline.chapters.iter().enumerate() {
                ui.label(model.trf(
                    "第{}章 {} · {} 分钟",
                    &[
                        (index + 1).to_string(),
                        chapter.title.clone(),
                        chapter.duration.to_string(),
                    ],
                ));
            }
        }
        field(ui, model.locale, palette, "第一章标题", &mut model.training.outline_title, "章节标题");
        if ui.button(crate::i18n::tr(model.locale, "保存修改")).clicked() {
            *action = Act::SaveOutlineTitle;
        }
        ui.label(
            RichText::new(crate::i18n::tr(model.locale, "修改大纲后需重新生成章节和培训包。"))
                .color(palette.text_muted)
                .size(12.0),
        );
        heading(ui, model, palette, "阶段 4：内容生成");
        if let Some(outline) = &job.stage3_output {
            for (index, chapter) in outline.outline.chapters.iter().enumerate() {
                let saved = job
                    .chapter_checkpoints
                    .as_ref()
                    .is_some_and(|map| map.contains_key(&(index as u32)));
                ui.label(format!(
                    "{} · {}",
                    chapter.title,
                    if saved { crate::i18n::tr(model.locale, "已保存") } else { crate::i18n::tr(model.locale, "待生成") }
                ));
            }
        }
        field(ui, model.locale, palette, "章节序号", &mut model.training.chapter_index, "0");
        field(
            ui,
            model.locale,
            palette,
            "保存时大纲修订号",
            &mut model.training.held_revision,
            "当前修订号",
        );
        ui.add(
            TextEdit::multiline(&mut model.training.chapter_json)
                .hint_text(crate::i18n::tr(model.locale, "粘贴本章 JSON"))
                .desired_width(f32::INFINITY)
                .desired_rows(5),
        );
        if ui.button(crate::i18n::tr(model.locale, "用已配置模型生成章节")).clicked() {
            *action = Act::GenerateChapters;
        }
        if ui.button(crate::i18n::tr(model.locale, "保存本章")).clicked() {
            *action = Act::SaveChapter;
        }
        if job.stage4_output.is_some() {
            heading(ui, model, palette, "阶段 5：导出输出");
            paint(model, "导出的 ZIP 里要有 PPTX");
            field(ui, model.locale, palette, "导出路径", &mut model.training.export_path, "培训包.zip");
            if ui.button(crate::i18n::tr(model.locale, "选择保存位置")).clicked() {
                *action = Act::PickExport;
            }
            ui.add(
                TextEdit::multiline(&mut model.training.quiz_json)
                    .hint_text(crate::i18n::tr(model.locale, "粘贴题库 JSON。每种题最多 40 道，并且至少一道。"))
                    .desired_width(f32::INFINITY)
                    .desired_rows(5),
            );
            if ui.button(crate::i18n::tr(model.locale, "用已配置模型生成题库")).clicked() {
                *action = Act::GenerateQuiz;
            }
            if ui.button(crate::i18n::tr(model.locale, "导出培训包")).clicked() {
                *action = Act::Export;
            }
        }
    }
}

fn detail(ui: &mut egui::Ui, model: &mut ShellModel, palette: Palette, _action: &mut Act) {
    heading(ui, model, palette, "内容预览");
    let Some(job) = model.training.current.clone() else {
        ui.label(RichText::new(crate::i18n::tr(model.locale, "选择或创建任务")).color(palette.text_muted));
        ui.label(
            RichText::new(crate::i18n::tr(model.locale, "在左侧面板选择已有任务，或创建新的培训任务"))
                .color(palette.text_muted)
                .size(12.0),
        );
        return;
    };
    ui.label(RichText::new(&job.input.topic).color(palette.text_secondary));
    if let Some(stage1) = &job.stage1_output {
        heading(ui, model, palette, "阶段 1：需求解析");
        ui.label(model.trf(
            "已生成 {} 个学习目标 / {} 个知识点 / {} 个关键词",
            &[
                stage1.objectives.len().to_string(),
                stage1.knowledge_points.len().to_string(),
                stage1.search_keywords.len().to_string(),
            ],
        ));
        for item in &stage1.objectives {
            ui.label(item);
        }
    }
    if let Some(stage2) = &job.stage2_output {
        heading(ui, model, palette, "阶段 2：本地资料");
        if let Some(scope) = &stage2.regulation_scope {
            ui.label(
                model
                    .tr("法规依据日期：{}")
                    .replace("{}", &scope.as_of),
            );
        }
        let verified = stage2
            .regulations
            .iter()
            .filter(|item| item.is_verified())
            .count();
        ui.label(
            model
                .tr("找到 {verified} 条本地法规")
                .replace("{verified}", &verified.to_string()),
        );
        for item in &stage2.regulations {
            ui.label(format!("{} {}", item.name, item.article));
            ui.label(&item.summary);
        }
    }
    if let Some(stage3) = &job.stage3_output {
        heading(ui, model, palette, "阶段 3：培训大纲");
        for (index, chapter) in stage3.outline.chapters.iter().enumerate() {
            ui.label(model.trf(
                "第{}章 {}",
                &[(index + 1).to_string(), chapter.title.clone()],
            ));
        }
    }
    if let Some(stage4) = &job.stage4_output {
        heading(ui, model, palette, "阶段 4：内容生成");
        ui.label(model.trf(
            "已生成 {} 个章节内容",
            &[stage4.chapters.len().to_string()],
        ));
        for chapter in &stage4.chapters {
            ui.label(&chapter.key_message);
        }
    }
    if let Some(stage5) = &job.stage5_outputs {
        heading(ui, model, palette, "阶段 5：导出完成");
        ui.label(crate::i18n::tr(model.locale, "培训材料生成完成！"));
        if let Some(path) = &stage5.package_path {
            ui.label(path);
        }
    }
}

fn scope_dialog(ctx: &egui::Context, model: &mut ShellModel, palette: Palette) {
    let mut action = Act::None;
    let mut open = true;
    egui::Window::new(model.tr("选择法规依据"))
        .open(&mut open)
        .default_size([640.0, 480.0])
        .show(ctx, |ui| {
            ui.label(RichText::new(crate::i18n::tr(model.locale, "法规依据日期")).color(palette.text_secondary));
            ui.add(TextEdit::singleline(&mut model.training.as_of).desired_width(160.0));
            if ui.button(crate::i18n::tr(model.locale, "按日期刷新范围")).clicked() {
                action = Act::RefreshScope;
            }
            field(
                ui,
                model.locale,
                palette,
                "选用依据",
                &mut model.training.scope_reason,
                "选择非推荐法规时必填",
            );
            ScrollArea::vertical().max_height(280.0).show(ui, |ui| {
                let files = model.training.scope_files.clone();
                for file in files {
                    let selected = model
                        .training
                        .selected_file_ids
                        .iter()
                        .any(|id| id == &file.file_id);
                    let label = format!(
                        "{} · {} · {}",
                        file.title,
                        file.display_label(),
                        file.explanation
                    );
                    if ui.selectable_label(selected, label).clicked() {
                        action = Act::ToggleFile(file.file_id);
                    }
                }
            });
            ui.horizontal(|ui| {
                if ui.button(crate::i18n::tr(model.locale, "确认范围并继续")).clicked() {
                    action = Act::CollectSources;
                }
                if ui.button(crate::i18n::tr(model.locale, "取消")).clicked() {
                    action = Act::CloseScope;
                }
            });
        });
    if !open {
        model.training.scope_open = false;
    }
    apply(model, action);
}

fn heading(ui: &mut egui::Ui, model: &mut ShellModel, palette: Palette, text: impl AsRef<str>) {
    let text = text.as_ref();
    paint(model, text);
    ui.heading(RichText::new(model.tr(text)).color(palette.text_heading));
}

fn field(ui: &mut egui::Ui, locale: crate::i18n::Locale, palette: Palette, label: impl AsRef<str>, text: &mut String, hint: impl AsRef<str>) {
    ui.label(RichText::new(crate::i18n::tr(locale, label.as_ref())).color(palette.text_secondary));
    ui.add(
        TextEdit::singleline(text)
            .hint_text(crate::i18n::tr(locale, hint.as_ref()))
            .desired_width(f32::INFINITY),
    );
}

fn paint(model: &mut ShellModel, text: impl AsRef<str>) {
    model.training.painted.push(text.as_ref().to_string());
}
