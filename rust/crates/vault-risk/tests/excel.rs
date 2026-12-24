use std::fs;
use std::time::{SystemTime, UNIX_EPOCH};

use rusqlite::params;
use vault_risk::{
    read_exported_xlsx, write_inspection_excel, write_risk_excel, ActiveCompany, Cell, RiskDb,
    INSPECTION_EXCEL_FILENAME, INSPECTION_SHEET_NAME, RISK_EXCEL_FILENAME, RISK_SHEET_NAME,
    SUMMARY_SHEET_NAME,
};

fn temp_dir(label: &str) -> std::path::PathBuf {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let path = std::env::temp_dir().join(format!("vault-risk-xlsx-{label}-{nanos}"));
    fs::create_dir_all(&path).unwrap();
    path
}

fn open_db(label: &str) -> (std::path::PathBuf, RiskDb) {
    std::env::set_var("COMPLIANCE_VAULT_TEST_MODE", "1");
    let path = temp_dir(label);
    {
        let _ready = vault_db::init_database(&path).expect("vault-db schema 13");
    }
    let db = RiskDb::open(&path).expect("打开已有企业库");
    (path, db)
}

fn seed_company(db: &RiskDb, id: &str, name: &str) {
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO companies (id, name, industry, scale, contact_person, created_at, updated_at) VALUES (?1, ?2, '制造', '小型', '测试联系人', 1, 1)",
            params![id, name],
        )
        .unwrap();
    });
}

fn seed_export_rows(db: &RiskDb) {
    db.with_conn(|conn| {
        conn.execute_batch(
            "
            INSERT INTO dp_activities (id, company_id, name, activity_type, sort_order, status, source)
            VALUES (1, 'company-a', '设备巡检', 'regular', 0, 'confirmed', 'manual'),
                   (2, 'company-a', '紧急维修', 'emergency', 0, 'confirmed', 'manual'),
                   (3, 'company-b', '他企业活动', 'regular', 0, 'confirmed', 'manual'),
                   (4, 'company-a', '待辨识活动', 'regular', 0, 'confirmed', 'manual');
            INSERT INTO dp_risk_items (id, activity_id, company_id, hazard_source, hazard_category, accident_type,
                                       eval_method, lec_l, lec_e, lec_c, lec_d, risk_level, legal_basis,
                                       matrix_likelihood, matrix_severity, matrix_level, ai_adjusted)
            VALUES (10, 1, 'company-a', '高温', 'energy', '灼伤', 'lec', 0, 2, 4, 0, 'blue', '现场规程', NULL, NULL, NULL, 0),
                   (20, 2, 'company-a', '带电部件', 'energy', '触电', 'matrix', NULL, NULL, NULL, NULL, 'red', NULL, '可能', '严重', '高', 0),
                   (30, 3, 'company-b', '他企业风险', 'material', '中毒', 'lec', 1, 2, 3, 6, 'orange', NULL, NULL, NULL, NULL, 0),
                   (40, 3, 'company-a', '错误关联的活动', 'energy', '灼伤', 'lec', 1, 2, 3, 6, 'yellow', NULL, NULL, NULL, NULL, 0);
            INSERT INTO dp_control_measures (id, risk_item_id, hierarchy, control_level, content, responsible_role)
            VALUES (100, 10, 'engineering', 'post', '设置隔离', '巡检员'),
                   (101, 10, 'administrative', 'team', '张贴警示', '班长'),
                   (102, 30, 'engineering', 'post', '他企业措施', '他企业岗位');
            INSERT INTO dp_inspection_items (id, risk_item_id, company_id, frequency, control_level, content, standard, method, responsible_role)
            VALUES (200, 10, 'company-a', 'daily', 'post', '检查隔离', '完整', '目视', '巡检员'),
                   (201, 20, 'company-a', 'monthly', 'team', '检查断电', '无电压', '实测', '电工'),
                   (202, 30, 'company-b', 'weekly', 'post', '他企业排查项', '正常', NULL, NULL),
                   (203, 30, 'company-a', 'daily', 'post', '错误关联的风险', '正常', NULL, NULL),
                   (204, 10, 'company-b', 'daily', 'post', '他企业关联本企业风险', '正常', NULL, NULL);
            ",
        )
        .unwrap();
    });
}

fn company_a() -> ActiveCompany<'static> {
    ActiveCompany {
        id: "company-a",
        name: "测试企业甲",
    }
}

fn sheet<'a>(book: &'a [vault_risk::XlsxSheet], name: &str) -> &'a vault_risk::XlsxSheet {
    book.iter()
        .find(|sheet| sheet.name == name)
        .unwrap_or_else(|| panic!("缺少工作表 {name}"))
}

fn text(cell: &Cell) -> String {
    match cell {
        Cell::Text(value) => value.clone(),
        Cell::Int(value) => value.to_string(),
        Cell::Number(value) => {
            if value.fract() == 0.0 {
                format!("{}", *value as i64)
            } else {
                value.to_string()
            }
        }
        Cell::Empty => String::new(),
    }
}

fn number(cell: &Cell) -> f64 {
    match cell {
        Cell::Int(value) => *value as f64,
        Cell::Number(value) => *value,
        other => panic!("期望数字，得到 {other:?}"),
    }
}

fn summary_map(rows: &[Vec<Cell>]) -> Vec<(String, String)> {
    rows.iter()
        .skip(1)
        .map(|row| (text(&row[0]), text(&row[1])))
        .collect()
}

fn summary_value<'a>(rows: &'a [(String, String)], key: &str) -> &'a str {
    rows.iter()
        .find(|(label, _)| label == key)
        .map(|(_, value)| value.as_str())
        .unwrap_or_else(|| panic!("统计缺少 {key}"))
}

#[test]
fn risk_and_inspection_xlsx_keep_zero_lec_and_drop_other_companies() {
    let (root, db) = open_db("full");
    seed_company(&db, "company-a", "测试企业甲");
    seed_company(&db, "company-b", "测试企业乙");
    seed_export_rows(&db);
    let risk_path = root.join(RISK_EXCEL_FILENAME);
    let inspection_path = root.join(INSPECTION_EXCEL_FILENAME);
    write_risk_excel(
        &db,
        "company-a",
        "company-a",
        Some(&company_a()),
        "2026-12-21T00:00:00.000Z".into(),
        &risk_path,
    )
    .unwrap();
    write_inspection_excel(
        &db,
        "company-a",
        "company-a",
        Some(&company_a()),
        "2026-12-21T00:00:00.000Z".into(),
        &inspection_path,
    )
    .unwrap();

    let risk_bytes = fs::read(&risk_path).unwrap();
    let inspection_bytes = fs::read(&inspection_path).unwrap();
    assert_eq!(&risk_bytes[..2], b"PK");
    assert_eq!(&inspection_bytes[..2], b"PK");

    let risk_book = read_exported_xlsx(&risk_path).unwrap();
    assert_eq!(
        risk_book
            .iter()
            .map(|sheet| sheet.name.as_str())
            .collect::<Vec<_>>(),
        [RISK_SHEET_NAME, SUMMARY_SHEET_NAME]
    );
    let risk_sheet = sheet(&risk_book, RISK_SHEET_NAME);
    assert_eq!(
        risk_sheet.rows[0].iter().map(text).collect::<Vec<_>>(),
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
    assert_eq!(risk_sheet.rows.len(), 3);
    assert_eq!(number(&risk_sheet.rows[1][0]), 10.0);
    assert_eq!(number(&risk_sheet.rows[1][1]), 1.0);
    assert_eq!(text(&risk_sheet.rows[1][2]), "设备巡检");
    assert_eq!(text(&risk_sheet.rows[1][3]), "高温");
    assert_eq!(number(&risk_sheet.rows[1][7]), 0.0);
    assert_eq!(number(&risk_sheet.rows[1][8]), 2.0);
    assert_eq!(number(&risk_sheet.rows[1][9]), 4.0);
    assert_eq!(number(&risk_sheet.rows[1][10]), 0.0);
    assert_eq!(text(&risk_sheet.rows[1][11]), "低风险");
    assert_eq!(text(&risk_sheet.rows[1][12]), "现场规程");
    assert_eq!(text(&risk_sheet.rows[1][13]), "设置隔离\n张贴警示");
    assert_eq!(text(&risk_sheet.rows[1][14]), "巡检员\n班长");
    assert_eq!(text(&risk_sheet.rows[1][15]), "");
    assert_eq!(text(&risk_sheet.rows[2][3]), "带电部件");
    assert_eq!(text(&risk_sheet.rows[2][7]), "");
    assert_eq!(text(&risk_sheet.rows[2][11]), "重大风险");
    assert_eq!(text(&risk_sheet.rows[2][15]), "可能");
    assert_eq!(text(&risk_sheet.rows[2][16]), "严重");
    assert_eq!(text(&risk_sheet.rows[2][17]), "高");
    let joined = risk_sheet
        .rows
        .iter()
        .flatten()
        .map(text)
        .collect::<Vec<_>>()
        .join("\n");
    assert!(!joined.contains("他企业"));
    assert!(!joined.contains("错误关联"));

    let risk_summary = summary_map(&sheet(&risk_book, SUMMARY_SHEET_NAME).rows);
    assert_eq!(summary_value(&risk_summary, "企业"), "测试企业甲");
    assert_eq!(summary_value(&risk_summary, "企业ID"), "company-a");
    assert_eq!(
        summary_value(&risk_summary, "导出时间"),
        "2026-12-21T00:00:00.000Z"
    );
    assert_eq!(summary_value(&risk_summary, "活动数量"), "3");
    assert_eq!(summary_value(&risk_summary, "风险数量"), "2");
    assert_eq!(summary_value(&risk_summary, "排查项数量"), "2");
    assert_eq!(summary_value(&risk_summary, "本表明细数量"), "2");
    assert_eq!(summary_value(&risk_summary, "重大风险"), "1");
    assert_eq!(summary_value(&risk_summary, "较大风险"), "0");
    assert_eq!(summary_value(&risk_summary, "一般风险"), "0");
    assert_eq!(summary_value(&risk_summary, "低风险"), "1");
    assert_eq!(summary_value(&risk_summary, "未分级"), "0");
    assert_eq!(
        summary_value(&risk_summary, "评分规则"),
        "LEC D=L×E×C；D值和风险等级采用保存值。"
    );

    let inspection_book = read_exported_xlsx(&inspection_path).unwrap();
    assert_eq!(
        inspection_book
            .iter()
            .map(|sheet| sheet.name.as_str())
            .collect::<Vec<_>>(),
        [INSPECTION_SHEET_NAME, SUMMARY_SHEET_NAME]
    );
    let inspection_sheet = sheet(&inspection_book, INSPECTION_SHEET_NAME);
    assert_eq!(
        inspection_sheet.rows[0]
            .iter()
            .map(text)
            .collect::<Vec<_>>(),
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
    assert_eq!(inspection_sheet.rows.len(), 3);
    assert_eq!(
        inspection_sheet.rows[1]
            .iter()
            .map(text)
            .collect::<Vec<_>>(),
        [
            "200",
            "10",
            "1",
            "设备巡检",
            "高温",
            "检查隔离",
            "完整",
            "目视",
            "daily",
            "post",
            "巡检员",
        ]
    );
    assert_eq!(
        inspection_sheet.rows[2]
            .iter()
            .map(text)
            .collect::<Vec<_>>(),
        [
            "201",
            "20",
            "2",
            "紧急维修",
            "带电部件",
            "检查断电",
            "无电压",
            "实测",
            "monthly",
            "team",
            "电工",
        ]
    );
    let inspection_joined = inspection_sheet
        .rows
        .iter()
        .flatten()
        .map(text)
        .collect::<Vec<_>>()
        .join("\n");
    assert!(!inspection_joined.contains("他企业"));
    assert!(!inspection_joined.contains("错误关联"));
    let inspection_summary = summary_map(&sheet(&inspection_book, SUMMARY_SHEET_NAME).rows);
    assert_eq!(summary_value(&inspection_summary, "本表明细数量"), "2");
    assert_eq!(summary_value(&inspection_summary, "排查项数量"), "2");

    let _ = fs::remove_dir_all(root);
}

#[test]
fn empty_company_xlsx_keeps_headers_and_zero_summary() {
    let (root, db) = open_db("empty");
    seed_company(&db, "company-a", "测试企业甲");
    let risk_path = root.join(RISK_EXCEL_FILENAME);
    let inspection_path = root.join(INSPECTION_EXCEL_FILENAME);
    write_risk_excel(
        &db,
        "company-a",
        "company-a",
        Some(&company_a()),
        "2026-12-21T00:00:00.000Z".into(),
        &risk_path,
    )
    .unwrap();
    write_inspection_excel(
        &db,
        "company-a",
        "company-a",
        Some(&company_a()),
        "2026-12-21T00:00:00.000Z".into(),
        &inspection_path,
    )
    .unwrap();
    let risk_book = read_exported_xlsx(&risk_path).unwrap();
    let inspection_book = read_exported_xlsx(&inspection_path).unwrap();
    assert_eq!(sheet(&risk_book, RISK_SHEET_NAME).rows.len(), 1);
    assert_eq!(sheet(&inspection_book, INSPECTION_SHEET_NAME).rows.len(), 1);
    for book in [&risk_book, &inspection_book] {
        let summary = summary_map(&sheet(book, SUMMARY_SHEET_NAME).rows);
        assert_eq!(summary_value(&summary, "活动数量"), "0");
        assert_eq!(summary_value(&summary, "风险数量"), "0");
        assert_eq!(summary_value(&summary, "排查项数量"), "0");
        assert_eq!(summary_value(&summary, "本表明细数量"), "0");
        assert_eq!(summary_value(&summary, "重大风险"), "0");
        assert_eq!(summary_value(&summary, "未分级"), "0");
    }
    assert!(write_risk_excel(
        &db,
        "company-a",
        "company-b",
        None,
        "time".into(),
        &root.join("other.xlsx"),
    )
    .is_err());
    let _ = fs::remove_dir_all(root);
}

#[test]
fn risk_xlsx_rejects_non_xlsx_targets() {
    let (root, db) = open_db("reject");
    seed_company(&db, "company-a", "测试企业甲");
    let tsv = root.join("risk.tsv");
    fs::write(&tsv, "keep").unwrap();
    let error = write_risk_excel(
        &db,
        "company-a",
        "company-a",
        Some(&company_a()),
        "time".into(),
        &tsv,
    )
    .unwrap_err();
    assert!(
        error.to_string().contains("请将文件保存为 .xlsx"),
        "{error}"
    );
    assert_eq!(fs::read_to_string(&tsv).unwrap(), "keep");

    let txt = root.join("inspection.txt");
    let error = write_inspection_excel(
        &db,
        "company-a",
        "company-a",
        Some(&company_a()),
        "time".into(),
        &txt,
    )
    .unwrap_err();
    assert!(
        error.to_string().contains("请将文件保存为 .xlsx"),
        "{error}"
    );
    assert!(!txt.exists());

    let directory = root.join("风险清单.xlsx");
    fs::create_dir_all(&directory).unwrap();
    let error = write_risk_excel(
        &db,
        "company-a",
        "company-a",
        Some(&company_a()),
        "time".into(),
        &directory,
    )
    .unwrap_err();
    assert!(
        error.to_string().contains("保存目标必须是普通文件"),
        "{error}"
    );
    let _ = fs::remove_dir_all(root);
}
