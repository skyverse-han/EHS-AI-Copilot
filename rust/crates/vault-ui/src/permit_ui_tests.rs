use std::fs;
use std::path::PathBuf;
use std::sync::Once;

use chrono::{Local, NaiveDate, TimeZone};
use vault_permits::{HttpResponse, PermitError, WeatherHttp, WorkPermitAction, PERSONNEL_HEADERS};

use crate::drive_frame;
use crate::model::ShellModel;
use crate::permit_desk::PermitPane;

fn enable_test_mode() {
    static ONCE: Once = Once::new();
    ONCE.call_once(|| std::env::set_var("COMPLIANCE_VAULT_TEST_MODE", "1"));
}

fn sandbox() -> PathBuf {
    enable_test_mode();
    let path = std::env::temp_dir().join(format!(
        "cv-permit-ui-{}-{}",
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
    shell.form.name = "作业许可验收企业".into();
    shell.form.industry = "制造业".into();
    shell.form.base_path = root.join("companies").to_string_lossy().into_owned();
    shell.submit_create().unwrap();
}

fn local_millis(year: i32, month: u32, day: u32, hour: u32, minute: u32) -> i64 {
    let naive = NaiveDate::from_ymd_opt(year, month, day)
        .unwrap()
        .and_hms_opt(hour, minute, 0)
        .unwrap();
    Local
        .from_local_datetime(&naive)
        .earliest()
        .unwrap()
        .timestamp_millis()
}

struct PanicHttp;

impl WeatherHttp for PanicHttp {
    fn get(&self, url: &str) -> Result<HttpResponse, PermitError> {
        panic!("缺密钥时不应请求天气接口: {url}");
    }
}

const DXF: &str = "\
0
SECTION
2
ENTITIES
0
LWPOLYLINE
8
hazard-area
10
10.5
20
20.5
10
30.5
20
40.5
10
50.5
20
60.5
0
";

#[test]
fn permit_window_shows_eight_types_headers_dxf_json_and_missing_weather_key() {
    let root = sandbox();
    let mut shell = ShellModel::boot(&root).unwrap();
    company(&mut shell, &root);
    assert_eq!(shell.schema_version().as_deref(), Some("13"));

    shell.open_permit_module();
    shell.ensure_permit_loaded();
    assert_eq!(shell.permit_schema_version().unwrap(), "13");

    let names = shell.permit_work_type_names();
    for expected in [
        "动火作业",
        "受限空间作业",
        "盲板抽堵作业",
        "高处作业",
        "吊装作业",
        "临时用电作业",
        "动土作业",
        "断路作业",
    ] {
        assert!(names.iter().any(|name| name == expected), "缺少 {expected}");
    }
    assert_eq!(names.len(), 8);
    assert_eq!(
        shell.personnel_excel_headers(),
        PERSONNEL_HEADERS
            .iter()
            .map(|header| header.to_string())
            .collect::<Vec<_>>()
            .as_slice()
    );

    let start = local_millis(2020, 6, 14, 8, 0);
    let end = local_millis(2020, 6, 14, 18, 0);
    shell.permits.work_type_id = "wt-hot-work".into();
    shell.permits.work_location = "一车间".into();
    shell.permits.work_start = start.to_string();
    shell.permits.work_end = end.to_string();
    shell.permits.work_content = "管道动火".into();
    shell.permits.applicant_name = "甲".into();
    let permit_id = shell.create_permit_from_form().unwrap();
    shell.select_permit(&permit_id).unwrap();

    shell.permits.person_name = "乙".into();
    shell.permits.person_employee_id = "001".into();
    shell.permits.person_role = "作业人员".into();
    shell.add_permit_person().unwrap();
    shell.permits.cert_type = "动火作业".into();
    shell.permits.cert_number = "0001".into();
    shell.permits.cert_issue = start.to_string();
    shell.permits.cert_expiry = end.to_string();
    shell.add_permit_certificate().unwrap();

    shell.permits.actor = "甲".into();
    shell.permits.note = "提交审核".into();
    shell.transition_permit(WorkPermitAction::Submit).unwrap();
    shell.permits.actor = "审核人".into();
    shell.permits.note = "资质已核".into();
    shell.transition_permit(WorkPermitAction::Approve).unwrap();
    shell.permits.actor = "甲".into();
    shell.permits.note = "开工".into();
    let outside = shell.transition_permit(WorkPermitAction::Start).unwrap_err();
    assert!(
        outside.message.contains("当前时刻不在计划作业期间内"),
        "{}",
        outside.message
    );

    let excel = root.join("personnel.xlsx");
    let headers = shell.export_personnel_excel(&excel).unwrap();
    assert_eq!(
        headers,
        vec![
            "姓名",
            "工号",
            "电话",
            "角色",
            "证书类型",
            "证书编号",
            "发证日期",
            "到期日期",
            "发证机关",
        ]
    );

    let dxf = root.join("plant.dxf");
    fs::write(&dxf, DXF).unwrap();
    assert!(shell.import_factory_file(&dxf).unwrap() >= 1);
    let json = root.join("zones.json");
    fs::write(
        &json,
        r#"{"zones":[{"name":"罐区","type":"储罐区","points":[{"x":1,"y":2},{"x":3,"y":4},{"x":5,"y":6}]}]}"#,
    )
    .unwrap();
    assert!(shell.import_factory_file(&json).unwrap() >= 1);
    let dwg = root.join("plant.dwg");
    fs::write(&dwg, b"dwg").unwrap();
    let rejected = shell.import_factory_file(&dwg).unwrap_err();
    assert!(
        rejected.message.contains("请使用 .dxf 或 .json"),
        "{}",
        rejected.message
    );

    shell.set_weather_http(Box::new(PanicHttp));
    shell.permits.weather_key.clear();
    shell.permits.weather_location = "上海".into();
    let weather = shell.query_permit_weather().unwrap_err();
    assert_eq!(weather.message, "未配置 OpenWeatherMap API Key");

    let mut painted = String::new();
    for pane in [
        PermitPane::Permits,
        PermitPane::Personnel,
        PermitPane::Zones,
        PermitPane::Weather,
    ] {
        shell.set_permit_pane(pane);
        drive_frame(&mut shell, 1280.0, 800.0);
        painted.push_str(&shell.painted_permit_lines().join("\n"));
        painted.push('\n');
    }
    for text in [
        "八类标准作业",
        "动火作业",
        "受限空间作业",
        "人员 Excel 固定表头",
        "姓名、工号、电话、角色、证书类型、证书编号、发证日期、到期日期、发证机关",
        "请使用 .dxf 或 .json",
        "未配置 OpenWeatherMap API Key",
        "时间窗外不能开工",
        "不提供旧审批桥",
        "工厂区域",
    ] {
        assert!(painted.contains(text), "缺少「{text}」\n{painted}");
    }
    assert!(!painted.contains("submitWorkPermit"));
    assert_eq!(shell.schema_version().as_deref(), Some("13"));
    let _ = fs::remove_dir_all(root);
}

fn fill_permit(shell: &mut ShellModel, location: &str, content: &str) -> String {
    let start = local_millis(2030, 6, 14, 8, 0);
    let end = local_millis(2030, 6, 14, 18, 0);
    shell.permits.work_type_id = "wt-hot-work".into();
    shell.permits.work_location = location.into();
    shell.permits.work_start = start.to_string();
    shell.permits.work_end = end.to_string();
    shell.permits.work_content = content.into();
    shell.permits.applicant_name = "甲".into();
    shell.create_permit_from_form().unwrap()
}

fn qualify(shell: &mut ShellModel, start: i64, end: i64) {
    shell.permits.person_name = "乙".into();
    shell.permits.person_employee_id = "001".into();
    shell.permits.person_role = "作业人员".into();
    shell.add_permit_person().unwrap();
    shell.permits.cert_type = "动火作业".into();
    shell.permits.cert_number = "0001".into();
    shell.permits.cert_issue = start.to_string();
    shell.permits.cert_expiry = end.to_string();
    shell.add_permit_certificate().unwrap();
}

#[test]
fn draft_and_rejected_permits_can_update_location_and_content() {
    let root = sandbox();
    let mut shell = ShellModel::boot(&root).unwrap();
    company(&mut shell, &root);
    shell.open_permit_module();
    shell.ensure_permit_loaded();

    let permit_id = fill_permit(&mut shell, "一车间", "管道动火");
    shell.select_permit(&permit_id).unwrap();
    shell.permits.work_location = "二车间".into();
    shell.permits.work_content = "更换法兰并动火".into();
    shell.update_permit_from_form().unwrap();
    let draft = shell.permits.current.clone().unwrap();
    assert_eq!(draft.work_location, "二车间");
    assert_eq!(draft.work_content, "更换法兰并动火");
    assert_eq!(draft.status, vault_permits::WorkPermitStatus::Draft);

    let start = local_millis(2030, 6, 14, 8, 0);
    let end = local_millis(2030, 6, 14, 18, 0);
    qualify(&mut shell, start, end);
    shell.permits.actor = "甲".into();
    shell.permits.note = "提交审核".into();
    shell.transition_permit(WorkPermitAction::Submit).unwrap();
    shell.permits.actor = "审核人".into();
    shell.permits.note = "地点不符".into();
    shell.transition_permit(WorkPermitAction::Reject).unwrap();
    shell.permits.work_location = "东侧隔离区".into();
    shell.permits.work_content = "确认隔离后再动火".into();
    shell.update_permit_from_form().unwrap();
    let rejected = shell.permits.current.clone().unwrap();
    assert_eq!(rejected.status, vault_permits::WorkPermitStatus::Rejected);
    assert_eq!(rejected.work_location, "东侧隔离区");
    assert_eq!(rejected.work_content, "确认隔离后再动火");

    shell.set_permit_pane(PermitPane::Permits);
    drive_frame(&mut shell, 1280.0, 800.0);
    let painted = shell.painted_permit_lines().join("\n");
    assert!(painted.contains("草稿或驳回后可改地点和内容"), "{painted}");
    assert_eq!(shell.schema_version().as_deref(), Some("13"));
    let _ = fs::remove_dir_all(root);
}

const ANNOTATION: &str = r##"{
        "imageUrl": "plant.png",
        "imageSize": {"width": 800, "height": 600},
        "zones": [
            {"name": "罐区东", "type": "危险品区", "label": "东侧储罐", "color": "#f00",
             "points": [{"x": 1, "y": 2}, {"x": 3, "y": 4}, {"x": 5, "y": 6}]},
            {"name": "办公楼", "label": "值班室",
             "points": [{"x": 7, "y": 8}, {"x": 9, "y": 10}, {"x": 11, "y": 12}]}
        ]
    }"##;

#[test]
fn zone_annotation_import_update_delete_and_export_from_the_window() {
    let root = sandbox();
    let mut shell = ShellModel::boot(&root).unwrap();
    company(&mut shell, &root);
    shell.open_permit_module();
    shell.ensure_permit_loaded();

    let annotation = root.join("annotation.json");
    fs::write(&annotation, ANNOTATION).unwrap();
    assert_eq!(shell.import_image_annotation_file(&annotation).unwrap(), 2);
    let hazard = shell
        .permits
        .zones
        .iter()
        .find(|zone| zone.zone_name == "罐区东")
        .unwrap()
        .id
        .clone();
    shell.select_zone(&hazard).unwrap();
    shell.permits.zone_name = "罐区西".into();
    shell.permits.zone_type = "储罐区".into();
    shell.permits.zone_risk = "3".into();
    shell.permits.zone_description = "改名后的储罐区".into();
    shell.update_selected_zone().unwrap();
    assert!(shell
        .permits
        .zones
        .iter()
        .any(|zone| zone.zone_name == "罐区西" && zone.risk_level == 3));

    let export = root.join("factory-map.json");
    shell.export_factory_map_file(&export).unwrap();
    let exported = fs::read_to_string(&export).unwrap();
    assert!(exported.contains("罐区西"), "{exported}");
    assert!(exported.contains("办公楼"), "{exported}");

    shell.select_zone(&hazard).unwrap();
    shell.delete_selected_zone().unwrap();
    assert!(shell
        .permits
        .zones
        .iter()
        .all(|zone| zone.zone_name != "罐区西"));
    assert_eq!(shell.permits.zones.len(), 1);

    let dwg = root.join("plant.dwg");
    fs::write(&dwg, b"dwg").unwrap();
    let rejected = shell.import_factory_file(&dwg).unwrap_err();
    assert!(
        rejected.message.contains("请使用 .dxf 或 .json"),
        "{}",
        rejected.message
    );

    shell.set_permit_pane(PermitPane::Zones);
    drive_frame(&mut shell, 1280.0, 800.0);
    let painted = shell.painted_permit_lines().join("\n");
    for text in ["导入图片标注 JSON", "更新区域", "删除区域", "导出工厂区域"] {
        assert!(painted.contains(text), "缺少「{text}」\n{painted}");
    }
    assert_eq!(shell.schema_version().as_deref(), Some("13"));
    let _ = fs::remove_dir_all(root);
}

#[test]
fn equipment_can_be_added_updated_and_deleted_from_the_window() {
    let root = sandbox();
    let mut shell = ShellModel::boot(&root).unwrap();
    company(&mut shell, &root);
    shell.open_permit_module();
    shell.ensure_permit_loaded();

    shell.permits.equipment_name = "空压机".into();
    shell.permits.equipment_code = "C-01".into();
    shell.permits.equipment_type = "压缩机".into();
    shell.permits.equipment_status = "正常".into();
    shell.permits.equipment_description = "手工添加".into();
    let id = shell.create_equipment_from_form().unwrap();
    assert!(shell
        .permits
        .equipment
        .iter()
        .any(|item| item.id == id && item.equipment_name == "空压机"));

    shell.select_equipment(&id).unwrap();
    shell.permits.equipment_name = "备用空压机".into();
    shell.permits.equipment_status = "停用".into();
    shell.permits.equipment_description = "停用待修".into();
    shell.update_selected_equipment().unwrap();
    let updated = shell
        .permits
        .equipment
        .iter()
        .find(|item| item.id == id)
        .unwrap();
    assert_eq!(updated.equipment_name, "备用空压机");
    assert_eq!(updated.status, vault_permits::EquipmentStatus::OutOfService);

    let json_path = root.join("equipment.json");
    shell.export_equipment_file(&json_path).unwrap();
    let json = fs::read_to_string(&json_path).unwrap();
    assert!(json.contains("备用空压机"), "{json}");
    let csv_path = root.join("equipment.csv");
    shell.export_equipment_file(&csv_path).unwrap();
    assert!(fs::read_to_string(&csv_path).unwrap().contains("备用空压机"));
    let xlsx_path = root.join("equipment.xlsx");
    shell.export_equipment_file(&xlsx_path).unwrap();
    let imported = vault_permits::read_equipment_file(&xlsx_path).unwrap();
    assert!(imported.iter().any(|item| item.name == "备用空压机"));

    shell.select_equipment(&id).unwrap();
    shell.delete_selected_equipment().unwrap();
    assert!(shell.permits.equipment.is_empty());

    shell.set_permit_pane(PermitPane::Equipment);
    drive_frame(&mut shell, 1280.0, 800.0);
    let painted = shell.painted_permit_lines().join("\n");
    for text in ["添加设备", "更新设备", "删除设备", "导出设备 JSON", "导出设备 XLSX"] {
        assert!(painted.contains(text), "缺少「{text}」\n{painted}");
    }
    assert_eq!(shell.schema_version().as_deref(), Some("13"));
    let _ = fs::remove_dir_all(root);
}

#[test]
fn ai_reports_are_shown_and_trigger_stays_unavailable() {
    let root = sandbox();
    let mut shell = ShellModel::boot(&root).unwrap();
    company(&mut shell, &root);
    shell.open_permit_module();
    shell.ensure_permit_loaded();
    let permit_id = fill_permit(&mut shell, "一车间", "管道动火");
    shell.select_permit(&permit_id).unwrap();

    let company_id = shell.active_company().unwrap().id;
    let db = shell
        .runtime
        .db_data_path()
        .unwrap()
        .join("compliance-vault.db");
    let report_id = {
        let mut store = vault_permits::MemoryStore::open(&db).unwrap();
        store
            .save_ai_report(
                &company_id,
                vault_permits::NewAiReport {
                    work_permit_id: permit_id.clone(),
                    report_type: vault_permits::ReportType::Gsa,
                    weather_analysis: Some(serde_json::json!({"impact": "low"})),
                    cross_work_analysis: Some(serde_json::json!({"overlap": false})),
                    personnel_analysis: Some(serde_json::json!({"qualified": true})),
                    equipment_analysis: Some(serde_json::json!({"ready": true})),
                    overall_risk_score: 2.5,
                    risk_level: "medium".into(),
                    report_content: "历史报告正文".into(),
                    recommendations: vec!["保持隔离".into()],
                    ai_model_used: Some("local".into()),
                    analysis_duration: Some(12),
                },
            )
            .unwrap()
            .id
    };
    shell.select_permit(&permit_id).unwrap();
    assert_eq!(shell.permits.ai_reports.len(), 1);
    assert_eq!(shell.permits.permit_ai_reports.len(), 1);
    shell.select_ai_report(&report_id).unwrap();
    let report = shell.permits.current_report.clone().unwrap();
    assert_eq!(report.report_content, "历史报告正文");
    assert_eq!(report.overall_risk_score, 2.5);
    assert_eq!(report.weather_analysis.as_ref().unwrap()["impact"], "low");
    assert_eq!(report.cross_work_analysis.as_ref().unwrap()["overlap"], false);
    assert_eq!(report.personnel_analysis.as_ref().unwrap()["qualified"], true);
    assert_eq!(report.equipment_analysis.as_ref().unwrap()["ready"], true);

    let unavailable = shell.trigger_permit_ai_analysis().unwrap_err();
    assert_eq!(unavailable.code, "FEATURE_UNAVAILABLE");
    assert_eq!(unavailable.message, "危险作业 AI 分析功能尚未实现");
    assert_eq!(
        shell.permits.current.as_ref().unwrap().status,
        vault_permits::WorkPermitStatus::Draft
    );
    assert!(shell.permits.ai_line.contains("FEATURE_UNAVAILABLE"));
    assert!(shell
        .permits
        .ai_line
        .contains("危险作业 AI 分析功能尚未实现"));

    shell.set_permit_pane(PermitPane::Ai);
    drive_frame(&mut shell, 1280.0, 800.0);
    let painted = shell.painted_permit_lines().join("\n");
    for text in [
        "AI 分析报告",
        "历史报告正文",
        "综合风险分",
        "FEATURE_UNAVAILABLE",
        "危险作业 AI 分析功能尚未实现",
        "天气分析",
        "交叉作业",
        "人员分析",
        "设备分析",
    ] {
        assert!(painted.contains(text), "缺少「{text}」\n{painted}");
    }
    assert_eq!(shell.schema_version().as_deref(), Some("13"));
    let _ = fs::remove_dir_all(root);
}
