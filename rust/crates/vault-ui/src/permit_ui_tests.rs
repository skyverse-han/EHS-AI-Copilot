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
