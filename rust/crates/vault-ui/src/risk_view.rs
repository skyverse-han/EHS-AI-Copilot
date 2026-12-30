//! 风险三栏和整改对话框。文案是简体中文。

use egui::{RichText, ScrollArea, TextEdit};

use crate::model::{CompactPane, ShellModel};
use crate::risk_desk::{
    activity_status_label, activity_type_label, format_d, level_label, order_status_label, RiskStep,
};
use crate::theme::Palette;

enum Act {
    None,
    Step(RiskStep),
    SaveProfile,
    SaveActivity,
    UpdateActivity,
    NewActivity,
    ConfirmActivities,
    DeleteActivity,
    SelectActivity(i64),
    SaveRisk,
    UpdateLec,
    UpdateRiskLevel,
    UpdateMatrix,
    SelectRisk(i64),
    LaunchTrainingFromRisk(i64),
    LaunchTrainingFromOrder(String),
    GenerateCandidates,
    GenerateStep,
    SelectCandidate(String),
    AdoptCandidate,
    SaveControl,
    UpdateControl,
    NewControl,
    SelectControl(i64),
    DeleteControl,
    GenerateFollowup,
    SelectFollowup(String),
    AdoptFollowup,
    SaveInspection,
    UpdateInspection,
    NewInspection,
    DeleteInspection,
    SelectInspection(i64),
    RecordInspection,
    OpenRemediation,
    CloseRemediation,
    CreateRemediation,
    SelectOrder(String),
    SelectExecution(String),
    Transition(&'static str),
    PickEvidence,
    AddEvidence,
    ExportPdf,
    ExportRiskExcel,
    ExportInspectionExcel,
}

pub fn show(ctx: &egui::Context, model: &mut ShellModel, palette: Palette, compact: bool) {
    model.risk.painted.clear();
    let mut action = Act::None;
    if compact {
        egui::CentralPanel::default().show(ctx, |ui| match model.compact_pane {
            CompactPane::Navigation => steps(ui, model, palette, &mut action),
            CompactPane::Work => work(ui, model, palette, &mut action),
            CompactPane::Detail => detail(ui, model, palette, &mut action),
        });
    } else {
        if !model.left_collapsed {
            egui::SidePanel::left("risk-nav")
                .resizable(true)
                .default_width(240.0)
                .width_range(180.0..=360.0)
                .show(ctx, |ui| steps(ui, model, palette, &mut action));
        }
        if !model.right_collapsed {
            egui::SidePanel::right("risk-detail")
                .resizable(true)
                .default_width(340.0)
                .width_range(240.0..=480.0)
                .show(ctx, |ui| detail(ui, model, palette, &mut action));
        }
        egui::CentralPanel::default().show(ctx, |ui| work(ui, model, palette, &mut action));
    }
    apply(model, action);
    if model.risk.remediation_open {
        let mut dialog = Act::None;
        let mut open = true;
        egui::Window::new(model.tr("检查与整改"))
            .open(&mut open)
            .default_size([860.0, 640.0])
            .min_size([520.0, 360.0])
            .resizable(true)
            .collapsible(false)
            .show(ctx, |ui| remediation(ui, model, palette, &mut dialog));
        if !open {
            dialog = Act::CloseRemediation;
        }
        apply(model, dialog);
    }
}

fn apply(model: &mut ShellModel, action: Act) {
    let result = match action {
        Act::None => return,
        Act::Step(step) => {
            model.set_risk_step(step);
            return;
        }
        Act::SaveProfile => model.save_risk_profile().map(|_| ()),
        Act::SaveActivity => model.save_activity_form().map(|_| ()),
        Act::UpdateActivity => model.update_selected_activity().map(|_| ()),
        Act::NewActivity => {
            model.start_new_activity();
            return;
        }
        Act::ConfirmActivities => model.confirm_risk_activities(),
        Act::DeleteActivity => model.delete_selected_activity(),
        Act::SelectActivity(id) => {
            model.select_activity(id);
            return;
        }
        Act::SaveRisk => {
            if model.risk.eval_method == "matrix" {
                model.save_matrix_risk().map(|_| ())
            } else {
                model.save_lec_risk().map(|_| ())
            }
        }
        Act::UpdateLec => model.update_selected_lec(),
        Act::UpdateRiskLevel => model.update_selected_risk_level(),
        Act::UpdateMatrix => model.update_selected_matrix(),
        Act::SelectRisk(id) => {
            model.select_risk(id);
            return;
        }
        Act::LaunchTrainingFromRisk(id) => model.launch_training_from_risk(id),
        Act::LaunchTrainingFromOrder(id) => model.launch_training_from_order(&id),
        Act::GenerateCandidates => model.generate_shown_candidates().map(|_| ()),
        Act::GenerateStep => model.generate_risk_step_from_model(model.risk.step),
        Act::SelectCandidate(id) => {
            model.select_candidate(&id);
            return;
        }
        Act::AdoptCandidate => model.adopt_selected_candidate().map(|_| ()),
        Act::SaveControl => model.save_control_form().map(|_| ()),
        Act::UpdateControl => model.update_selected_control().map(|_| ()),
        Act::NewControl => {
            model.start_new_control();
            return;
        }
        Act::SelectControl(id) => {
            model.select_control(id);
            return;
        }
        Act::DeleteControl => model.delete_selected_control(),
        Act::GenerateFollowup => model.generate_shown_followups().map(|_| ()),
        Act::SelectFollowup(id) => {
            model.select_followup(&id);
            return;
        }
        Act::AdoptFollowup => model.adopt_selected_followup().map(|_| ()),
        Act::SaveInspection => model.save_inspection_form().map(|_| ()),
        Act::UpdateInspection => model.update_selected_inspection().map(|_| ()),
        Act::NewInspection => {
            model.start_new_inspection();
            return;
        }
        Act::DeleteInspection => model.delete_selected_inspection(),
        Act::SelectInspection(id) => {
            model.select_inspection(id);
            return;
        }
        Act::RecordInspection => model.record_risk_inspection().map(|_| ()),
        Act::OpenRemediation => {
            model.open_remediation_dialog();
            return;
        }
        Act::CloseRemediation => {
            model.close_remediation_dialog();
            return;
        }
        Act::CreateRemediation => model.create_inspection_remediation().map(|_| ()),
        Act::SelectOrder(id) => {
            model.select_order(&id);
            return;
        }
        Act::SelectExecution(id) => {
            model.select_execution(&id);
            return;
        }
        Act::Transition(action) => model.transition_selected_order(action),
        Act::PickEvidence => pick_evidence(model),
        Act::AddEvidence => model.add_staged_evidence(),
        Act::ExportPdf => {
            let path = model.risk.pdf_path.clone();
            model.export_risk_pdf(std::path::Path::new(&path))
        }
        Act::ExportRiskExcel => {
            let chosen = choose_xlsx_target(
                model,
                &model.risk.excel_path.clone(),
                ShellModel::default_risk_excel_name(),
                "选择风险清单保存位置",
            );
            if let Some(path) = &chosen {
                model.risk.excel_path = path.display().to_string();
            }
            model.export_risk_excel_choice(chosen.as_deref())
        }
        Act::ExportInspectionExcel => {
            let chosen = choose_xlsx_target(
                model,
                &model.risk.inspection_excel_path.clone(),
                ShellModel::default_inspection_excel_name(),
                "选择隐患排查表保存位置",
            );
            if let Some(path) = &chosen {
                model.risk.inspection_excel_path = path.display().to_string();
            }
            model.export_inspection_excel_choice(chosen.as_deref())
        }
    };
    let _ = result;
}

fn choose_xlsx_target(
    model: &ShellModel,
    typed: &str,
    default_name: &str,
    title: &str,
) -> Option<std::path::PathBuf> {
    let typed = typed.trim();
    if !typed.is_empty() {
        return Some(std::path::PathBuf::from(typed));
    }
    rfd::FileDialog::new()
        .set_title(crate::i18n::tr(model.locale, title))
        .set_file_name(default_name)
        .add_filter(crate::i18n::tr(model.locale, "Excel 文件"), &["xlsx"])
        .save_file()
}

fn pick_evidence(model: &mut ShellModel) -> Result<(), vault_session::AppError> {
    let Some(path) = rfd::FileDialog::new().set_title(crate::i18n::tr(model.locale, "选择整改附件")).pick_file() else {
        return Ok(());
    };
    model.stage_evidence_file(&path)
}

fn steps(ui: &mut egui::Ui, model: &mut ShellModel, palette: Palette, action: &mut Act) {
    heading(ui, model, palette, "风险分级");
    ui.label(
        RichText::new(crate::i18n::tr(model.locale, "画像、作业活动、LEC、管控和排查。整改在对话框里闭环。"))
            .color(palette.text_muted)
            .size(12.0),
    );
    let steps = [
        (RiskStep::Profile, crate::i18n::tr(model.locale, "企业信息录入")),
        (RiskStep::Activities, crate::i18n::tr(model.locale, "作业活动梳理")),
        (RiskStep::Evaluation, crate::i18n::tr(model.locale, "危险源辨识与风险评价")),
        (RiskStep::Controls, crate::i18n::tr(model.locale, "管控措施")),
        (RiskStep::Inspections, crate::i18n::tr(model.locale, "隐患排查")),
    ];
    for (step, label) in steps {
        paint(model, label.clone());
        if ui
            .selectable_label(model.risk.step == step, label)
            .clicked()
        {
            *action = Act::Step(step);
        }
    }
    ui.separator();
    paint(model, "检查与整改");
    if ui.button(crate::i18n::tr(model.locale, "检查与整改")).clicked() {
        *action = Act::OpenRemediation;
    }
    ui.add_space(8.0);
    ui.label(
        RichText::new(model.trf(
            "作业活动 {}\n风险条目 {}",
            &[
                model.risk.activities.len().to_string(),
                model.risk.risks.len().to_string(),
            ],
        ))
        .color(palette.text_secondary),
    );
}

fn work(ui: &mut egui::Ui, model: &mut ShellModel, palette: Palette, action: &mut Act) {
    banner(ui, model, palette);
    ScrollArea::vertical().show(ui, |ui| match model.risk.step {
        RiskStep::Profile => profile(ui, model, palette, action),
        RiskStep::Activities => activities(ui, model, palette, action),
        RiskStep::Evaluation => evaluation(ui, model, palette, action),
        RiskStep::Controls => controls(ui, model, palette, action),
        RiskStep::Inspections => inspections(ui, model, palette, action),
    });
}

fn detail(ui: &mut egui::Ui, model: &mut ShellModel, palette: Palette, action: &mut Act) {
    heading(ui, model, palette, "风险信息");
    if !model.risk.profile_line.is_empty() {
        paint(model, &model.risk.profile_line.clone());
        ui.label(RichText::new(&model.risk.profile_line).color(palette.text_secondary));
    }
    let mut counts = [0usize; 4];
    for risk in &model.risk.risks {
        match risk.risk_level.as_str() {
            "red" => counts[0] += 1,
            "orange" => counts[1] += 1,
            "yellow" => counts[2] += 1,
            "blue" => counts[3] += 1,
            _ => {}
        }
    }
    paint(model, "风险等级分布");
    ui.label(model.trf(
        "重大风险 {}\n较大风险 {}\n一般风险 {}\n低风险 {}",
        &[
            counts[0].to_string(),
            counts[1].to_string(),
            counts[2].to_string(),
            counts[3].to_string(),
        ],
    ));
    ui.separator();
    paint(model, "导出");
    ui.label(
        RichText::new(
            crate::i18n::tr(model.locale, "风险报告过大。PDF 支持合计最多 5000 条风险、措施和排查项，打印内容最多 4 MiB。"),
        )
        .color(palette.text_muted)
        .size(12.0),
    );
    paint(model, "导出 PDF");
    ui.add(
        TextEdit::singleline(&mut model.risk.pdf_path)
            .hint_text(crate::i18n::tr(model.locale, "PDF 保存路径"))
            .desired_width(f32::INFINITY),
    );
    if ui.button(crate::i18n::tr(model.locale, "导出 PDF")).clicked() {
        *action = Act::ExportPdf;
    }
    paint(model, "导出 Excel");
    ui.add(
        TextEdit::singleline(&mut model.risk.excel_path)
            .hint_text(crate::i18n::tr(model.locale, "风险清单保存路径"))
            .desired_width(f32::INFINITY),
    );
    paint(model, "导出风险清单");
    if ui.button(crate::i18n::tr(model.locale, "导出风险清单")).clicked() {
        *action = Act::ExportRiskExcel;
    }
    ui.add(
        TextEdit::singleline(&mut model.risk.inspection_excel_path)
            .hint_text(crate::i18n::tr(model.locale, "隐患排查表保存路径"))
            .desired_width(f32::INFINITY),
    );
    paint(model, "导出隐患排查表");
    if ui.button(crate::i18n::tr(model.locale, "导出隐患排查表")).clicked() {
        *action = Act::ExportInspectionExcel;
    }
    if ui.button(crate::i18n::tr(model.locale, "导出 Excel")).clicked() {
        *action = Act::ExportRiskExcel;
    }
    ui.separator();
    ai_box(ui, model, palette);
    let _ = action;
}

fn profile(ui: &mut egui::Ui, model: &mut ShellModel, palette: Palette, action: &mut Act) {
    heading(ui, model, palette, "企业风险画像");
    if let Some(company) = model.active_company() {
        ui.label(format!("{} · {}", company.name, company.industry));
    }
    field(ui, model.locale, palette, "规模", &mut model.risk.scale, "如：小型");
    ui.label(RichText::new(crate::i18n::tr(model.locale, "工艺描述")).color(palette.text_secondary));
    ui.add(
        TextEdit::multiline(&mut model.risk.process_desc)
            .hint_text(crate::i18n::tr(model.locale, "主要工艺和作业环境"))
            .desired_width(f32::INFINITY)
            .desired_rows(3),
    );
    field(
        ui,
        model.locale,
        palette,
        "特种设备",
        &mut model.risk.equipment,
        "用逗号分开",
    );
    field(
        ui,
        model.locale,
        palette,
        "化学品",
        &mut model.risk.chemicals,
        "用逗号分开",
    );
    field(ui, model.locale, palette, "风险标签", &mut model.risk.tags, "用逗号分开");
    if ui.button(crate::i18n::tr(model.locale, "保存画像")).clicked() {
        *action = Act::SaveProfile;
    }
    if ui.button(crate::i18n::tr(model.locale, "用已配置模型生成风险标签")).clicked() {
        *action = Act::GenerateStep;
    }
}

fn activities(ui: &mut egui::Ui, model: &mut ShellModel, palette: Palette, action: &mut Act) {
    heading(ui, model, palette, "作业活动");
    field(
        ui,
        model.locale,
        palette,
        "活动名称",
        &mut model.risk.activity_name,
        "如：吊装",
    );
    let mut kind = model.risk.activity_type.clone();
    combo(ui, "activity-type", &crate::i18n::tr(model.locale, activity_type_label(&kind)), |ui| {
        for (value, label) in [
            ("regular", crate::i18n::tr(model.locale, "常规作业")),
            ("unusual", crate::i18n::tr(model.locale, "非常规作业")),
            ("emergency", crate::i18n::tr(model.locale, "紧急作业")),
        ] {
            ui.selectable_value(&mut kind, value.to_string(), label);
        }
    });
    model.risk.activity_type = kind;
    paint(model, "保存活动");
    paint(model, "更新活动");
    paint(model, "新建活动");
    ui.horizontal_wrapped(|ui| {
        if ui.button(crate::i18n::tr(model.locale, "保存活动")).clicked() {
            *action = Act::SaveActivity;
        }
        if ui.button(crate::i18n::tr(model.locale, "更新活动")).clicked() {
            *action = Act::UpdateActivity;
        }
        if ui.button(crate::i18n::tr(model.locale, "新建活动")).clicked() {
            *action = Act::NewActivity;
        }
        if ui.button(crate::i18n::tr(model.locale, "确认全部活动")).clicked() {
            *action = Act::ConfirmActivities;
        }
        if ui.button(crate::i18n::tr(model.locale, "删除活动")).clicked() {
            *action = Act::DeleteActivity;
        }
        if ui.button(crate::i18n::tr(model.locale, "用已配置模型生成作业活动")).clicked() {
            *action = Act::GenerateStep;
        }
    });
    ui.separator();
    for activity in model.risk.activities.clone() {
        let selected = model.risk.selected_activity == Some(activity.id);
        let text = format!(
            "{} · {} · {}",
            activity.name,
            crate::i18n::tr(model.locale, activity_type_label(&activity.activity_type)),
            crate::i18n::tr(model.locale, activity_status_label(&activity.status))
        );
        if ui.selectable_label(selected, text).clicked() {
            *action = Act::SelectActivity(activity.id);
        }
    }
}

fn evaluation(ui: &mut egui::Ui, model: &mut ShellModel, palette: Palette, action: &mut Act) {
    heading(ui, model, palette, "LEC 评价");
    paint(model, "最多 6 条候选");
    paint(model, "引用仅 R1–R6");
    paint(model, "无引用不能采纳");
    ui.label(
        RichText::new(crate::i18n::tr(model.locale, "最多 6 条候选。引用只能是 R1–R6。没有法规引用的候选不能采纳。"))
            .color(palette.text_muted)
            .size(12.0),
    );
    ui.label(RichText::new(crate::i18n::tr(model.locale, "评价方法")).color(palette.text_secondary));
    let mut method = model.risk.eval_method.clone();
    combo(
        ui,
        "eval-method",
        crate::i18n::tr(
            model.locale,
            if method == "matrix" {
                "风险矩阵"
            } else {
                "LEC 评价"
            },
        ),
        |ui| {
            ui.selectable_value(
                &mut method,
                "lec".to_string(),
                crate::i18n::tr(model.locale, "LEC 评价"),
            );
            ui.selectable_value(
                &mut method,
                "matrix".to_string(),
                crate::i18n::tr(model.locale, "风险矩阵"),
            );
        },
    );
    model.risk.eval_method = method;
    paint(model, "风险矩阵");
    field(
        ui,
        model.locale,
        palette,
        "危险源",
        &mut model.risk.hazard_source,
        "如：吊装坠落",
    );
    let mut category = model.risk.hazard_category.clone();
    combo(ui, "hazard-category", crate::i18n::tr(model.locale, category_label(&category)), |ui| {
        for (value, label) in [
            ("energy", crate::i18n::tr(model.locale, "能量类")),
            ("material", crate::i18n::tr(model.locale, "物质类")),
            ("behavior", crate::i18n::tr(model.locale, "行为类")),
            ("environment", crate::i18n::tr(model.locale, "环境类")),
        ] {
            ui.selectable_value(&mut category, value.to_string(), label);
        }
    });
    model.risk.hazard_category = category;
    field(
        ui,
        model.locale,
        palette,
        "事故类型",
        &mut model.risk.accident_type,
        "如：物体打击",
    );
    if model.risk.eval_method == "matrix" {
        field(
            ui,
            model.locale,
            palette,
            "可能性",
            &mut model.risk.matrix_likelihood,
            "如：可能",
        );
        field(
            ui,
            model.locale,
            palette,
            "严重性",
            &mut model.risk.matrix_severity,
            "如：严重",
        );
        field(
            ui,
            model.locale,
            palette,
            "矩阵等级",
            &mut model.risk.matrix_level,
            "如：高",
        );
        paint(model, "可能性");
        paint(model, "严重性");
        paint(model, "矩阵等级");
    } else {
        ui.horizontal(|ui| {
            lec_box(ui, "L", &mut model.risk.lec_l);
            lec_box(ui, "E", &mut model.risk.lec_e);
            lec_box(ui, "C", &mut model.risk.lec_c);
        });
        if let Some(preview) = preview_lec(&model.risk.lec_l, &model.risk.lec_e, &model.risk.lec_c) {
            paint(model, &preview);
            ui.label(RichText::new(&preview).color(palette.text_heading));
        }
    }
    ui.label(RichText::new(crate::i18n::tr(model.locale, "风险等级")).color(palette.text_secondary));
    let mut level = model.risk.risk_level_edit.clone();
    combo(
        ui,
        "risk-level-edit",
        crate::i18n::tr(model.locale, level_label(&level)),
        |ui| {
            for (value, label) in [
                ("red", crate::i18n::tr(model.locale, "重大风险")),
                ("orange", crate::i18n::tr(model.locale, "较大风险")),
                ("yellow", crate::i18n::tr(model.locale, "一般风险")),
                ("blue", crate::i18n::tr(model.locale, "低风险")),
            ] {
                ui.selectable_value(&mut level, value.to_string(), label);
            }
        },
    );
    model.risk.risk_level_edit = level;
    field(
        ui,
        model.locale,
        palette,
        "调整理由",
        &mut model.risk.adjust_reason,
        "请输入调整理由（必填）",
    );
    paint(model, "调整理由");
    paint(model, "更新矩阵");
    paint(model, "更新风险等级");
    ui.horizontal_wrapped(|ui| {
        if ui.button(crate::i18n::tr(model.locale, "保存风险")).clicked() {
            *action = Act::SaveRisk;
        }
        if ui.button(crate::i18n::tr(model.locale, "更新 LEC")).clicked() {
            *action = Act::UpdateLec;
        }
        if ui.button(crate::i18n::tr(model.locale, "更新矩阵")).clicked() {
            *action = Act::UpdateMatrix;
        }
        if ui.button(crate::i18n::tr(model.locale, "更新风险等级")).clicked() {
            *action = Act::UpdateRiskLevel;
        }
        if ui.button(crate::i18n::tr(model.locale, "用已配置模型生成风险条目")).clicked() {
            *action = Act::GenerateStep;
        }
    });
    ui.separator();
    for risk in model.risk.risks.clone() {
        let selected = model.risk.selected_risk == Some(risk.id);
        let text = if risk.eval_method == "matrix" {
            format!(
                "{} · {} · {}",
                risk.hazard_source,
                crate::i18n::tr(model.locale, level_label(&risk.risk_level)),
                risk.matrix_level.clone().unwrap_or_else(|| "—".to_string())
            )
        } else {
            format!(
                "{} · {} · D {}",
                risk.hazard_source,
                crate::i18n::tr(model.locale, level_label(&risk.risk_level)),
                risk.lec_d.map(format_d).unwrap_or_else(|| "—".to_string())
            )
        };
        if ui.selectable_label(selected, text).clicked() {
            *action = Act::SelectRisk(risk.id);
        }
        if ui.button(crate::i18n::tr(model.locale, "发起安全培训")).clicked() {
            *action = Act::LaunchTrainingFromRisk(risk.id);
        }
    }
    ui.separator();
    heading(ui, model, palette, "法规引用候选");
    if ui.button(crate::i18n::tr(model.locale, "用已配置模型生成候选")).clicked() {
        model.risk.model_reply.clear();
        *action = Act::GenerateCandidates;
    }
    ui.label(RichText::new(crate::i18n::tr(model.locale, "模型回复")).color(palette.text_secondary));
    ui.add(
        TextEdit::multiline(&mut model.risk.model_reply)
            .hint_text(crate::i18n::tr(model.locale, "可选：粘贴模型返回的 JSON。不粘贴时走已配置模型。citations 只能是 R1 到 R6。"))
            .desired_width(f32::INFINITY)
            .desired_rows(4),
    );
    if ui.button(crate::i18n::tr(model.locale, "生成候选")).clicked() {
        *action = Act::GenerateCandidates;
    }
    for candidate in model.risk.candidates_shown.clone() {
        let selected = model.risk.selected_candidate == candidate.id;
        let cites = if candidate.citations.is_empty() {
            crate::i18n::tr(model.locale, "无引用，不能采纳").to_string()
        } else {
            candidate.citations.join("；")
        };
        paint(model, &cites);
        let text = format!(
            "{}\n{} · {}\n{}",
            candidate.hazard_source, candidate.accident_type, candidate.verification, cites
        );
        if ui.selectable_label(selected, text).clicked() {
            *action = Act::SelectCandidate(candidate.id);
        }
    }
    ui.horizontal(|ui| {
        lec_box(ui, crate::i18n::tr(model.locale, "采纳 L"), &mut model.risk.adopt_l);
        lec_box(ui, crate::i18n::tr(model.locale, "采纳 E"), &mut model.risk.adopt_e);
        lec_box(ui, crate::i18n::tr(model.locale, "采纳 C"), &mut model.risk.adopt_c);
    });
    if ui.button(crate::i18n::tr(model.locale, "采纳候选")).clicked() {
        *action = Act::AdoptCandidate;
    }
}

fn controls(ui: &mut egui::Ui, model: &mut ShellModel, palette: Palette, action: &mut Act) {
    heading(ui, model, palette, "管控措施");
    field(
        ui,
        model.locale,
        palette,
        "措施内容",
        &mut model.risk.control_content,
        "如：设置警戒区",
    );
    let mut hierarchy = model.risk.hierarchy.clone();
    combo(ui, "hierarchy", crate::i18n::tr(model.locale, hierarchy_label(&hierarchy)), |ui| {
        for (value, label) in [
            ("eliminate", crate::i18n::tr(model.locale, "消除")),
            ("substitute", crate::i18n::tr(model.locale, "替代")),
            ("engineering", crate::i18n::tr(model.locale, "工程控制")),
            ("administrative", crate::i18n::tr(model.locale, "管理措施")),
            ("ppe", crate::i18n::tr(model.locale, "个人防护")),
        ] {
            ui.selectable_value(&mut hierarchy, value.to_string(), label);
        }
    });
    model.risk.hierarchy = hierarchy;
    let mut level = model.risk.control_level.clone();
    combo(ui, "control-level", crate::i18n::tr(model.locale, control_level_label(&level)), |ui| {
        for (value, label) in [
            ("company", crate::i18n::tr(model.locale, "公司级")),
            ("workshop", crate::i18n::tr(model.locale, "车间级")),
            ("team", crate::i18n::tr(model.locale, "班组级")),
            ("post", crate::i18n::tr(model.locale, "岗位级")),
        ] {
            ui.selectable_value(&mut level, value.to_string(), label);
        }
    });
    model.risk.control_level = level;
    field(
        ui,
        model.locale,
        palette,
        "责任岗位",
        &mut model.risk.responsible_role,
        "如：现场监护",
    );
    paint(model, "更新措施");
    ui.horizontal_wrapped(|ui| {
        if ui.button(crate::i18n::tr(model.locale, "保存措施")).clicked() {
            *action = Act::SaveControl;
        }
        if ui.button(crate::i18n::tr(model.locale, "更新措施")).clicked() {
            *action = Act::UpdateControl;
        }
        if ui.button(crate::i18n::tr(model.locale, "新建措施")).clicked() {
            *action = Act::NewControl;
        }
        if ui.button(crate::i18n::tr(model.locale, "删除措施")).clicked() {
            *action = Act::DeleteControl;
        }
        if ui.button(crate::i18n::tr(model.locale, "生成后续候选")).clicked() {
            *action = Act::GenerateFollowup;
        }
        if ui.button(crate::i18n::tr(model.locale, "用已配置模型生成管控措施")).clicked() {
            *action = Act::GenerateStep;
        }
        let followup_model = crate::i18n::tr(model.locale, "用已配置模型生成后续候选");
        paint(model, &followup_model);
        if ui.button(followup_model).clicked() {
            model.risk.model_reply.clear();
            *action = Act::GenerateFollowup;
        }
    });
    for control in model.risk.controls.clone() {
        let selected = model.risk.selected_control == Some(control.id);
        if ui
            .selectable_label(selected, control.content.clone())
            .clicked()
        {
            *action = Act::SelectControl(control.id);
        }
    }
    followup_list(ui, model, action);
}

fn inspections(ui: &mut egui::Ui, model: &mut ShellModel, palette: Palette, action: &mut Act) {
    heading(ui, model, palette, "隐患排查");
    field(
        ui,
        model.locale,
        palette,
        "检查内容",
        &mut model.risk.inspection_content,
        "如：吊索具完好",
    );
    field(
        ui,
        model.locale,
        palette,
        "检查标准",
        &mut model.risk.inspection_standard,
        "如：无断丝",
    );
    let mut frequency = model.risk.frequency.clone();
    combo(ui, "frequency", crate::i18n::tr(model.locale, frequency_label(&frequency)), |ui| {
        for (value, label) in [
            ("daily", crate::i18n::tr(model.locale, "每日")),
            ("weekly", crate::i18n::tr(model.locale, "每周")),
            ("monthly", crate::i18n::tr(model.locale, "每月")),
            ("quarterly", crate::i18n::tr(model.locale, "每季度")),
            ("yearly", crate::i18n::tr(model.locale, "每年")),
        ] {
            ui.selectable_value(&mut frequency, value.to_string(), label);
        }
    });
    model.risk.frequency = frequency;
    let mut level = model.risk.inspection_level.clone();
    combo(ui, "inspection-level", crate::i18n::tr(model.locale, control_level_label(&level)), |ui| {
        for (value, label) in [
            ("company", crate::i18n::tr(model.locale, "公司级")),
            ("workshop", crate::i18n::tr(model.locale, "车间级")),
            ("team", crate::i18n::tr(model.locale, "班组级")),
            ("post", crate::i18n::tr(model.locale, "岗位级")),
        ] {
            ui.selectable_value(&mut level, value.to_string(), label);
        }
    });
    model.risk.inspection_level = level;
    paint(model, "更新排查项");
    paint(model, "删除排查项");
    ui.horizontal_wrapped(|ui| {
        if ui.button(crate::i18n::tr(model.locale, "保存排查项")).clicked() {
            *action = Act::SaveInspection;
        }
        if ui.button(crate::i18n::tr(model.locale, "更新排查项")).clicked() {
            *action = Act::UpdateInspection;
        }
        if ui.button(crate::i18n::tr(model.locale, "新建排查项")).clicked() {
            *action = Act::NewInspection;
        }
        if ui.button(crate::i18n::tr(model.locale, "删除排查项")).clicked() {
            *action = Act::DeleteInspection;
        }
        if ui.button(crate::i18n::tr(model.locale, "用已配置模型生成排查项")).clicked() {
            *action = Act::GenerateStep;
        }
    });
    for item in model.risk.inspections.clone() {
        let selected = model.risk.selected_inspection == Some(item.id);
        let text = format!("{} · {}", item.content, crate::i18n::tr(model.locale, frequency_label(&item.frequency)));
        if ui.selectable_label(selected, text).clicked() {
            *action = Act::SelectInspection(item.id);
        }
    }
    ui.separator();
    heading(ui, model, palette, "排查记录");
    ui.label(
        RichText::new(crate::i18n::tr(model.locale, "发现问题必须填写说明。"))
            .color(palette.text_muted)
            .size(12.0),
    );
    paint(model, "发现问题必须填写说明");
    field(ui, model.locale, palette, "排查人", &mut model.risk.inspector, "姓名");
    field(
        ui,
        model.locale,
        palette,
        "说明",
        &mut model.risk.inspection_note,
        "通过可留空，发现问题必填",
    );
    let mut result = model.risk.inspection_result.clone();
    combo(ui, "inspection-result", crate::i18n::tr(model.locale, result_label(&result)), |ui| {
        ui.selectable_value(&mut result, "passed".to_string(), crate::i18n::tr(model.locale, "通过"));
        ui.selectable_value(&mut result, "issue".to_string(), crate::i18n::tr(model.locale, "发现问题"));
    });
    model.risk.inspection_result = result;
    if ui.button(crate::i18n::tr(model.locale, "记录排查")).clicked() {
        *action = Act::RecordInspection;
    }
    if ui.button(crate::i18n::tr(model.locale, "生成排查候选")).clicked() {
        *action = Act::GenerateFollowup;
    }
    followup_list(ui, model, action);
}

fn followup_list(ui: &mut egui::Ui, model: &mut ShellModel, action: &mut Act) {
    ui.separator();
    for item in model.risk.followups_shown.clone() {
        let selected = model.risk.selected_followup == item.id;
        let cites = if item.citations.is_empty() {
            crate::i18n::tr(model.locale, "无引用").to_string()
        } else {
            item.citations.join("；")
        };
        let text = format!("{} · {}\n{cites}", item.kind, item.summary);
        if ui.selectable_label(selected, text).clicked() {
            *action = Act::SelectFollowup(item.id);
        }
    }
    if ui.button(crate::i18n::tr(model.locale, "采纳后续候选")).clicked() {
        *action = Act::AdoptFollowup;
    }
}

fn remediation(ui: &mut egui::Ui, model: &mut ShellModel, palette: Palette, action: &mut Act) {
    heading(ui, model, palette, "整改状态机");
    paint(model, "待整改");
    paint(model, "整改中");
    paint(model, "待复查");
    paint(model, "已关闭");
    ui.label(
        RichText::new(
            crate::i18n::tr(model.locale, "待整改 → 整改中 → 待复查 → 已关闭。退回回到整改中。提交和关闭必须有校验通过的附件。"),
        )
        .color(palette.text_muted)
        .size(12.0),
    );
    banner(ui, model, palette);
    ui.horizontal(|ui| {
        ui.vertical(|ui| {
            ui.set_min_width(240.0);
            ui.label(RichText::new(crate::i18n::tr(model.locale, "排查记录")).color(palette.text_secondary));
            for execution in model.risk.executions.clone() {
                let selected = model.risk.selected_execution == execution.id;
                let text = format!(
                    "{} · {}",
                    if execution.result == "issue" {
                        crate::i18n::tr(model.locale, "发现问题")
                    } else {
                        crate::i18n::tr(model.locale, "通过")
                    },
                    execution.note
                );
                if ui.selectable_label(selected, text).clicked() {
                    *action = Act::SelectExecution(execution.id);
                }
            }
            ui.separator();
            ui.label(RichText::new(crate::i18n::tr(model.locale, "已逾期")).color(palette.text_secondary));
            paint(model, "已逾期");
            for order in model.risk.overdue_orders.clone() {
                let selected = model.risk.selected_order == order.id;
                let text = format!(
                    "{} · {} · {}",
                    order.title,
                    crate::i18n::tr(model.locale, order_status_label(&order.status)),
                    order.deadline
                );
                if ui.selectable_label(selected, text).clicked() {
                    *action = Act::SelectOrder(order.id.clone());
                }
            }
            ui.separator();
            ui.label(RichText::new(crate::i18n::tr(model.locale, "即将到期")).color(palette.text_secondary));
            paint(model, "即将到期");
            for order in model.risk.due_soon_orders.clone() {
                let selected = model.risk.selected_order == order.id;
                let text = format!(
                    "{} · {} · {}",
                    order.title,
                    crate::i18n::tr(model.locale, order_status_label(&order.status)),
                    order.deadline
                );
                if ui.selectable_label(selected, text).clicked() {
                    *action = Act::SelectOrder(order.id.clone());
                }
            }
            ui.separator();
            ui.label(RichText::new(crate::i18n::tr(model.locale, "整改单")).color(palette.text_secondary));
            for order in model.risk.orders.clone() {
                let selected = model.risk.selected_order == order.id;
                let text = model.trf(
                    "{} · {} · 修订 {}",
                    &[
                        order.title.clone(),
                        crate::i18n::tr(model.locale, order_status_label(&order.status)),
                        order.revision.to_string(),
                    ],
                );
                paint(model, &text);
                if ui.selectable_label(selected, text).clicked() {
                    *action = Act::SelectOrder(order.id.clone());
                }
            }
        });
        ui.vertical(|ui| {
            field(ui, model.locale, palette, "标题", &mut model.risk.rem_title, "整改标题");
            field(
                ui,
                model.locale,
                palette,
                "问题",
                &mut model.risk.rem_description,
                "问题描述",
            );
            field(ui, model.locale, palette, "责任人", &mut model.risk.rem_person, "姓名");
            field(
                ui,
                model.locale,
                palette,
                "期限",
                &mut model.risk.rem_deadline,
                "2026-12-31",
            );
            field(ui, model.locale, palette, "方案", &mut model.risk.rem_plan, "整改方案");
            field(ui, model.locale, palette, "操作人", &mut model.risk.rem_actor, "姓名");
            field(
                ui,
                model.locale,
                palette,
                "操作说明",
                &mut model.risk.rem_note,
                "提交、关闭和退回必填",
            );
            if ui.button(crate::i18n::tr(model.locale, "建立整改单")).clicked() {
                *action = Act::CreateRemediation;
            }
            if !model.risk.selected_order.is_empty() && ui.button(crate::i18n::tr(model.locale, "发起安全培训")).clicked() {
                *action = Act::LaunchTrainingFromOrder(model.risk.selected_order.clone());
            }
            ui.horizontal(|ui| {
                if ui.button(crate::i18n::tr(model.locale, "开始整改")).clicked() {
                    *action = Act::Transition("start");
                }
                if ui.button(crate::i18n::tr(model.locale, "提交复查")).clicked() {
                    *action = Act::Transition("submit");
                }
                if ui.button(crate::i18n::tr(model.locale, "退回")).clicked() {
                    *action = Act::Transition("return");
                }
                if ui.button(crate::i18n::tr(model.locale, "关闭")).clicked() {
                    *action = Act::Transition("close");
                }
            });
            ui.separator();
            field(
                ui,
                model.locale,
                palette,
                "附件名称",
                &mut model.risk.evidence_name,
                "整改照片.txt",
            );
            field(
                ui,
                model.locale,
                palette,
                "附件说明",
                &mut model.risk.evidence_note,
                "可选",
            );
            ui.horizontal(|ui| {
                if ui.button(crate::i18n::tr(model.locale, "选择附件")).clicked() {
                    *action = Act::PickEvidence;
                }
                if ui.button(crate::i18n::tr(model.locale, "添加附件")).clicked() {
                    *action = Act::AddEvidence;
                }
            });
            if let Some(order) = model
                .risk
                .orders
                .iter()
                .find(|order| order.id == model.risk.selected_order)
            {
                ui.label(model.trf("附件 {} 个", &[order.evidence.len().to_string()]));
            }
        });
    });
}

fn ai_box(ui: &mut egui::Ui, model: &mut ShellModel, palette: Palette) {
    paint(model, "AI 凭证");
    ui.checkbox(&mut model.risk.api_enabled, crate::i18n::tr(model.locale, "启用 AI API"));
    field(
        ui,
        model.locale,
        palette,
        "接口地址",
        &mut model.risk.api_base_url,
        "https://example.invalid/v1",
    );
    field(ui, model.locale, palette, "模型", &mut model.risk.api_model, "模型名");
    field(
        ui,
        model.locale,
        palette,
        "凭证",
        &mut model.risk.credential,
        "密钥只留在本机窗口",
    );
}

fn banner(ui: &mut egui::Ui, model: &mut ShellModel, palette: Palette) {
    if let Some(error) = model.risk.error.clone() {
        paint(model, &error);
        ui.label(RichText::new(error).color(palette.danger));
    }
    if let Some(notice) = model.risk.notice.clone() {
        paint(model, &notice);
        ui.label(RichText::new(notice).color(palette.success));
    }
}

fn heading(ui: &mut egui::Ui, model: &mut ShellModel, palette: Palette, text: impl AsRef<str>) {
    let text = text.as_ref();
    paint(model, text);
    ui.heading(RichText::new(model.tr(text)).color(palette.text_heading));
}

fn paint(model: &mut ShellModel, line: impl AsRef<str>) {
    model.risk.painted.push(line.as_ref().to_string());
}

fn field(ui: &mut egui::Ui, locale: crate::i18n::Locale, palette: Palette, label: impl AsRef<str>, text: &mut String, hint: impl AsRef<str>) {
    ui.label(RichText::new(crate::i18n::tr(locale, label.as_ref())).color(palette.text_secondary));
    ui.add(
        TextEdit::singleline(text)
            .hint_text(crate::i18n::tr(locale, hint.as_ref()))
            .desired_width(f32::INFINITY),
    );
}

fn lec_box(ui: &mut egui::Ui, label: impl AsRef<str>, text: &mut String) {
    ui.vertical(|ui| {
        ui.label(label.as_ref());
        ui.add(TextEdit::singleline(text).desired_width(72.0));
    });
}

fn combo(ui: &mut egui::Ui, salt: &str, selected: impl AsRef<str>, body: impl FnOnce(&mut egui::Ui)) {
    egui::ComboBox::from_id_salt(salt)
        .selected_text(selected.as_ref())
        .width(ui.available_width())
        .show_ui(ui, body);
}

fn preview_lec(l: &str, e: &str, c: &str) -> Option<String> {
    let l = l.trim().parse::<f64>().ok()?;
    let e = e.trim().parse::<f64>().ok()?;
    let c = c.trim().parse::<f64>().ok()?;
    if vault_risk::validate_lec(l, e, c).is_err() {
        return None;
    }
    let (d, level) = vault_risk::calculate_risk_candidate_lec(l, e, c);
    Some(format!(
        "D = {} · {}",
        format_d(d),
        level_label(level.as_str())
    ))
}

fn category_label(value: &str) -> &'static str {
    match value {
        "material" => "物质类",
        "behavior" => "行为类",
        "environment" => "环境类",
        _ => "能量类",
    }
}

fn hierarchy_label(value: &str) -> &'static str {
    match value {
        "eliminate" => "消除",
        "substitute" => "替代",
        "administrative" => "管理措施",
        "ppe" => "个人防护",
        _ => "工程控制",
    }
}

fn control_level_label(value: &str) -> &'static str {
    match value {
        "company" => "公司级",
        "team" => "班组级",
        "post" => "岗位级",
        _ => "车间级",
    }
}

fn frequency_label(value: &str) -> &'static str {
    match value {
        "weekly" => "每周",
        "monthly" => "每月",
        "quarterly" => "每季度",
        "yearly" => "每年",
        _ => "每日",
    }
}

fn result_label(value: &str) -> &'static str {
    if value == "issue" {
        "发现问题"
    } else {
        "通过"
    }
}
