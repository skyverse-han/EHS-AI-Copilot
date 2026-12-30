use std::fs;
use std::path::PathBuf;
use std::sync::Once;

use serde_json::json;

use crate::drive_frame;
use crate::model::ShellModel;
use crate::risk_desk::RiskStep;

fn enable_test_mode() {
    static ONCE: Once = Once::new();
    ONCE.call_once(|| std::env::set_var("COMPLIANCE_VAULT_TEST_MODE", "1"));
}

fn sandbox() -> PathBuf {
    enable_test_mode();
    let path = std::env::temp_dir().join(format!(
        "cv-risk-ui-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    fs::create_dir_all(&path).unwrap();
    path
}

fn company(shell: &mut ShellModel, root: &std::path::Path) {
    shell.form.name = "风险整改验收企业".into();
    shell.form.industry = "制造业".into();
    shell.form.base_path = root.join("companies").to_string_lossy().into_owned();
    shell.submit_create().unwrap();
}

fn candidate(citations: serde_json::Value) -> String {
    json!({
        "items": [{
            "hazardSource": "吊装坠落",
            "hazardCategory": "energy",
            "accidentType": "物体打击",
            "verification": "核实现场警戒和吊索",
            "citations": citations
        }]
    })
    .to_string()
}

#[test]
fn risk_window_runs_profile_lec_inspection_and_remediation_without_a_model() {
    let root = sandbox();
    let mut shell = ShellModel::boot(&root).unwrap();
    company(&mut shell, &root);
    shell.create_regulation("吊装安全规程", None).unwrap();
    shell
        .create_article("第一条", "吊装作业应当设置警戒区域并检查吊索。")
        .unwrap();
    assert_eq!(shell.schema_version().as_deref(), Some("13"));

    shell.open_risk_module();
    shell.ensure_risk_loaded();
    assert_eq!(shell.risk_schema_version().unwrap(), "13");

    shell.risk.scale = "小型".into();
    shell.risk.process_desc = "车间吊装".into();
    shell.risk.equipment = "桥式起重机".into();
    shell.risk.chemicals = "润滑油".into();
    shell.risk.tags = "高处、吊装".into();
    shell.save_risk_profile().unwrap();
    assert!(shell.risk.profile_line.contains("风险整改验收企业"));
    assert!(shell.risk.tags.contains("吊装"));

    shell.risk.activity_name = "吊装".into();
    shell.risk.activity_type = "regular".into();
    shell.set_risk_step(RiskStep::Activities);
    let activity_id = shell.save_activity_form().unwrap();
    shell.confirm_risk_activities().unwrap();
    assert!(shell
        .risk
        .activities
        .iter()
        .any(|activity| activity.id == activity_id && activity.status == "confirmed"));

    shell.select_activity(activity_id);
    shell.risk.hazard_source = "吊装坠落".into();
    shell.risk.hazard_category = "energy".into();
    shell.risk.accident_type = "物体打击".into();
    shell.risk.lec_l = "6".into();
    shell.risk.lec_e = "3".into();
    shell.risk.lec_c = "15".into();
    shell.set_risk_step(RiskStep::Evaluation);
    let risk_id = shell.save_lec_risk().unwrap();
    assert_eq!(shell.selected_risk_level(), Some("red"));

    shell.risk.lec_l = "1".into();
    shell.risk.lec_e = "1".into();
    shell.risk.lec_c = "1".into();
    shell.update_selected_lec().unwrap();
    assert_eq!(shell.selected_risk_level(), Some("blue"));

    shell.select_risk(risk_id);
    shell.risk.control_content = "设置吊装警戒区".into();
    shell.risk.hierarchy = "engineering".into();
    shell.risk.control_level = "workshop".into();
    shell.risk.responsible_role = "现场监护".into();
    shell.set_risk_step(RiskStep::Controls);
    shell.save_control_form().unwrap();

    shell.risk.inspection_content = "检查吊索".into();
    shell.risk.inspection_standard = "无断丝".into();
    shell.risk.frequency = "daily".into();
    shell.risk.inspection_level = "post".into();
    shell.set_risk_step(RiskStep::Inspections);
    shell.save_inspection_form().unwrap();

    shell.risk.inspector = "张三".into();
    shell.risk.inspection_result = "issue".into();
    shell.risk.inspection_note.clear();
    let missing = shell.record_risk_inspection().unwrap_err();
    assert!(missing.message.contains("发现问题必须填写说明"));

    shell.risk.inspection_note = "吊索断丝".into();
    shell.record_risk_inspection().unwrap();
    shell.risk.rem_title = "更换吊索".into();
    shell.risk.rem_description = "发现吊索断丝".into();
    shell.risk.rem_person = "李四".into();
    shell.risk.rem_deadline = "2026-12-31".into();
    shell.risk.rem_plan = "更换并复查".into();
    shell.risk.rem_actor = "王五".into();
    shell.open_remediation_dialog();
    shell.create_inspection_remediation().unwrap();
    assert_eq!(shell.selected_order_status(), Some("open"));

    shell.transition_selected_order("start").unwrap();
    assert_eq!(shell.selected_order_status(), Some("in_progress"));
    shell.risk.rem_note = "申请复查".into();
    let blocked = shell.transition_selected_order("submit").unwrap_err();
    assert!(blocked.message.contains("必须提供整改附件"));

    shell.stage_evidence("整改记录.txt", "已更换吊索".as_bytes());
    shell.add_staged_evidence().unwrap();
    shell.transition_selected_order("submit").unwrap();
    assert_eq!(shell.selected_order_status(), Some("pending_review"));
    shell.risk.rem_note = "复查通过".into();
    shell.transition_selected_order("close").unwrap();
    assert_eq!(shell.selected_order_status(), Some("closed"));
    let closed = shell
        .risk
        .orders
        .iter()
        .find(|order| order.id == shell.risk.selected_order)
        .cloned()
        .expect("closed order");
    assert_eq!(closed.evidence.len(), 1);
    let evidence = &closed.evidence[0];
    let db = vault_risk::RiskDb::open(std::path::Path::new(
        &shell.active_company().unwrap().data_path,
    ))
    .unwrap();
    let reread = vault_risk::read_remediation_evidence(
        &db,
        &shell.active_company().unwrap().id,
        &evidence.id,
    )
    .unwrap();
    assert_eq!(reread.bytes, "已更换吊索".as_bytes());
    assert_eq!(reread.sha256, evidence.sha256);
    assert_eq!(reread.sha256, {
        use sha2::{Digest, Sha256};
        let digest = Sha256::digest(&reread.bytes);
        digest.iter().map(|byte| format!("{byte:02x}")).collect::<String>()
    });

    let pdf = root.join("risk.pdf");
    let excel = root.join(vault_risk::RISK_EXCEL_FILENAME);
    shell.export_risk_pdf(&pdf).unwrap();
    shell.export_risk_excel(&excel).unwrap();
    let pdf_bytes = fs::read(&pdf).unwrap();
    assert!(pdf_bytes
        .windows(b"NotoSansCJKsc-Regular".len())
        .any(|window| window == b"NotoSansCJKsc-Regular"));
    let text = vault_risk::extract_pdf_text(&pdf_bytes);
    assert!(text.contains("风险分级管控与隐患排查报告"), "{text}");
    assert!(text.contains("吊装"), "{text}");
    assert!(shell
        .excel_headers()
        .iter()
        .any(|header| header == "危险源"));
    assert!(shell.excel_headers().iter().any(|header| header == "L"));
    let book = vault_risk::read_exported_xlsx(&excel).unwrap();
    assert!(book
        .iter()
        .any(|sheet| sheet.name == vault_risk::RISK_SHEET_NAME));
    assert!(book
        .iter()
        .any(|sheet| sheet.name == vault_risk::SUMMARY_SHEET_NAME));
    let risk_sheet = book
        .iter()
        .find(|sheet| sheet.name == vault_risk::RISK_SHEET_NAME)
        .unwrap();
    let joined = risk_sheet
        .rows
        .iter()
        .flatten()
        .map(xlsx_cell)
        .collect::<Vec<_>>()
        .join("\n");
    assert!(joined.contains("吊装坠落"), "{joined}");
    assert_eq!(shell.schema_version().as_deref(), Some("13"));
    assert_eq!(shell.risk_schema_version().unwrap(), "13");

    shell.open_remediation_dialog();
    drive_frame(&mut shell, 1280.0, 800.0);
    let painted = shell.painted_risk_lines().join("\n");
    for text in [
        "企业信息录入",
        "作业活动梳理",
        "危险源辨识与风险评价",
        "管控措施",
        "隐患排查",
        "检查与整改",
        "整改状态机",
        "待整改",
        "整改中",
        "待复查",
        "已关闭",
        "导出 PDF",
        "导出 Excel",
        "导出风险清单",
        "导出隐患排查表",
    ] {
        assert!(painted.contains(text), "缺少「{text}」\n{painted}");
    }
    let _ = fs::remove_dir_all(root);
}

fn xlsx_cell(cell: &vault_risk::Cell) -> String {
    match cell {
        vault_risk::Cell::Empty => String::new(),
        vault_risk::Cell::Text(text) => text.clone(),
        vault_risk::Cell::Int(value) => value.to_string(),
        vault_risk::Cell::Number(value) => value.to_string(),
    }
}

fn sheet_headers(book: &[vault_risk::XlsxSheet], name: &str) -> Vec<String> {
    book.iter()
        .find(|sheet| sheet.name == name)
        .unwrap_or_else(|| panic!("缺少工作表 {name}"))
        .rows
        .first()
        .map(|row| row.iter().map(xlsx_cell).collect())
        .unwrap_or_default()
}

#[test]
fn risk_window_exports_xlsx_by_sheet_and_column_and_rejects_non_xlsx() {
    let root = sandbox();
    let mut shell = ShellModel::boot(&root).unwrap();
    company(&mut shell, &root);
    shell.open_risk_module();
    shell.ensure_risk_loaded();

    shell.risk.activity_name = "吊装".into();
    shell.risk.activity_type = "regular".into();
    shell.set_risk_step(RiskStep::Activities);
    let activity_id = shell.save_activity_form().unwrap();
    shell.confirm_risk_activities().unwrap();
    shell.select_activity(activity_id);
    shell.risk.hazard_source = "吊装坠落".into();
    shell.risk.hazard_category = "energy".into();
    shell.risk.accident_type = "物体打击".into();
    shell.risk.lec_l = "6".into();
    shell.risk.lec_e = "3".into();
    shell.risk.lec_c = "15".into();
    shell.set_risk_step(RiskStep::Evaluation);
    let risk_id = shell.save_lec_risk().unwrap();
    shell.select_risk(risk_id);
    shell.risk.control_content = "设置吊装警戒区".into();
    shell.risk.hierarchy = "engineering".into();
    shell.risk.control_level = "workshop".into();
    shell.risk.responsible_role = "现场监护".into();
    shell.set_risk_step(RiskStep::Controls);
    shell.save_control_form().unwrap();
    shell.risk.inspection_content = "检查吊索".into();
    shell.risk.inspection_standard = "无断丝".into();
    shell.risk.frequency = "daily".into();
    shell.risk.inspection_level = "post".into();
    shell.set_risk_step(RiskStep::Inspections);
    shell.save_inspection_form().unwrap();

    let risk_path = root.join(vault_risk::RISK_EXCEL_FILENAME);
    let inspection_path = root.join(vault_risk::INSPECTION_EXCEL_FILENAME);
    shell.export_risk_excel(&risk_path).unwrap();
    shell.export_inspection_excel(&inspection_path).unwrap();

    let risk_bytes = fs::read(&risk_path).unwrap();
    let inspection_bytes = fs::read(&inspection_path).unwrap();
    assert_eq!(&risk_bytes[..2], b"PK");
    assert_eq!(&inspection_bytes[..2], b"PK");

    let risk_book = vault_risk::read_exported_xlsx(&risk_path).unwrap();
    assert_eq!(
        risk_book
            .iter()
            .map(|sheet| sheet.name.as_str())
            .collect::<Vec<_>>(),
        [vault_risk::RISK_SHEET_NAME, vault_risk::SUMMARY_SHEET_NAME]
    );
    assert_eq!(
        sheet_headers(&risk_book, vault_risk::RISK_SHEET_NAME),
        [
            "风险ID",
            "活动ID",
            "作业活动",
            "危险源",
            "危险源类别",
            "事故类型",
            "评价方法",
            "L",
            "E",
            "C",
            "实际D",
            "风险等级",
            "法规依据",
            "管控措施",
            "责任岗位",
            "矩阵可能性",
            "矩阵严重性",
            "矩阵等级",
        ]
    );
    let risk_rows = &risk_book
        .iter()
        .find(|sheet| sheet.name == vault_risk::RISK_SHEET_NAME)
        .unwrap()
        .rows;
    assert_eq!(xlsx_cell(&risk_rows[1][2]), "吊装");
    assert_eq!(xlsx_cell(&risk_rows[1][3]), "吊装坠落");
    assert_eq!(xlsx_cell(&risk_rows[1][7]), "6");
    let risk_summary = risk_book
        .iter()
        .find(|sheet| sheet.name == vault_risk::SUMMARY_SHEET_NAME)
        .unwrap();
    assert_eq!(xlsx_cell(&risk_summary.rows[0][0]), "项目");
    assert_eq!(xlsx_cell(&risk_summary.rows[0][1]), "值");
    assert!(risk_summary
        .rows
        .iter()
        .any(|row| xlsx_cell(&row[0]) == "企业" && xlsx_cell(&row[1]) == "风险整改验收企业"));

    let inspection_book = vault_risk::read_exported_xlsx(&inspection_path).unwrap();
    assert_eq!(
        inspection_book
            .iter()
            .map(|sheet| sheet.name.as_str())
            .collect::<Vec<_>>(),
        [
            vault_risk::INSPECTION_SHEET_NAME,
            vault_risk::SUMMARY_SHEET_NAME
        ]
    );
    assert_eq!(
        sheet_headers(&inspection_book, vault_risk::INSPECTION_SHEET_NAME),
        [
            "排查项ID",
            "风险ID",
            "活动ID",
            "作业活动",
            "危险源",
            "检查内容",
            "检查标准",
            "检查方式",
            "频率",
            "管控层级",
            "责任岗位",
        ]
    );
    let inspection_rows = &inspection_book
        .iter()
        .find(|sheet| sheet.name == vault_risk::INSPECTION_SHEET_NAME)
        .unwrap()
        .rows;
    assert_eq!(xlsx_cell(&inspection_rows[1][5]), "检查吊索");
    assert!(inspection_book
        .iter()
        .any(|sheet| sheet.name == vault_risk::SUMMARY_SHEET_NAME));

    let bad = root.join("risk.tsv");
    let error = shell.export_risk_excel(&bad).unwrap_err();
    assert!(
        error.message.contains("请将文件保存为 .xlsx"),
        "{}",
        error.message
    );
    assert!(!bad.exists());
    let bad_inspection = root.join("inspection.csv");
    let error = shell.export_inspection_excel(&bad_inspection).unwrap_err();
    assert!(
        error.message.contains("请将文件保存为 .xlsx"),
        "{}",
        error.message
    );
    assert!(!bad_inspection.exists());

    let cancelled = root.join("cancelled.xlsx");
    shell.export_risk_excel_choice(None).unwrap();
    shell.export_inspection_excel_choice(None).unwrap();
    assert!(!cancelled.exists());
    assert_eq!(shell.schema_version().as_deref(), Some("13"));
    let _ = fs::remove_dir_all(root);
}

#[test]
fn candidates_stay_within_six_and_reject_missing_or_unknown_citations() {
    let root = sandbox();
    let mut shell = ShellModel::boot(&root).unwrap();
    company(&mut shell, &root);
    shell.create_regulation("吊装安全规程", None).unwrap();
    shell
        .create_article("第一条", "吊装作业应当设置警戒区域并检查吊索。")
        .unwrap();
    shell.open_risk_module();
    shell.ensure_risk_loaded();
    shell.risk.activity_name = "吊装".into();
    shell.save_activity_form().unwrap();
    shell.confirm_risk_activities().unwrap();
    shell.set_risk_step(RiskStep::Evaluation);

    let disabled = shell.generate_shown_candidates().unwrap_err();
    assert!(disabled.message.contains("启用"));

    shell.set_ai_credentials(
        "http://127.0.0.1/v1/chat/completions",
        "test-model",
        "isolated-loopback-key",
    );
    let too_many = json!({
        "items": (0..7).map(|_| json!({
            "hazardSource": "吊装坠落",
            "hazardCategory": "energy",
            "accidentType": "物体打击",
            "verification": "核实现场警戒和吊索",
            "citations": ["R1"]
        })).collect::<Vec<_>>()
    });
    shell.set_model_reply(&too_many.to_string());
    let overflow = shell.generate_shown_candidates().unwrap_err();
    assert!(overflow.message.contains("字段无效"));

    shell.set_model_reply(&candidate(json!(["R7"])));
    let alias = shell.generate_shown_candidates().unwrap_err();
    assert!(alias.message.contains("字段无效"));

    shell.set_model_reply(&candidate(json!(["R2"])));
    let unknown = shell.generate_shown_candidates().unwrap_err();
    assert!(unknown.message.contains("未提供"));

    shell.set_model_reply(&candidate(json!([])));
    assert_eq!(shell.generate_shown_candidates().unwrap(), 1);
    assert!(shell.risk.candidates_shown[0].citations.is_empty());
    shell.risk.adopt_l = "1".into();
    shell.risk.adopt_e = "1".into();
    shell.risk.adopt_c = "1".into();
    let rejected = shell.adopt_selected_candidate().unwrap_err();
    assert!(rejected.message.contains("无法规引用"));

    shell.set_model_reply(&candidate(json!(["R1"])));
    assert_eq!(shell.generate_shown_candidates().unwrap(), 1);
    assert!(shell.risk.candidates_shown[0].citations[0].starts_with("R1 "));
    let adopted = shell.adopt_selected_candidate().unwrap();
    shell.select_risk(adopted);
    assert_eq!(shell.selected_risk_level(), Some("blue"));

    shell.set_risk_step(RiskStep::Controls);
    shell.set_model_reply(
        &json!({
            "items": [{
                "hierarchy": "engineering",
                "controlLevel": "workshop",
                "content": "设置吊装警戒区",
                "responsibleRole": "现场监护",
                "verification": "核实现场警戒",
                "citations": ["R1"]
            }]
        })
        .to_string(),
    );
    assert_eq!(shell.generate_shown_followups().unwrap(), 1);
    shell.adopt_selected_followup().unwrap();
    assert!(shell
        .risk
        .controls
        .iter()
        .any(|control| control.content == "设置吊装警戒区"));

    shell.set_risk_step(RiskStep::Evaluation);
    drive_frame(&mut shell, 1280.0, 800.0);
    let painted = shell.painted_risk_lines().join("\n");
    for text in [
        "最多 6 条候选",
        "引用仅 R1–R6",
        "无引用不能采纳",
        "LEC 评价",
    ] {
        assert!(painted.contains(text), "缺少「{text}」\n{painted}");
    }
    assert_eq!(shell.risk_schema_version().unwrap(), "13");
    let _ = fs::remove_dir_all(root);
}

fn prepare_confirmed_activity(shell: &mut ShellModel, name: &str) -> i64 {
    shell.open_risk_module();
    shell.ensure_risk_loaded();
    shell.risk.activity_name = name.into();
    shell.risk.activity_type = "regular".into();
    shell.set_risk_step(RiskStep::Activities);
    let activity_id = shell.save_activity_form().unwrap();
    shell.confirm_risk_activities().unwrap();
    shell.select_activity(activity_id);
    activity_id
}

fn prepare_lec_risk(shell: &mut ShellModel) -> i64 {
    shell.risk.hazard_source = "吊装坠落".into();
    shell.risk.hazard_category = "energy".into();
    shell.risk.accident_type = "物体打击".into();
    shell.risk.lec_l = "6".into();
    shell.risk.lec_e = "3".into();
    shell.risk.lec_c = "15".into();
    shell.risk.eval_method = "lec".into();
    shell.set_risk_step(RiskStep::Evaluation);
    shell.save_lec_risk().unwrap()
}

fn day_offset(days: i64) -> String {
    let today = chrono::Local::now().date_naive();
    let date = if days >= 0 {
        today
            .checked_add_days(chrono::Days::new(days as u64))
            .unwrap()
    } else {
        today
            .checked_sub_days(chrono::Days::new((-days) as u64))
            .unwrap()
    };
    date.format("%Y-%m-%d").to_string()
}

#[test]
fn risk_window_edits_activity_measure_and_inspection_item() {
    let root = sandbox();
    let mut shell = ShellModel::boot(&root).unwrap();
    company(&mut shell, &root);
    let activity_id = prepare_confirmed_activity(&mut shell, "吊装");
    assert_eq!(shell.risk.activities.len(), 1);

    shell.select_activity(activity_id);
    assert_eq!(shell.risk.activity_name, "吊装");
    shell.risk.activity_name = "夜间吊装".into();
    shell.risk.activity_type = "unusual".into();
    let updated_id = shell.update_selected_activity().unwrap();
    assert_eq!(updated_id, activity_id);
    assert_eq!(shell.risk.activities.len(), 1);
    assert!(shell.risk.activities.iter().any(|activity| {
        activity.id == activity_id
            && activity.name == "夜间吊装"
            && activity.activity_type == "unusual"
            && activity.status == "confirmed"
    }));

    let risk_id = prepare_lec_risk(&mut shell);
    shell.select_risk(risk_id);
    shell.risk.control_content = "设置吊装警戒区".into();
    shell.risk.hierarchy = "engineering".into();
    shell.risk.control_level = "workshop".into();
    shell.risk.responsible_role = "现场监护".into();
    shell.set_risk_step(RiskStep::Controls);
    let control_id = shell.save_control_form().unwrap();
    assert_eq!(shell.risk.controls.len(), 1);

    shell.select_control(control_id);
    assert_eq!(shell.risk.control_content, "设置吊装警戒区");
    shell.risk.control_content = "设置警戒区并专人监护".into();
    shell.risk.hierarchy = "administrative".into();
    shell.risk.control_level = "team".into();
    shell.risk.responsible_role = "班组长".into();
    let updated_control = shell.update_selected_control().unwrap();
    assert_eq!(updated_control, control_id);
    assert_eq!(shell.risk.controls.len(), 1);
    assert!(shell.risk.controls.iter().any(|control| {
        control.id == control_id
            && control.content == "设置警戒区并专人监护"
            && control.hierarchy == "administrative"
            && control.control_level == "team"
            && control.responsible_role.as_deref() == Some("班组长")
    }));

    shell.risk.inspection_content = "检查吊索".into();
    shell.risk.inspection_standard = "无断丝".into();
    shell.risk.frequency = "daily".into();
    shell.risk.inspection_level = "post".into();
    shell.set_risk_step(RiskStep::Inspections);
    let inspection_id = shell.save_inspection_form().unwrap();
    assert_eq!(shell.risk.inspections.len(), 1);

    shell.select_inspection(inspection_id);
    assert_eq!(shell.risk.inspection_content, "检查吊索");
    shell.risk.inspection_content = "检查吊索和吊钩".into();
    shell.risk.inspection_standard = "无断丝、无裂纹".into();
    shell.risk.frequency = "weekly".into();
    shell.risk.inspection_level = "team".into();
    let updated_inspection = shell.update_selected_inspection().unwrap();
    assert_eq!(updated_inspection, inspection_id);
    assert_eq!(shell.risk.inspections.len(), 1);
    assert!(shell.risk.inspections.iter().any(|item| {
        item.id == inspection_id
            && item.content == "检查吊索和吊钩"
            && item.standard == "无断丝、无裂纹"
            && item.frequency == "weekly"
            && item.control_level == "team"
    }));

    shell.risk.adjust_reason.clear();
    let missing_reason = shell.update_selected_risk_level().unwrap_err();
    assert!(missing_reason.message.contains("请填写调整理由"));
    shell.risk.risk_level_edit = "orange".into();
    shell.risk.adjust_reason = "现场复核后下调".into();
    shell.update_selected_risk_level().unwrap();
    assert_eq!(shell.selected_risk_level(), Some("orange"));
    assert_eq!(
        shell
            .risk
            .risks
            .iter()
            .find(|risk| risk.id == risk_id)
            .and_then(|risk| risk.adjust_reason.as_deref()),
        Some("现场复核后下调")
    );

    shell.set_risk_step(RiskStep::Activities);
    drive_frame(&mut shell, 1280.0, 800.0);
    let painted = shell.painted_risk_lines().join("\n");
    for text in ["保存活动", "更新活动", "新建活动"] {
        assert!(painted.contains(text), "缺少「{text}」\n{painted}");
    }
    assert_eq!(shell.risk_schema_version().unwrap(), "13");
    let _ = fs::remove_dir_all(root);
}

#[test]
fn risk_window_deletes_an_inspection_item() {
    let root = sandbox();
    let mut shell = ShellModel::boot(&root).unwrap();
    company(&mut shell, &root);
    prepare_confirmed_activity(&mut shell, "吊装");
    prepare_lec_risk(&mut shell);
    shell.set_risk_step(RiskStep::Inspections);
    shell.risk.inspection_content = "检查吊索".into();
    shell.risk.inspection_standard = "无断丝".into();
    let first = shell.save_inspection_form().unwrap();
    shell.start_new_inspection();
    shell.risk.inspection_content = "检查吊钩".into();
    shell.risk.inspection_standard = "无裂纹".into();
    let second = shell.save_inspection_form().unwrap();
    assert_eq!(shell.risk.inspections.len(), 2);

    shell.select_inspection(first);
    shell.delete_selected_inspection().unwrap();
    assert_eq!(shell.risk.inspections.len(), 1);
    assert!(shell.risk.inspections.iter().all(|item| item.id != first));
    assert!(shell
        .risk
        .inspections
        .iter()
        .any(|item| item.id == second && item.content == "检查吊钩"));

    drive_frame(&mut shell, 1280.0, 800.0);
    let painted = shell.painted_risk_lines().join("\n");
    for text in ["更新排查项", "删除排查项"] {
        assert!(painted.contains(text), "缺少「{text}」\n{painted}");
    }
    assert_eq!(shell.risk_schema_version().unwrap(), "13");
    let _ = fs::remove_dir_all(root);
}

#[test]
fn risk_window_edits_an_existing_matrix_evaluation() {
    let root = sandbox();
    let mut shell = ShellModel::boot(&root).unwrap();
    company(&mut shell, &root);
    prepare_confirmed_activity(&mut shell, "带电作业");
    shell.set_risk_step(RiskStep::Evaluation);
    shell.risk.eval_method = "matrix".into();
    shell.risk.hazard_source = "触电".into();
    shell.risk.hazard_category = "energy".into();
    shell.risk.accident_type = "触电".into();
    shell.risk.matrix_likelihood = "可能".into();
    shell.risk.matrix_severity = "严重".into();
    shell.risk.matrix_level = "高".into();
    shell.risk.risk_level_edit = "red".into();
    let risk_id = shell.save_matrix_risk().unwrap();
    assert_eq!(shell.selected_risk_level(), Some("red"));
    assert_eq!(
        shell
            .risk
            .risks
            .iter()
            .find(|risk| risk.id == risk_id)
            .map(|risk| risk.eval_method.as_str()),
        Some("matrix")
    );

    shell.select_risk(risk_id);
    assert_eq!(shell.risk.eval_method, "matrix");
    assert_eq!(shell.risk.matrix_likelihood, "可能");
    shell.risk.matrix_likelihood = "偶然".into();
    shell.risk.matrix_severity = "较严重".into();
    shell.risk.matrix_level = "中".into();
    shell.risk.risk_level_edit = "orange".into();
    shell.risk.adjust_reason = "矩阵复核".into();
    shell.update_selected_matrix().unwrap();
    let updated = shell
        .risk
        .risks
        .iter()
        .find(|risk| risk.id == risk_id)
        .unwrap();
    assert_eq!(updated.eval_method, "matrix");
    assert_eq!(updated.matrix_likelihood.as_deref(), Some("偶然"));
    assert_eq!(updated.matrix_severity.as_deref(), Some("较严重"));
    assert_eq!(updated.matrix_level.as_deref(), Some("中"));
    assert_eq!(updated.risk_level, "orange");
    assert_eq!(updated.adjust_reason.as_deref(), Some("矩阵复核"));

    let lec_id = prepare_lec_risk(&mut shell);
    shell.select_risk(lec_id);
    let blocked = shell.update_selected_matrix().unwrap_err();
    assert!(blocked.message.contains("风险矩阵"));

    drive_frame(&mut shell, 1280.0, 800.0);
    let painted = shell.painted_risk_lines().join("\n");
    for text in ["风险矩阵", "更新矩阵", "调整理由"] {
        assert!(painted.contains(text), "缺少「{text}」\n{painted}");
    }
    assert_eq!(shell.risk_schema_version().unwrap(), "13");
    let _ = fs::remove_dir_all(root);
}

#[test]
fn risk_window_lists_overdue_and_due_soon_remediations() {
    let root = sandbox();
    let mut shell = ShellModel::boot(&root).unwrap();
    company(&mut shell, &root);
    prepare_confirmed_activity(&mut shell, "吊装");
    prepare_lec_risk(&mut shell);
    shell.set_risk_step(RiskStep::Inspections);
    shell.risk.inspection_content = "检查吊索".into();
    shell.risk.inspection_standard = "无断丝".into();
    shell.save_inspection_form().unwrap();
    shell.risk.inspector = "张三".into();
    shell.risk.inspection_result = "issue".into();
    shell.risk.rem_description = "发现吊索断丝".into();
    shell.risk.rem_person = "李四".into();
    shell.risk.rem_plan = "更换并复查".into();
    shell.risk.rem_actor = "王五".into();
    shell.open_remediation_dialog();

    shell.risk.inspection_note = "吊索断丝，已逾期".into();
    shell.record_risk_inspection().unwrap();
    shell.risk.rem_title = "逾期待更换".into();
    shell.risk.rem_deadline = day_offset(-1);
    let overdue_id = shell.create_inspection_remediation().unwrap();

    shell.risk.inspection_note = "吊索断丝，即将到期".into();
    shell.record_risk_inspection().unwrap();
    shell.risk.rem_title = "三日内复查".into();
    shell.risk.rem_deadline = day_offset(3);
    let due_soon_id = shell.create_inspection_remediation().unwrap();

    shell.risk.inspection_note = "吊索断丝，下月处理".into();
    shell.record_risk_inspection().unwrap();
    shell.risk.rem_title = "下月再查".into();
    shell.risk.rem_deadline = day_offset(30);
    let later_id = shell.create_inspection_remediation().unwrap();
    assert_ne!(overdue_id, due_soon_id);
    assert_ne!(due_soon_id, later_id);

    shell.open_remediation_dialog();
    assert!(shell
        .risk
        .overdue_orders
        .iter()
        .any(|order| order.id == overdue_id && order.title == "逾期待更换"));
    assert!(shell
        .risk
        .overdue_orders
        .iter()
        .all(|order| order.id != due_soon_id && order.id != later_id));
    assert!(shell
        .risk
        .due_soon_orders
        .iter()
        .any(|order| order.id == due_soon_id && order.title == "三日内复查"));
    assert!(shell
        .risk
        .due_soon_orders
        .iter()
        .all(|order| order.id != overdue_id && order.id != later_id));

    drive_frame(&mut shell, 1280.0, 800.0);
    let painted = shell.painted_risk_lines().join("\n");
    for text in ["已逾期", "即将到期"] {
        assert!(painted.contains(text), "缺少「{text}」\n{painted}");
    }
    assert_eq!(shell.risk_schema_version().unwrap(), "13");
    let _ = fs::remove_dir_all(root);
}
