use std::fs;
use std::time::{SystemTime, UNIX_EPOCH};

use rusqlite::params;
use serde_json::{json, Value};
use vault_risk::*;

fn temp_dir(label: &str) -> std::path::PathBuf {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let path = std::env::temp_dir().join(format!("vault-risk-{label}-{nanos}"));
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

fn seed_article(
    db: &RiskDb,
    id: &str,
    file_id: &str,
    number: &str,
    title: &str,
    content: &str,
    regulation: &str,
    compliant: Option<i64>,
    status: &str,
) {
    db.with_conn(|conn| {
        conn.execute(
            "INSERT OR IGNORE INTO regulation_files (id, file_name, file_type, upload_time, regulation_name) VALUES (?1, 't.pdf', 'pdf', 1, ?2)",
            params![file_id, regulation],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO articles (id, regulation_file_id, article_number, title, content, content_hash, is_compliant, assessment_status) VALUES (?1, ?2, ?3, ?4, ?5, '', ?6, ?7)",
            params![id, file_id, number, title, content, compliant, status],
        )
        .unwrap();
    });
}

fn seed_activity(db: &RiskDb, id: i64, company: &str, name: &str, kind: &str, status: &str) {
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO dp_activities (id, company_id, name, activity_type, sort_order, status, source) VALUES (?1, ?2, ?3, ?4, 0, ?5, 'manual')",
            params![id, company, name, kind, status],
        )
        .unwrap();
    });
}

fn seed_risk(
    db: &RiskDb,
    id: i64,
    activity: i64,
    company: &str,
    hazard: &str,
    category: &str,
    accident: &str,
    method: &str,
    l: Option<f64>,
    e: Option<f64>,
    c: Option<f64>,
    d: Option<f64>,
    level: &str,
    legal: Option<&str>,
    ml: Option<&str>,
    ms: Option<&str>,
    mlevel: Option<&str>,
) {
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO dp_risk_items (id, activity_id, company_id, hazard_source, hazard_category, accident_type, eval_method, lec_l, lec_e, lec_c, lec_d, risk_level, legal_basis, matrix_likelihood, matrix_severity, matrix_level, ai_adjusted) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,0)",
            params![id, activity, company, hazard, category, accident, method, l, e, c, d, level, legal, ml, ms, mlevel],
        )
        .unwrap();
    });
}

fn profile(id: &str) -> Value {
    json!({
        "id": id, "name": "企业", "industry": "制造", "scale": "小型",
        "processDesc": "生产", "specialEquipment": [], "chemicals": [], "riskTags": []
    })
}

fn settings() -> AiSettings {
    AiSettings {
        api_enabled: true,
        api_base_url: "http://127.0.0.1/v1/chat/completions".into(),
        api_model: "test-model".into(),
        credential: "isolated-loopback-key".into(),
    }
}

fn proposal(citations: Value) -> String {
    json!({"items": [{"hazardSource": "高温金属飞溅", "hazardCategory": "energy", "accidentType": "灼烫", "verification": "核实飞溅防护和隔离状况", "citations": citations}]}).to_string()
}

fn remediation_input(request_id: &str, source_id: &str) -> CreateRemediationInput {
    parse_create_remediation(&json!({
        "requestId": request_id, "sourceKind": "article", "sourceId": source_id, "title": "整改", "description": "问题",
        "responsiblePerson": "负责人", "deadline": "2026-12-31", "plan": "维修", "actor": "操作人"
    }))
    .unwrap()
}

#[test]
fn lec_thresholds_are_strictly_greater() {
    let levels: Vec<_> = [20.0, 21.0, 70.0, 71.0, 160.0, 161.0]
        .into_iter()
        .map(|value| calculate_risk_candidate_lec(value, 1.0, 1.0).1.as_str())
        .collect();
    assert_eq!(
        levels,
        ["blue", "yellow", "yellow", "orange", "orange", "red"]
    );
}

#[test]
fn lec_adjustment_matches_the_evaluation_screen() {
    let mut item = RiskItem {
        id: 1,
        activity_id: 10,
        company_id: "risk-test".into(),
        hazard_source: "吊装作业".into(),
        hazard_category: "energy".into(),
        accident_type: "物体打击".into(),
        eval_method: "lec".into(),
        lec_l: Some(1.0),
        lec_e: Some(2.0),
        lec_c: Some(10.0),
        lec_d: Some(20.0),
        matrix_likelihood: None,
        matrix_severity: None,
        matrix_level: None,
        risk_level: "yellow".into(),
        legal_basis: Some("《安全生产法》第四十二条".into()),
        ai_adjusted: 0,
        adjust_reason: None,
    };
    apply_lec_change(&mut item, "lecL", 2.0, None).unwrap();
    assert_eq!(
        (
            item.lec_l,
            item.lec_d,
            item.risk_level.as_str(),
            item.ai_adjusted,
            item.adjust_reason.as_deref()
        ),
        (Some(2.0), Some(40.0), "yellow", 1, Some("人工调整LEC参数"))
    );
    apply_risk_level(&mut item, "red", None).unwrap();
    assert_eq!(
        (item.risk_level.as_str(), item.adjust_reason.as_deref()),
        ("red", Some("人工调整风险等级"))
    );
    assert_eq!(
        normalize_legal_basis(Some("[\"依据一\",\"依据二\"]")),
        vec!["依据一".to_string(), "依据二".to_string()]
    );
}

#[test]
fn profile_survives_company_name_reseed() {
    let (root, db) = open_db("profile");
    seed_company(&db, "c1", "企业");
    save_risk_company_profile(&db, "c1", parse_profile(&profile("c1")).unwrap()).unwrap();
    seed_company_name(&db, "c1", "新名称").unwrap();
    let loaded = get_risk_company_profile(&db, "c1").unwrap();
    assert_eq!(loaded.process_desc, "生产");
    assert_eq!(loaded.name, "新名称");
    assert!(save_risk_company_profile(&db, "c1", parse_profile(&profile("c2")).unwrap()).is_err());
    let _ = fs::remove_dir_all(root);
}

#[test]
fn saved_risk_is_still_there_after_reopen() {
    let (root, db) = open_db("reopen");
    seed_company(&db, "c1", "企业");
    let saved = save_activities(
        &db,
        "c1",
        &[ActivityInput {
            id: None,
            company_id: "c1".into(),
            name: "吊装".into(),
            activity_type: "regular".into(),
            sort_order: 1,
            status: "confirmed".into(),
            source: "manual".into(),
        }],
    )
    .unwrap();
    save_risk_items(
        &db,
        "c1",
        &[RiskItemInput {
            id: None,
            activity_id: saved[0].id,
            company_id: "c1".into(),
            hazard_source: "吊装坠落".into(),
            hazard_category: "energy".into(),
            accident_type: "物体打击".into(),
            eval_method: "lec".into(),
            lec_l: Some(2.0),
            lec_e: Some(4.0),
            lec_c: Some(20.0),
            lec_d: Some(160.0),
            matrix_likelihood: None,
            matrix_severity: None,
            matrix_level: None,
            risk_level: "orange".into(),
            legal_basis: Some("安全法规 第一条".into()),
            ai_adjusted: 0,
            adjust_reason: None,
        }],
    )
    .unwrap();
    drop(db);
    let db = RiskDb::open(&root).unwrap();
    let version: String = db.with_conn(|conn| {
        conn.query_row(
            "SELECT value FROM settings WHERE key = 'schema_version'",
            [],
            |row| row.get(0),
        )
        .unwrap()
    });
    assert_eq!(version, "13");
    let risks = list_risk_items(&db, "c1", saved[0].id).unwrap();
    assert_eq!(risks[0].hazard_source, "吊装坠落");
    assert_eq!(risks[0].risk_level, "orange");
    let _ = fs::remove_dir_all(root);
}

#[test]
fn activities_are_company_scoped_and_can_be_confirmed() {
    let (root, db) = open_db("activities");
    seed_company(&db, "c1", "企业");
    seed_company(&db, "c2", "其他");
    let saved = save_activities(
        &db,
        "c1",
        &[ActivityInput {
            id: None,
            company_id: "c1".into(),
            name: " 吊装 ".into(),
            activity_type: "regular".into(),
            sort_order: 1,
            status: "draft".into(),
            source: "manual".into(),
        }],
    )
    .unwrap();
    assert_eq!(saved[0].name, "吊装");
    assert!(save_activities(
        &db,
        "c2",
        &[ActivityInput {
            id: Some(saved[0].id),
            company_id: "c2".into(),
            name: "越权".into(),
            activity_type: "regular".into(),
            sort_order: 0,
            status: "draft".into(),
            source: "manual".into(),
        }]
    )
    .is_err());
    confirm_activities(&db, "c1").unwrap();
    assert!(list_activities(&db, "c1")
        .unwrap()
        .iter()
        .all(|activity| activity.status == "confirmed"));
    assert!(delete_activity(&db, "c2", saved[0].id).is_err());
    delete_activity(&db, "c1", saved[0].id).unwrap();
    assert!(list_activities(&db, "c1").unwrap().is_empty());
    let _ = fs::remove_dir_all(root);
}

#[test]
fn remediation_state_machine_evidence_and_inspection_boundaries() {
    let (root, db) = open_db("remediation");
    seed_company(&db, "c1", "企业");
    seed_company(&db, "c2", "其他企业");
    seed_article(
        &db,
        "a",
        "f",
        "第一条",
        "",
        "原文",
        "测试法规",
        Some(0),
        "non_compliant",
    );
    seed_activity(&db, 1, "c1", "生产", "regular", "confirmed");
    seed_risk(
        &db, 1, 1, "c1", "火源", "energy", "火灾", "lec", None, None, None, None, "red", None,
        None, None, None,
    );
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO dp_inspection_items (id, risk_item_id, company_id, frequency, control_level, content, standard) VALUES (1, 1, 'c1', 'daily', 'post', '检查消防', '完好')",
            [],
        )
        .unwrap();
    });
    let input = remediation_input("r1", "a");
    let order = create_remediation(&db, "c1", input.clone(), 10).unwrap();
    assert_eq!(
        create_remediation(&db, "c1", input.clone(), 11).unwrap().id,
        order.id
    );
    let mut second = input.clone();
    second.request_id = "r2".into();
    assert_eq!(
        create_remediation(&db, "c1", second, 12).unwrap().id,
        order.id
    );
    let mut changed = input.clone();
    changed.title = "changed".into();
    assert!(create_remediation(&db, "c1", changed, 13)
        .unwrap_err()
        .to_string()
        .contains("requestId"));
    assert!(parse_record_inspection(
        &json!({"inspectionItemId": 1, "result": "issue", "inspector": "检查员", "note": ""})
    )
    .is_err());
    let passed = record_inspection(
        &db,
        "c1",
        parse_record_inspection(
            &json!({"inspectionItemId": 1, "result": "passed", "inspector": "检查员", "note": ""}),
        )
        .unwrap(),
        20,
    )
    .unwrap();
    let mut from_pass = input.clone();
    from_pass.request_id = "pass".into();
    from_pass.source_kind = "inspection".into();
    from_pass.source_id = passed.id;
    assert!(create_remediation(&db, "c1", from_pass, 21).is_err());
    let issue = record_inspection(&db, "c1", parse_record_inspection(&json!({"inspectionItemId": 1, "result": "issue", "inspector": "检查员", "note": "损坏"})).unwrap(), 22).unwrap();
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE dp_inspection_items SET content = '新模板' WHERE id = 1",
            [],
        )
        .unwrap()
    });
    assert_eq!(
        list_inspection_executions(&db, "c1")
            .unwrap()
            .iter()
            .find(|item| item.id == issue.id)
            .unwrap()
            .source_snapshot
            .title,
        "检查消防"
    );
    let mut from_issue = input.clone();
    from_issue.request_id = "issue".into();
    from_issue.source_kind = "inspection".into();
    from_issue.source_id = issue.id;
    assert!(create_remediation(&db, "c1", from_issue, 23)
        .unwrap()
        .source_snapshot
        .content
        .contains("损坏"));
    assert!(record_inspection(
        &db,
        "c2",
        parse_record_inspection(
            &json!({"inspectionItemId": 1, "result": "passed", "inspector": "检查员", "note": ""})
        )
        .unwrap(),
        24
    )
    .is_err());

    let mut current = order;
    let step = |current: &mut RemediationOrder, action: &str, note: &str| {
        *current = transition_remediation(
            &db,
            "c1",
            TransitionRemediationInput {
                id: current.id.clone(),
                expected_revision: current.revision,
                action: action.into(),
                actor: "检查员".into(),
                note: note.into(),
            },
            30,
        )
        .unwrap();
    };
    assert!(transition_remediation(
        &db,
        "c1",
        TransitionRemediationInput {
            id: current.id.clone(),
            expected_revision: current.revision,
            action: "close".into(),
            actor: "检查员".into(),
            note: "说明".into()
        },
        30
    )
    .is_err());
    step(&mut current, "start", "");
    assert!(transition_remediation(
        &db,
        "c1",
        TransitionRemediationInput {
            id: current.id.clone(),
            expected_revision: 1,
            action: "submit".into(),
            actor: "检查员".into(),
            note: "完成".into()
        },
        31
    )
    .is_err());
    current = add_remediation_evidence(
        &db,
        "c1",
        AddRemediationEvidenceInput {
            order_id: current.id.clone(),
            expected_revision: current.revision,
            file_name: "证据.txt".into(),
            bytes: vec![1, 2],
            note: String::new(),
        },
        33,
    )
    .unwrap();
    step(&mut current, "submit", "说明");
    assert!(
        remove_remediation_evidence(&db, "c1", &current.evidence[0].id, current.revision, 35)
            .is_err()
    );
    step(&mut current, "return", "说明");
    step(&mut current, "submit", "说明");
    step(&mut current, "close", "说明");
    assert_eq!(current.status, "closed");
    assert_eq!(
        current
            .events
            .iter()
            .map(|event| event.action.as_str())
            .collect::<Vec<_>>(),
        [
            "create",
            "start",
            "add_evidence",
            "submit",
            "return",
            "submit",
            "close"
        ]
    );
    assert_eq!(
        article_compliance(&db, "a").unwrap(),
        (Some(0), "non_compliant".to_string())
    );
    let _ = fs::remove_dir_all(root);
}

#[test]
fn evidence_tamper_and_failed_event_roll_back() {
    let (root, db) = open_db("evidence");
    seed_company(&db, "c1", "企业");
    seed_article(
        &db,
        "a",
        "f",
        "第一条",
        "标题",
        "原文",
        "测试法规",
        Some(0),
        "non_compliant",
    );
    seed_article(
        &db,
        "b",
        "f",
        "第二条",
        "标题",
        "另一条",
        "测试法规",
        Some(0),
        "non_compliant",
    );
    let mut order = create_remediation(&db, "c1", remediation_input("r1", "a"), 1).unwrap();
    order = transition_remediation(
        &db,
        "c1",
        TransitionRemediationInput {
            id: order.id.clone(),
            expected_revision: 1,
            action: "start".into(),
            actor: "负责人".into(),
            note: String::new(),
        },
        2,
    )
    .unwrap();
    order = add_remediation_evidence(
        &db,
        "c1",
        AddRemediationEvidenceInput {
            order_id: order.id.clone(),
            expected_revision: order.revision,
            file_name: "a.txt".into(),
            bytes: vec![1],
            note: String::new(),
        },
        3,
    )
    .unwrap();
    let file = root
        .join("evidence")
        .join("remediation")
        .join(&order.evidence[0].id);
    fs::write(&file, "x").unwrap();
    assert!(read_remediation_evidence(&db, "c1", &order.evidence[0].id).is_err());
    fs::remove_file(&file).unwrap();
    assert!(transition_remediation(
        &db,
        "c1",
        TransitionRemediationInput {
            id: order.id.clone(),
            expected_revision: order.revision,
            action: "submit".into(),
            actor: "负责人".into(),
            note: "完成".into()
        },
        4
    )
    .is_err());
    assert_eq!(
        get_remediation(&db, "c1", &order.id).unwrap().status,
        "in_progress"
    );
    let mut another = create_remediation(&db, "c1", remediation_input("r9", "b"), 6).unwrap();
    another = add_remediation_evidence(
        &db,
        "c1",
        AddRemediationEvidenceInput {
            order_id: another.id.clone(),
            expected_revision: another.revision,
            file_name: "证据.txt".into(),
            bytes: vec![9],
            note: String::new(),
        },
        7,
    )
    .unwrap();
    let evidence_id = another.evidence[0].id.clone();
    assert!(remove_remediation_evidence(&db, "c1", &evidence_id, 1, 8).is_err());
    another = remove_remediation_evidence(&db, "c1", &evidence_id, another.revision, 9).unwrap();
    assert!(another.evidence.is_empty());
    assert!(evidence_removed_at(&db, &evidence_id).unwrap() > 0);
    db.fail_next_event.set(true);
    let revision = another.revision;
    assert!(transition_remediation(
        &db,
        "c1",
        TransitionRemediationInput {
            id: another.id.clone(),
            expected_revision: revision,
            action: "start".into(),
            actor: "操作员".into(),
            note: String::new()
        },
        10
    )
    .is_err());
    let after = get_remediation(&db, "c1", &another.id).unwrap();
    assert_eq!(after.status, "open");
    assert_eq!(after.revision, revision);
    let _ = fs::remove_dir_all(root);
}

fn seed_candidate(db: &RiskDb) {
    seed_company(db, "test-company", "测试公司私有名称");
    seed_company(db, "other", "其他测试企业");
    for (id, company_id, name, status) in [
        (1, "test-company", "车间焊接", "confirmed"),
        (2, "test-company", "草稿焊接", "draft"),
        (3, "other", "其他公司焊接", "confirmed"),
        (4, "test-company", "无匹配项目", "confirmed"),
    ] {
        seed_activity(db, id, company_id, name, "regular", status);
    }
    seed_article(
        db,
        "private-article-id",
        "private-reg-id",
        "第一条",
        "",
        "焊接现场应采取火花飞溅防护。",
        "安全法规",
        None,
        "unassessed",
    );
    seed_article(
        db,
        "unrelated",
        "private-reg-id",
        "第二条",
        "",
        "不相关的满载电梯检验。",
        "安全法规",
        None,
        "unassessed",
    );
}

#[test]
fn risk_candidates_keep_citations_cache_and_reject_empty_adoption() {
    let (root, db) = open_db("candidates");
    seed_candidate(&db);
    let session = SessionState::new("test-company", 1);
    let received = session.current();
    let mut service = RiskCandidateService::new(Clock::new(1_000));
    let generated = service
        .generate(
            &db,
            &session,
            &received,
            &settings(),
            1,
            None,
            &mut |_| unreachable!(),
            &mut |_settings, prompt| {
                let material: Value = serde_json::from_str(prompt.lines().last().unwrap()).unwrap();
                assert_eq!(material["activityName"], "车间焊接");
                assert_eq!(material["sources"][0]["alias"], "R1");
                assert_eq!(
                    material["sources"][0]["excerpt"],
                    "焊接现场应采取火花飞溅防护。"
                );
                for secret in [
                    "测试公司私有名称",
                    "测试联系人",
                    "private-article-id",
                    "不相关",
                    "isolated-loopback-key",
                ] {
                    assert!(!prompt.contains(secret), "{secret}");
                }
                Ok(proposal(json!(["R1"])))
            },
        )
        .unwrap();
    assert_eq!(
        generated.items[0].citations[0].article_id,
        "private-article-id"
    );
    let counts = db.with_conn(|conn| {
        let risks: i64 = conn
            .query_row("SELECT COUNT(*) FROM dp_risk_items", [], |row| row.get(0))
            .unwrap();
        let adopted: i64 = conn
            .query_row("SELECT COUNT(*) FROM risk_candidate_adoptions", [], |row| {
                row.get(0)
            })
            .unwrap();
        (risks, adopted)
    });
    assert_eq!(counts, (0, 0));
    let candidate_id = generated.items[0].id.clone();
    assert!(
        parse_adoption(&json!({"candidateId": candidate_id, "l": "2", "e": 4, "c": 20})).is_err()
    );
    let adopted = service
        .adopt(
            &db,
            &session,
            &received,
            parse_adoption(&json!({"candidateId": candidate_id, "l": 2, "e": 4, "c": 20})).unwrap(),
        )
        .unwrap();
    assert_eq!(
        (adopted.risk_id, adopted.lec_d, adopted.risk_level.as_str()),
        (1, 160.0, "orange")
    );
    let (legal, adjusted): (String, i64) = db.with_conn(|conn| {
        conn.query_row(
            "SELECT legal_basis, ai_adjusted FROM dp_risk_items",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap()
    });
    assert_eq!(legal, "[\"安全法规 第一条\"]");
    assert_eq!(adjusted, 0);
    drop(service);
    let db = RiskDb::open(&root).unwrap();
    let mut restarted = RiskCandidateService::new(Clock::new(2_000));
    let session = SessionState::new("test-company", 1);
    let received = session.current();
    assert_eq!(
        restarted
            .adopt(
                &db,
                &session,
                &received,
                parse_adoption(&json!({"candidateId": candidate_id, "l": 2, "e": 4, "c": 20}))
                    .unwrap()
            )
            .unwrap()
            .risk_id,
        adopted.risk_id
    );
    let audit_model: String = db.with_conn(|conn| {
        conn.query_row("SELECT model FROM risk_candidate_adoptions", [], |row| {
            row.get(0)
        })
        .unwrap()
    });
    assert_eq!(audit_model, "test-model");
    assert!(restarted
        .adopt(
            &db,
            &session,
            &received,
            AdoptRiskCandidateInput {
                candidate_id: candidate_id.clone(),
                l: 2.0,
                e: 4.0,
                c: 30.0
            }
        )
        .unwrap_err()
        .to_string()
        .contains("已采纳"));
    db.with_conn(|conn| {
        conn.execute("DELETE FROM dp_risk_items WHERE id = 1", [])
            .unwrap()
    });
    assert!(restarted
        .adopt(
            &db,
            &session,
            &received,
            AdoptRiskCandidateInput {
                candidate_id,
                l: 2.0,
                e: 4.0,
                c: 20.0
            }
        )
        .unwrap_err()
        .to_string()
        .contains("已删除"));

    let mut service = RiskCandidateService::new(Clock::new(3_000));
    assert!(service
        .generate(
            &db,
            &session,
            &received,
            &settings(),
            2,
            None,
            &mut |_| unreachable!(),
            &mut |_, _| Ok(proposal(json!(["R1"])))
        )
        .unwrap_err()
        .to_string()
        .contains("确认"));
    let mut disabled = settings();
    disabled.api_enabled = false;
    assert!(service
        .generate(
            &db,
            &session,
            &received,
            &disabled,
            1,
            None,
            &mut |_| unreachable!(),
            &mut |_, _| unreachable!()
        )
        .unwrap_err()
        .to_string()
        .contains("启用"));
    assert!(service.generate(&db, &session, &received, &settings(), 1, None, &mut |_| unreachable!(), &mut |_, _| Ok(json!({"items":[{"hazardSource":"高温金属飞溅","hazardCategory":"energy","accidentType":"灼烫","verification":"核实","citations":["R1"],"lecD":800}]}).to_string())).unwrap_err().to_string().contains("字段无效"));
    assert!(service
        .generate(
            &db,
            &session,
            &received,
            &settings(),
            1,
            None,
            &mut |_| unreachable!(),
            &mut |_, _| Ok(proposal(json!(["R2"])))
        )
        .unwrap_err()
        .to_string()
        .contains("未提供"));
    assert!(service
        .generate(
            &db,
            &session,
            &received,
            &settings(),
            1,
            None,
            &mut |_| unreachable!(),
            &mut |_, _| Err(AppError::invalid("boom"))
        )
        .unwrap_err()
        .to_string()
        .starts_with("AI API 请求失败"));
    let empty = service
        .generate(
            &db,
            &session,
            &received,
            &settings(),
            4,
            None,
            &mut |_| unreachable!(),
            &mut |_, _| Ok(proposal(json!([]))),
        )
        .unwrap();
    assert!(empty.items[0].citations.is_empty());
    assert!(service
        .adopt(
            &db,
            &session,
            &received,
            AdoptRiskCandidateInput {
                candidate_id: empty.items[0].id.clone(),
                l: 1.0,
                e: 1.0,
                c: 1.0
            }
        )
        .unwrap_err()
        .to_string()
        .contains("无法规引用"));
    let _ = fs::remove_dir_all(root);
}

#[test]
fn candidate_adoption_checks_activity_citation_ttl_session_and_rollback() {
    let (root, db) = open_db("adopt");
    seed_candidate(&db);
    let session = SessionState::new("test-company", 3);
    let received = session.current();
    let clock = Clock::new(5_000);
    let mut service = RiskCandidateService::new(clock.clone());
    let next = |service: &mut RiskCandidateService| {
        let generated = service
            .generate(
                &db,
                &session,
                &received,
                &settings(),
                1,
                None,
                &mut |_| unreachable!(),
                &mut |_, _| Ok(proposal(json!(["R1"]))),
            )
            .unwrap();
        AdoptRiskCandidateInput {
            candidate_id: generated.items[0].id.clone(),
            l: 1.0,
            e: 1.0,
            c: 20.0,
        }
    };
    let changed = next(&mut service);
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE dp_activities SET activity_type = 'unusual' WHERE id = 1",
            [],
        )
        .unwrap()
    });
    assert!(service
        .adopt(&db, &session, &received, changed)
        .unwrap_err()
        .to_string()
        .contains("活动已变更"));
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE dp_activities SET activity_type = 'regular' WHERE id = 1",
            [],
        )
        .unwrap()
    });
    let stale = next(&mut service);
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE articles SET content = content || '经修订' WHERE id = 'private-article-id'",
            [],
        )
        .unwrap()
    });
    assert!(service
        .adopt(&db, &session, &received, stale)
        .unwrap_err()
        .to_string()
        .contains("条款已变更"));
    db.with_conn(|conn| conn.execute("UPDATE articles SET content = '焊接现场应采取火花飞溅防护。' WHERE id = 'private-article-id'", []).unwrap());
    let expired = next(&mut service);
    clock.set(5_000 + 15 * 60_000 + 1);
    assert!(service
        .adopt(&db, &session, &received, expired)
        .unwrap_err()
        .to_string()
        .contains("已过期"));
    clock.set(5_000);
    let other = next(&mut service);
    session.revision.set(4);
    let current = session.current();
    assert!(service
        .adopt(&db, &session, &current, other)
        .unwrap_err()
        .to_string()
        .contains("会话已变更"));
    let generated = service
        .generate(
            &db,
            &session,
            &current,
            &settings(),
            1,
            None,
            &mut |_| unreachable!(),
            &mut |_, _| Ok(proposal(json!(["R1"]))),
        )
        .unwrap();
    db.fail_next_adoption.set(true);
    assert!(service
        .adopt(
            &db,
            &session,
            &current,
            AdoptRiskCandidateInput {
                candidate_id: generated.items[0].id.clone(),
                l: 1.0,
                e: 1.0,
                c: 20.0
            }
        )
        .unwrap_err()
        .to_string()
        .contains("audit insert failed"));
    let counts: (i64, i64) = db.with_conn(|conn| {
        (
            conn.query_row("SELECT COUNT(*) FROM dp_risk_items", [], |row| row.get(0))
                .unwrap(),
            conn.query_row("SELECT COUNT(*) FROM risk_candidate_adoptions", [], |row| {
                row.get(0)
            })
            .unwrap(),
        )
    });
    assert_eq!(counts, (0, 0));
    let adopted = service
        .adopt(
            &db,
            &session,
            &current,
            AdoptRiskCandidateInput {
                candidate_id: generated.items[0].id.clone(),
                l: 1.0,
                e: 1.0,
                c: 20.0,
            },
        )
        .unwrap();
    assert_eq!((adopted.lec_d, adopted.risk_level.as_str()), (20.0, "blue"));
    let outcome = service.generate(
        &db,
        &session,
        &current,
        &settings(),
        1,
        None,
        &mut |_| unreachable!(),
        &mut |_, _| {
            db.with_conn(|conn| {
                conn.execute(
                    "UPDATE dp_activities SET name = '重新确认的焊接' WHERE id = 1",
                    [],
                )
                .unwrap()
            });
            Ok(proposal(json!(["R1"])))
        },
    );
    assert!(outcome.unwrap_err().to_string().contains("已变更"));
    let _ = fs::remove_dir_all(root);
}

#[test]
fn followup_keeps_scope_and_empty_citation_search() {
    let (root, db) = open_db("followup");
    seed_candidate(&db);
    seed_risk(
        &db,
        7,
        1,
        "test-company",
        "飞溅",
        "energy",
        "灼烫",
        "lec",
        Some(1.0),
        Some(1.0),
        Some(1.0),
        Some(1.0),
        "blue",
        None,
        None,
        None,
        None,
    );
    let session = SessionState::new("test-company", 1);
    let received = session.current();
    let mut service = RiskFollowupService::default();
    let mut called = false;
    assert!(service
        .generate(
            &db,
            &session,
            &received,
            &settings(),
            &FollowupGenerateInput::Control { risk_id: 7 },
            Some(&json!({"asOf": "2026-01-01", "files": []})),
            &mut |_| Err(AppError::invalid("法规目录或日期已变化，请重新确认范围")),
            &mut |_, _| {
                called = true;
                Ok("{}".into())
            }
        )
        .is_err());
    assert!(!called);
    let generated = service.generate(&db, &session, &received, &settings(), &FollowupGenerateInput::Control { risk_id: 7 }, Some(&json!({"asOf": "2026-01-01", "files": []})), &mut |input| Ok(input.clone()), &mut |_settings, prompt| {
        let material: Value = serde_json::from_str(prompt.lines().last().unwrap()).unwrap();
        assert_eq!(material["sources"], json!([]));
        Ok(json!({"items": [{"hierarchy": "engineering", "controlLevel": "post", "content": "设置隔离设施", "responsibleRole": "作业岗位", "verification": "现场核实", "citations": []}]}).to_string())
    }).unwrap();
    service
        .adopt(&db, &session, &received, generated.items[0].id())
        .unwrap();
    let source: String = db.with_conn(|conn| {
        conn.query_row(
            "SELECT source_json FROM risk_followup_adoptions",
            [],
            |row| row.get(0),
        )
        .unwrap()
    });
    let source: Value = serde_json::from_str(&source).unwrap();
    assert_eq!(source["regulationScope"]["files"], json!([]));
    assert_eq!(source["risk"]["id"], 7);
    let _ = fs::remove_dir_all(root);
}

fn pdf_request<'a>(company: &'a str, session: &'a str) -> PdfRequest<'a> {
    PdfRequest {
        company_id: company,
        session_company_id: session,
        active_company: Some(ActiveCompany {
            id: "company-a",
            name: "测试企业甲 <研发>",
        }),
        now_ms: 1_700_000_000_000,
        cancel_reason: None,
    }
}

#[test]
fn risk_pdf_embeds_chinese_and_keeps_size_limits() {
    let (root, db) = open_db("pdf");
    seed_company(&db, "company-a", "测试企业甲");
    seed_company(&db, "company-b", "测试企业乙");
    seed_activity(&db, 1, "company-a", "设备巡检", "regular", "confirmed");
    seed_activity(&db, 2, "company-a", "紧急维修", "emergency", "confirmed");
    seed_activity(&db, 4, "company-a", "待辨识活动", "regular", "confirmed");
    seed_risk(
        &db,
        10,
        1,
        "company-a",
        "高温<img src=\"https://example.invalid\">",
        "energy",
        "灼伤",
        "lec",
        Some(0.0),
        Some(2.0),
        Some(4.0),
        Some(0.0),
        "blue",
        Some("旧规程 & <script>示例</script>"),
        None,
        None,
        None,
    );
    seed_risk(
        &db,
        20,
        2,
        "company-a",
        "带电部件",
        "energy",
        "触电",
        "matrix",
        None,
        None,
        None,
        None,
        "red",
        Some("[\"依据一\",\"依据二\"]"),
        Some("可能"),
        Some("严重"),
        Some("高"),
    );
    db.with_conn(|conn| {
        conn.execute("INSERT INTO dp_control_measures (id, risk_item_id, hierarchy, control_level, content, responsible_role) VALUES (100, 10, 'engineering', 'post', '设置隔离', '巡检员')", []).unwrap();
        conn.execute("INSERT INTO dp_inspection_items (id, risk_item_id, company_id, frequency, control_level, content, standard, method, responsible_role) VALUES (201, 20, 'company-a', 'monthly', 'team', '检查断电', '无电压', '实测', '电工')", []).unwrap();
    });
    let pdf = generate_risk_pdf(&db, pdf_request("company-a", "company-a")).unwrap();
    assert!(pdf.starts_with(b"%PDF-"));
    assert!(pdf
        .windows(b"NotoSansCJKsc-Regular".len())
        .any(|window| window == b"NotoSansCJKsc-Regular"));
    assert!(pdf
        .windows(b"/FontFile3".len())
        .any(|window| window == b"/FontFile3"));
    let text = extract_pdf_text(&pdf);
    assert!(text.contains("风险分级管控与隐患排查报告"), "{text}");
    assert!(text.contains("设备巡检"), "{text}");
    assert!(text.contains("LEC　L 0　E 2　C 4　D 0"), "{text}");
    assert!(
        text.contains("重大风险 1　较大风险 0　一般风险 0　低风险 1　未分级 0"),
        "{text}"
    );
    assert!(!text.contains("他企业"));
    assert!(generate_risk_pdf(
        &db,
        PdfRequest {
            company_id: "company-b",
            session_company_id: "company-a",
            active_company: None,
            now_ms: 1,
            cancel_reason: None
        }
    )
    .unwrap_err()
    .to_string()
    .contains("企业会话已改变"));
    assert_eq!(
        generate_risk_pdf(
            &db,
            PdfRequest {
                company_id: "company-b",
                session_company_id: "company-a",
                active_company: None,
                now_ms: 1,
                cancel_reason: Some("已取消导出")
            }
        )
        .unwrap_err()
        .to_string(),
        "已取消导出"
    );
    db.with_conn(|conn| {
        for index in 0..5001 {
            conn.execute("INSERT INTO dp_control_measures (risk_item_id, hierarchy, control_level, content) VALUES (10, 'engineering', 'post', '设置隔离')", []).unwrap();
            let _ = index;
        }
    });
    assert!(
        render_risk_report_text(&db, &pdf_request("company-a", "company-a"))
            .unwrap_err()
            .to_string()
            .contains("最多 5000 条")
    );
    db.with_conn(|conn| {
        conn.execute("DELETE FROM dp_control_measures WHERE id != 100", [])
            .unwrap()
    });
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE dp_risk_items SET legal_basis = ?1 WHERE id = 10",
            params!["x".repeat(4 * 1024 * 1024 + 1)],
        )
        .unwrap()
    });
    assert!(
        render_risk_report_text(&db, &pdf_request("company-a", "company-a"))
            .unwrap_err()
            .to_string()
            .contains("最多 4 MiB")
    );
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE dp_risk_items SET legal_basis = ?1 WHERE id = 10",
            params!["&".repeat(1024 * 1024)],
        )
        .unwrap()
    });
    assert!(
        render_risk_report_text(&db, &pdf_request("company-a", "company-a"))
            .unwrap_err()
            .to_string()
            .contains("最多 4 MiB")
    );
    let _ = fs::remove_dir_all(root);
}

#[test]
fn risk_excel_rows_keep_zero_lec_and_drop_other_companies() {
    let (root, db) = open_db("excel");
    seed_company(&db, "company-a", "测试企业甲");
    seed_company(&db, "company-b", "测试企业乙");
    seed_activity(&db, 1, "company-a", "设备巡检", "regular", "confirmed");
    seed_activity(&db, 2, "company-a", "紧急维修", "emergency", "confirmed");
    seed_activity(&db, 4, "company-a", "待辨识活动", "regular", "confirmed");
    seed_risk(
        &db,
        10,
        1,
        "company-a",
        "高温",
        "energy",
        "灼伤",
        "lec",
        Some(0.0),
        Some(2.0),
        Some(4.0),
        Some(0.0),
        "blue",
        Some("现场规程"),
        None,
        None,
        None,
    );
    seed_risk(
        &db,
        20,
        2,
        "company-a",
        "带电部件",
        "energy",
        "触电",
        "matrix",
        None,
        None,
        None,
        None,
        "red",
        None,
        Some("可能"),
        Some("严重"),
        Some("高"),
    );
    db.with_conn(|conn| {
        conn.execute("INSERT INTO dp_control_measures (id, risk_item_id, hierarchy, control_level, content, responsible_role) VALUES (100, 10, 'engineering', 'post', '设置隔离', '巡检员'), (101, 10, 'administrative', 'team', '张贴警示', '班长')", []).unwrap();
        conn.execute("INSERT INTO dp_inspection_items (id, risk_item_id, company_id, frequency, control_level, content, standard) VALUES (200, 10, 'company-a', 'daily', 'post', '检查隔离', '完整')", []).unwrap();
        conn.execute("INSERT INTO dp_inspection_items (id, risk_item_id, company_id, frequency, control_level, content, standard) VALUES (201, 20, 'company-a', 'monthly', 'team', '检查断电', '无电压')", []).unwrap();
    });
    let book = build_risk_workbook(
        &db,
        "company-a",
        "company-a",
        Some(&ActiveCompany {
            id: "company-a",
            name: "测试企业甲",
        }),
        "2026-12-21T00:00:00.000Z".into(),
    )
    .unwrap();
    assert_eq!(book.risk_sheet.len(), 3);
    assert!(matches!(book.risk_sheet[1][7], Cell::Number(value) if value == 0.0));
    assert!(matches!(&book.risk_sheet[1][11], Cell::Text(value) if value == "低风险"));
    assert!(matches!(&book.risk_sheet[1][13], Cell::Text(value) if value == "设置隔离\n张贴警示"));
    assert_eq!(book.inspection_sheet.len(), 3);
    assert!(build_risk_workbook(&db, "company-a", "company-b", None, "time".into()).is_err());
    let _ = fs::remove_dir_all(root);
}

#[test]
fn noncompliant_article_opens_a_remediation_ticket_with_source_kind_article() {
    let (root, db) = open_db("article-remediation");
    seed_company(&db, "c1", "企业");
    seed_article(
        &db,
        "article-noncompliant",
        "f",
        "第一条",
        "不合规条款",
        "未落实消防检查",
        "测试法规",
        Some(0),
        "non_compliant",
    );
    seed_article(
        &db,
        "article-compliant",
        "f",
        "第二条",
        "合规条款",
        "已落实消防检查",
        "测试法规",
        Some(1),
        "compliant",
    );
    let order = create_remediation(
        &db,
        "c1",
        remediation_input("req-article", "article-noncompliant"),
        10,
    )
    .unwrap();
    assert_eq!(order.source_kind, "article");
    assert_eq!(order.source_id, "article-noncompliant");
    assert_eq!(order.status, "open");
    let refused = create_remediation(
        &db,
        "c1",
        remediation_input("req-compliant", "article-compliant"),
        11,
    )
    .unwrap_err();
    assert!(refused.to_string().contains("未判为不合规"), "{refused}");
    let _ = fs::remove_dir_all(root);
}
