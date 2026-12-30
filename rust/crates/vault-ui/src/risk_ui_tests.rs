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
