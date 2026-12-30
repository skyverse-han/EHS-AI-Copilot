use std::fs;
use std::time::{SystemTime, UNIX_EPOCH};

use rusqlite::params;
use serde_json::json;
use vault_risk::*;

fn temp_dir(label: &str) -> std::path::PathBuf {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let path = std::env::temp_dir().join(format!("vault-risk-library-{label}-{nanos}"));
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

fn schema_version(db: &RiskDb) -> String {
    db.with_conn(|conn| {
        conn.query_row(
            "SELECT value FROM settings WHERE key = 'schema_version'",
            [],
            |row| row.get(0),
        )
        .unwrap()
    })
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

fn seed_article(db: &RiskDb, id: &str, file_id: &str) {
    db.with_conn(|conn| {
        conn.execute(
            "INSERT OR IGNORE INTO regulation_files (id, file_name, file_type, upload_time, regulation_name) VALUES (?1, 't.pdf', 'pdf', 1, '测试法规')",
            params![file_id],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO articles (id, regulation_file_id, article_number, title, content, content_hash, is_compliant, assessment_status) VALUES (?1, ?2, '第一条', '标题', '原文', '', 0, 'non_compliant')",
            params![id, file_id],
        )
        .unwrap();
    });
}

fn activity_input(id: Option<i64>, company: &str, name: &str, kind: &str) -> ActivityInput {
    ActivityInput {
        id,
        company_id: company.into(),
        name: name.into(),
        activity_type: kind.into(),
        sort_order: 1,
        status: "draft".into(),
        source: "manual".into(),
    }
}

fn risk_input(
    id: Option<i64>,
    activity_id: i64,
    company: &str,
    method: &str,
    matrix: (Option<&str>, Option<&str>, Option<&str>),
    level: &str,
) -> RiskItemInput {
    RiskItemInput {
        id,
        activity_id,
        company_id: company.into(),
        hazard_source: "吊装坠落".into(),
        hazard_category: "energy".into(),
        accident_type: "物体打击".into(),
        eval_method: method.into(),
        lec_l: if method == "lec" { Some(2.0) } else { None },
        lec_e: if method == "lec" { Some(4.0) } else { None },
        lec_c: if method == "lec" { Some(20.0) } else { None },
        lec_d: if method == "lec" { Some(160.0) } else { None },
        matrix_likelihood: matrix.0.map(str::to_string),
        matrix_severity: matrix.1.map(str::to_string),
        matrix_level: matrix.2.map(str::to_string),
        risk_level: level.into(),
        legal_basis: Some("安全法规 第一条".into()),
        ai_adjusted: 0,
        adjust_reason: None,
    }
}

fn create_order(db: &RiskDb, company: &str, request_id: &str, source_id: &str, title: &str, deadline: &str) -> RemediationOrder {
    create_remediation(
        db,
        company,
        parse_create_remediation(&json!({
            "requestId": request_id,
            "sourceKind": "article",
            "sourceId": source_id,
            "title": title,
            "description": "问题",
            "responsiblePerson": "负责人",
            "deadline": deadline,
            "plan": "维修",
            "actor": "操作人"
        }))
        .unwrap(),
        10,
    )
    .unwrap()
}

#[test]
fn save_activities_updates_an_existing_row() {
    let (root, db) = open_db("update-activity");
    seed_company(&db, "c1", "企业");
    seed_company(&db, "c2", "其他");
    let saved = save_activities(&db, "c1", &[activity_input(None, "c1", "吊装", "regular")]).unwrap();
    let id = saved[0].id;
    let updated = save_activities(
        &db,
        "c1",
        &[ActivityInput {
            id: Some(id),
            company_id: "c1".into(),
            name: "夜间吊装".into(),
            activity_type: "unusual".into(),
            sort_order: 3,
            status: "confirmed".into(),
            source: "manual".into(),
        }],
    )
    .unwrap();
    assert_eq!(updated[0].id, id);
    assert_eq!(updated[0].name, "夜间吊装");
    assert_eq!(updated[0].activity_type, "unusual");
    assert_eq!(updated[0].sort_order, 3);
    assert_eq!(updated[0].status, "confirmed");
    assert_eq!(list_activities(&db, "c1").unwrap().len(), 1);
    assert!(save_activities(
        &db,
        "c2",
        &[activity_input(Some(id), "c2", "越权", "regular")]
    )
    .is_err());
    assert_eq!(list_activities(&db, "c1").unwrap()[0].name, "夜间吊装");
    assert_eq!(schema_version(&db), "13");
    let _ = fs::remove_dir_all(root);
}

#[test]
fn save_controls_updates_an_existing_measure() {
    let (root, db) = open_db("update-control");
    seed_company(&db, "c1", "企业");
    seed_company(&db, "c2", "其他");
    let activity = save_activities(&db, "c1", &[activity_input(None, "c1", "吊装", "regular")]).unwrap();
    let risk = save_risk_items(
        &db,
        "c1",
        &[risk_input(None, activity[0].id, "c1", "lec", (None, None, None), "orange")],
    )
    .unwrap();
    let saved = save_controls(
        &db,
        "c1",
        &[ControlInput {
            id: None,
            risk_item_id: risk[0].id,
            hierarchy: "engineering".into(),
            control_level: "post".into(),
            content: "设置隔离".into(),
            responsible_role: Some("巡检员".into()),
        }],
    )
    .unwrap();
    let id = saved[0].id;
    let updated = save_controls(
        &db,
        "c1",
        &[ControlInput {
            id: Some(id),
            risk_item_id: risk[0].id,
            hierarchy: "administrative".into(),
            control_level: "team".into(),
            content: "张贴警示".into(),
            responsible_role: Some("班长".into()),
        }],
    )
    .unwrap();
    assert_eq!(updated[0].id, id);
    assert_eq!(updated[0].content, "张贴警示");
    assert_eq!(updated[0].hierarchy, "administrative");
    assert_eq!(updated[0].control_level, "team");
    assert_eq!(updated[0].responsible_role.as_deref(), Some("班长"));
    assert_eq!(list_controls(&db, "c1", risk[0].id).unwrap().len(), 1);
    assert!(save_controls(
        &db,
        "c2",
        &[ControlInput {
            id: Some(id),
            risk_item_id: risk[0].id,
            hierarchy: "ppe".into(),
            control_level: "post".into(),
            content: "越权".into(),
            responsible_role: None,
        }]
    )
    .is_err());
    assert_eq!(list_controls(&db, "c1", risk[0].id).unwrap()[0].content, "张贴警示");
    assert_eq!(schema_version(&db), "13");
    let _ = fs::remove_dir_all(root);
}

#[test]
fn save_inspection_items_updates_an_existing_item() {
    let (root, db) = open_db("update-inspection");
    seed_company(&db, "c1", "企业");
    seed_company(&db, "c2", "其他");
    let activity = save_activities(&db, "c1", &[activity_input(None, "c1", "吊装", "regular")]).unwrap();
    let risk = save_risk_items(
        &db,
        "c1",
        &[risk_input(None, activity[0].id, "c1", "lec", (None, None, None), "orange")],
    )
    .unwrap();
    let saved = save_inspection_items(
        &db,
        "c1",
        &[InspectionInput {
            id: None,
            risk_item_id: risk[0].id,
            company_id: "c1".into(),
            frequency: "daily".into(),
            control_level: "post".into(),
            content: "检查隔离".into(),
            standard: "完整".into(),
            method: Some("目视".into()),
            responsible_role: Some("巡检员".into()),
        }],
    )
    .unwrap();
    let id = saved[0].id;
    let updated = save_inspection_items(
        &db,
        "c1",
        &[InspectionInput {
            id: Some(id),
            risk_item_id: risk[0].id,
            company_id: "c1".into(),
            frequency: "weekly".into(),
            control_level: "team".into(),
            content: "复查隔离".into(),
            standard: "无破损".into(),
            method: Some("实测".into()),
            responsible_role: Some("班长".into()),
        }],
    )
    .unwrap();
    assert_eq!(updated[0].id, id);
    assert_eq!(updated[0].content, "复查隔离");
    assert_eq!(updated[0].frequency, "weekly");
    assert_eq!(updated[0].standard, "无破损");
    assert_eq!(updated[0].method.as_deref(), Some("实测"));
    assert_eq!(list_inspection_items(&db, "c1", risk[0].id).unwrap().len(), 1);
    assert!(save_inspection_items(
        &db,
        "c2",
        &[InspectionInput {
            id: Some(id),
            risk_item_id: risk[0].id,
            company_id: "c2".into(),
            frequency: "daily".into(),
            control_level: "post".into(),
            content: "越权".into(),
            standard: "完整".into(),
            method: None,
            responsible_role: None,
        }]
    )
    .is_err());
    assert_eq!(
        list_inspection_items(&db, "c1", risk[0].id).unwrap()[0].content,
        "复查隔离"
    );
    assert_eq!(schema_version(&db), "13");
    let _ = fs::remove_dir_all(root);
}

#[test]
fn delete_inspection_item_removes_only_the_owned_row() {
    let (root, db) = open_db("delete-inspection");
    seed_company(&db, "c1", "企业");
    seed_company(&db, "c2", "其他");
    let activity = save_activities(&db, "c1", &[activity_input(None, "c1", "吊装", "regular")]).unwrap();
    let risk = save_risk_items(
        &db,
        "c1",
        &[risk_input(None, activity[0].id, "c1", "lec", (None, None, None), "orange")],
    )
    .unwrap();
    let saved = save_inspection_items(
        &db,
        "c1",
        &[
            InspectionInput {
                id: None,
                risk_item_id: risk[0].id,
                company_id: "c1".into(),
                frequency: "daily".into(),
                control_level: "post".into(),
                content: "检查隔离".into(),
                standard: "完整".into(),
                method: None,
                responsible_role: None,
            },
            InspectionInput {
                id: None,
                risk_item_id: risk[0].id,
                company_id: "c1".into(),
                frequency: "weekly".into(),
                control_level: "team".into(),
                content: "复查隔离".into(),
                standard: "无破损".into(),
                method: None,
                responsible_role: None,
            },
        ],
    )
    .unwrap();
    assert!(delete_inspection_item(&db, "c2", saved[0].id).is_err());
    assert_eq!(list_inspection_items(&db, "c1", risk[0].id).unwrap().len(), 2);
    delete_inspection_item(&db, "c1", saved[0].id).unwrap();
    let remaining = list_inspection_items(&db, "c1", risk[0].id).unwrap();
    assert_eq!(remaining.len(), 1);
    assert_eq!(remaining[0].id, saved[1].id);
    assert_eq!(schema_version(&db), "13");
    let _ = fs::remove_dir_all(root);
}

#[test]
fn update_risk_level_persists_the_adjustment_reason() {
    let (root, db) = open_db("risk-level");
    seed_company(&db, "c1", "企业");
    seed_company(&db, "c2", "其他");
    let activity = save_activities(&db, "c1", &[activity_input(None, "c1", "吊装", "regular")]).unwrap();
    let risk = save_risk_items(
        &db,
        "c1",
        &[risk_input(None, activity[0].id, "c1", "lec", (None, None, None), "yellow")],
    )
    .unwrap();
    let updated = update_risk_level(&db, "c1", risk[0].id, "red", Some("现场复核后上调")).unwrap();
    assert_eq!(updated.risk_level, "red");
    assert_eq!(updated.ai_adjusted, 1);
    assert_eq!(updated.adjust_reason.as_deref(), Some("现场复核后上调"));
    let loaded = list_risk_items(&db, "c1", activity[0].id).unwrap();
    assert_eq!(loaded[0].risk_level, "red");
    assert_eq!(loaded[0].adjust_reason.as_deref(), Some("现场复核后上调"));
    let fallback = update_risk_level(&db, "c1", risk[0].id, "orange", None).unwrap();
    assert_eq!(fallback.adjust_reason.as_deref(), Some("人工调整风险等级"));
    assert!(update_risk_level(&db, "c2", risk[0].id, "blue", Some("越权")).is_err());
    assert_eq!(
        list_risk_items(&db, "c1", activity[0].id).unwrap()[0].risk_level,
        "orange"
    );
    assert_eq!(schema_version(&db), "13");
    let _ = fs::remove_dir_all(root);
}

#[test]
fn update_risk_matrix_edits_an_existing_matrix_evaluation() {
    let (root, db) = open_db("matrix");
    seed_company(&db, "c1", "企业");
    seed_company(&db, "c2", "其他");
    let activity = save_activities(&db, "c1", &[activity_input(None, "c1", "带电作业", "regular")]).unwrap();
    let matrix = save_risk_items(
        &db,
        "c1",
        &[risk_input(
            None,
            activity[0].id,
            "c1",
            "matrix",
            (Some("可能"), Some("严重"), Some("高")),
            "red",
        )],
    )
    .unwrap();
    let lec = save_risk_items(
        &db,
        "c1",
        &[risk_input(None, activity[0].id, "c1", "lec", (None, None, None), "orange")],
    )
    .unwrap();
    let updated = update_risk_matrix(
        &db,
        "c1",
        matrix[0].id,
        " 偶然 ",
        "较严重",
        "中",
        Some("orange"),
        Some("矩阵复核"),
    )
    .unwrap();
    assert_eq!(updated.eval_method, "matrix");
    assert_eq!(updated.matrix_likelihood.as_deref(), Some("偶然"));
    assert_eq!(updated.matrix_severity.as_deref(), Some("较严重"));
    assert_eq!(updated.matrix_level.as_deref(), Some("中"));
    assert_eq!(updated.risk_level, "orange");
    assert_eq!(updated.ai_adjusted, 1);
    assert_eq!(updated.adjust_reason.as_deref(), Some("矩阵复核"));
    let loaded = list_risk_items(&db, "c1", activity[0].id)
        .unwrap()
        .into_iter()
        .find(|item| item.id == matrix[0].id)
        .unwrap();
    assert_eq!(loaded.matrix_likelihood.as_deref(), Some("偶然"));
    assert_eq!(loaded.matrix_level.as_deref(), Some("中"));
    assert!(update_risk_matrix(
        &db,
        "c1",
        lec[0].id,
        "可能",
        "严重",
        "高",
        None,
        Some("不应改LEC")
    )
    .unwrap_err()
    .to_string()
    .contains("风险矩阵"));
    assert!(update_risk_matrix(
        &db,
        "c2",
        matrix[0].id,
        "可能",
        "严重",
        "高",
        None,
        Some("越权")
    )
    .is_err());
    let saved_again = save_risk_items(
        &db,
        "c1",
        &[RiskItemInput {
            id: Some(matrix[0].id),
            activity_id: activity[0].id,
            company_id: "c1".into(),
            hazard_source: "带电部件".into(),
            hazard_category: "energy".into(),
            accident_type: "触电".into(),
            eval_method: "matrix".into(),
            lec_l: None,
            lec_e: None,
            lec_c: None,
            lec_d: None,
            matrix_likelihood: Some("频繁".into()),
            matrix_severity: Some("灾难".into()),
            matrix_level: Some("极高".into()),
            risk_level: "red".into(),
            legal_basis: Some("安全法规 第一条".into()),
            ai_adjusted: 1,
            adjust_reason: Some("批量保存矩阵".into()),
        }],
    )
    .unwrap();
    assert_eq!(saved_again[0].id, matrix[0].id);
    assert_eq!(saved_again[0].matrix_likelihood.as_deref(), Some("频繁"));
    assert_eq!(saved_again[0].hazard_source, "带电部件");
    assert_eq!(schema_version(&db), "13");
    let _ = fs::remove_dir_all(root);
}

#[test]
fn overdue_and_due_soon_queues_follow_local_calendar_rules() {
    let (root, db) = open_db("queues");
    seed_company(&db, "c1", "企业");
    seed_company(&db, "c2", "其他");
    for (id, file) in [
        ("seven", "f1"),
        ("overdue-late", "f1"),
        ("today-a", "f1"),
        ("eight", "f1"),
        ("today-b", "f1"),
        ("overdue-early", "f1"),
        ("closed-overdue", "f1"),
        ("closed-soon", "f1"),
        ("cross-year", "f1"),
        ("other", "f2"),
    ] {
        seed_article(&db, id, file);
    }

    let seven = create_order(&db, "c1", "r-seven", "seven", "七天", "2026-11-05");
    let overdue_late = create_order(&db, "c1", "r-late", "overdue-late", "逾期后", "2026-10-28");
    let mut today_a = create_order(&db, "c1", "r-today-a", "today-a", "今天甲", "2026-10-29");
    today_a = transition_remediation(
        &db,
        "c1",
        TransitionRemediationInput {
            id: today_a.id.clone(),
            expected_revision: today_a.revision,
            action: "start".into(),
            actor: "负责人".into(),
            note: String::new(),
        },
        11,
    )
    .unwrap();
    today_a = add_remediation_evidence(
        &db,
        "c1",
        AddRemediationEvidenceInput {
            order_id: today_a.id.clone(),
            expected_revision: today_a.revision,
            file_name: "a.txt".into(),
            bytes: vec![1],
            note: String::new(),
        },
        12,
    )
    .unwrap();
    today_a = transition_remediation(
        &db,
        "c1",
        TransitionRemediationInput {
            id: today_a.id.clone(),
            expected_revision: today_a.revision,
            action: "submit".into(),
            actor: "负责人".into(),
            note: "提交".into(),
        },
        13,
    )
    .unwrap();
    assert_eq!(today_a.status, "pending_review");
    let _eight = create_order(&db, "c1", "r-eight", "eight", "八天", "2026-11-06");
    let today_b = create_order(&db, "c1", "r-today-b", "today-b", "今天乙", "2026-10-29");
    let mut overdue_early =
        create_order(&db, "c1", "r-early", "overdue-early", "逾期前", "2026-10-01");
    overdue_early = transition_remediation(
        &db,
        "c1",
        TransitionRemediationInput {
            id: overdue_early.id.clone(),
            expected_revision: overdue_early.revision,
            action: "start".into(),
            actor: "负责人".into(),
            note: String::new(),
        },
        14,
    )
    .unwrap();
    overdue_early = add_remediation_evidence(
        &db,
        "c1",
        AddRemediationEvidenceInput {
            order_id: overdue_early.id.clone(),
            expected_revision: overdue_early.revision,
            file_name: "b.txt".into(),
            bytes: vec![2],
            note: String::new(),
        },
        15,
    )
    .unwrap();
    overdue_early = transition_remediation(
        &db,
        "c1",
        TransitionRemediationInput {
            id: overdue_early.id.clone(),
            expected_revision: overdue_early.revision,
            action: "submit".into(),
            actor: "负责人".into(),
            note: "提交".into(),
        },
        16,
    )
    .unwrap();
    let mut closed_overdue =
        create_order(&db, "c1", "r-closed-overdue", "closed-overdue", "关闭逾期", "2026-10-01");
    closed_overdue = transition_remediation(
        &db,
        "c1",
        TransitionRemediationInput {
            id: closed_overdue.id.clone(),
            expected_revision: closed_overdue.revision,
            action: "start".into(),
            actor: "负责人".into(),
            note: String::new(),
        },
        17,
    )
    .unwrap();
    closed_overdue = add_remediation_evidence(
        &db,
        "c1",
        AddRemediationEvidenceInput {
            order_id: closed_overdue.id.clone(),
            expected_revision: closed_overdue.revision,
            file_name: "c.txt".into(),
            bytes: vec![3],
            note: String::new(),
        },
        18,
    )
    .unwrap();
    closed_overdue = transition_remediation(
        &db,
        "c1",
        TransitionRemediationInput {
            id: closed_overdue.id.clone(),
            expected_revision: closed_overdue.revision,
            action: "submit".into(),
            actor: "负责人".into(),
            note: "提交".into(),
        },
        19,
    )
    .unwrap();
    closed_overdue = transition_remediation(
        &db,
        "c1",
        TransitionRemediationInput {
            id: closed_overdue.id.clone(),
            expected_revision: closed_overdue.revision,
            action: "close".into(),
            actor: "负责人".into(),
            note: "关闭".into(),
        },
        20,
    )
    .unwrap();
    assert_eq!(closed_overdue.status, "closed");
    let mut closed_soon =
        create_order(&db, "c1", "r-closed-soon", "closed-soon", "关闭将到期", "2026-11-01");
    closed_soon = transition_remediation(
        &db,
        "c1",
        TransitionRemediationInput {
            id: closed_soon.id.clone(),
            expected_revision: closed_soon.revision,
            action: "start".into(),
            actor: "负责人".into(),
            note: String::new(),
        },
        21,
    )
    .unwrap();
    closed_soon = add_remediation_evidence(
        &db,
        "c1",
        AddRemediationEvidenceInput {
            order_id: closed_soon.id.clone(),
            expected_revision: closed_soon.revision,
            file_name: "d.txt".into(),
            bytes: vec![4],
            note: String::new(),
        },
        22,
    )
    .unwrap();
    closed_soon = transition_remediation(
        &db,
        "c1",
        TransitionRemediationInput {
            id: closed_soon.id.clone(),
            expected_revision: closed_soon.revision,
            action: "submit".into(),
            actor: "负责人".into(),
            note: "提交".into(),
        },
        23,
    )
    .unwrap();
    let _ = transition_remediation(
        &db,
        "c1",
        TransitionRemediationInput {
            id: closed_soon.id.clone(),
            expected_revision: closed_soon.revision,
            action: "close".into(),
            actor: "负责人".into(),
            note: "关闭".into(),
        },
        24,
    )
    .unwrap();
    let _cross = create_order(&db, "c1", "r-cross", "cross-year", "跨年", "2027-01-04");
    let other = create_order(&db, "c2", "r-other", "other", "他企业逾期", "2026-10-01");

    let queues = list_remediation_queues(&db, "c1", "2026-10-29").unwrap();
    assert_eq!(
        queues.upcoming.iter().map(|item| item.title.as_str()).collect::<Vec<_>>(),
        ["今天甲", "今天乙", "七天"]
    );
    assert_eq!(
        queues.overdue.iter().map(|item| item.title.as_str()).collect::<Vec<_>>(),
        ["逾期前", "逾期后"]
    );
    assert_eq!(
        queues.review.iter().map(|item| item.title.as_str()).collect::<Vec<_>>(),
        ["逾期前", "今天甲"]
    );
    assert!(!is_remediation_overdue("2026-10-29", "open", "2026-10-29"));
    assert_eq!(
        list_due_soon_remediations(&db, "c1", "2026-12-28")
            .unwrap()
            .iter()
            .map(|item| item.title.as_str())
            .collect::<Vec<_>>(),
        ["跨年"]
    );
    assert_eq!(
        list_overdue_remediations(&db, "c1", "2026-10-29")
            .unwrap()
            .iter()
            .map(|item| item.id.as_str())
            .collect::<Vec<_>>(),
        [overdue_early.id.as_str(), overdue_late.id.as_str()]
    );
    assert!(list_overdue_remediations(&db, "c1", "2026-10-29")
        .unwrap()
        .iter()
        .all(|item| item.id != other.id && item.id != seven.id && item.id != today_b.id));
    assert!(list_overdue_remediations(&db, "c2", "2026-10-29")
        .unwrap()
        .iter()
        .any(|item| item.id == other.id));
    assert!(list_due_soon_remediations(&db, "c2", "2026-10-29")
        .unwrap()
        .is_empty());
    assert!(list_remediation_queues(&db, "missing", "2026-10-29").is_err());
    assert_eq!(schema_version(&db), "13");
    let _ = fs::remove_dir_all(root);
}
