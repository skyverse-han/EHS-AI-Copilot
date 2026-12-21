use std::fs;
use std::time::{SystemTime, UNIX_EPOCH};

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

fn company(id: &str, name: &str) -> Company {
    Company {
        id: id.to_string(),
        name: name.to_string(),
        industry: "制造".to_string(),
        scale: "小型".to_string(),
        contact_person: "测试联系人".to_string(),
    }
}

fn profile(id: &str) -> Value {
    json!({
        "id": id, "name": "企业", "industry": "制造", "scale": "小型",
        "processDesc": "生产", "specialEquipment": [], "chemicals": [], "riskTags": []
    })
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
        (
            item.risk_level.as_str(),
            item.ai_adjusted,
            item.adjust_reason.as_deref()
        ),
        ("red", 1, Some("人工调整风险等级"))
    );
    assert_eq!(
        normalize_legal_basis(Some("《安全生产法》第四十二条")),
        vec!["《安全生产法》第四十二条".to_string()]
    );
    assert_eq!(
        normalize_legal_basis(Some("[\"依据一\",\"依据二\"]")),
        vec!["依据一".to_string(), "依据二".to_string()]
    );
    assert!(normalize_legal_basis(None).is_empty());
    assert!(normalize_legal_basis(Some("  ")).is_empty());
    assert!(normalize_legal_basis(Some("[]")).is_empty());
}

#[test]
fn profile_survives_company_name_reseed() {
    let root = temp_dir("profile");
    let db = RiskDb::new(&root);
    db.with_mut(|data| data.insert_company(company("c1", "企业")));
    let saved = parse_profile(&profile("c1")).unwrap();
    save_risk_company_profile(&db, "c1", saved).unwrap();
    seed_company_name(&db, "c1", "新名称").unwrap();
    let loaded = get_risk_company_profile(&db, "c1").unwrap();
    assert_eq!(loaded.process_desc, "生产");
    assert_eq!(loaded.name, "新名称");
    assert!(save_risk_company_profile(&db, "c1", parse_profile(&profile("c2")).unwrap()).is_err());
    let _ = fs::remove_dir_all(root);
}

#[test]
fn activities_are_company_scoped_and_can_be_confirmed() {
    let root = temp_dir("activities");
    let db = RiskDb::new(&root);
    db.with_mut(|data| {
        data.insert_company(company("c1", "企业"));
        data.insert_company(company("c2", "其他"));
    });
    let saved = db
        .with_mut(|data| {
            save_activities(
                data,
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
        })
        .unwrap();
    assert_eq!(saved[0].name, "吊装");
    assert!(db
        .with_mut(|data| save_activities(
            data,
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
        ))
        .is_err());
    db.with_mut(|data| confirm_activities(data, "c1")).unwrap();
    assert!(db
        .with(|data| list_activities(data, "c1"))
        .unwrap()
        .iter()
        .all(|activity| activity.status == "confirmed"));
    assert!(db
        .with_mut(|data| delete_activity(data, "c2", saved[0].id))
        .is_err());
    db.with_mut(|data| delete_activity(data, "c1", saved[0].id))
        .unwrap();
    assert!(db
        .with(|data| list_activities(data, "c1"))
        .unwrap()
        .is_empty());
    let _ = fs::remove_dir_all(root);
}

#[test]
fn remediation_state_machine_evidence_and_inspection_boundaries() {
    let root = temp_dir("remediation");
    let db = RiskDb::new(&root);
    db.with_mut(|data| {
        data.insert_company(company("c1", "企业"));
        data.insert_company(company("c2", "其他企业"));
        data.articles.push(Article {
            id: "a".into(),
            regulation_file_id: "f".into(),
            article_number: "第一条".into(),
            title: String::new(),
            content: "原文".into(),
            content_hash: String::new(),
            regulation_name: "测试法规".into(),
            is_compliant: Some(0),
            assessment_status: "non_compliant".into(),
        });
        data.note_activity_id(1);
        data.activities.push(Activity {
            id: 1,
            company_id: "c1".into(),
            name: "生产".into(),
            activity_type: "regular".into(),
            sort_order: 0,
            status: "confirmed".into(),
            source: "manual".into(),
            created_at: String::new(),
            updated_at: String::new(),
        });
        data.note_risk_id(1);
        data.risks.push(RiskItem {
            id: 1,
            activity_id: 1,
            company_id: "c1".into(),
            hazard_source: "火源".into(),
            hazard_category: "energy".into(),
            accident_type: "火灾".into(),
            eval_method: "lec".into(),
            lec_l: None,
            lec_e: None,
            lec_c: None,
            lec_d: None,
            matrix_likelihood: None,
            matrix_severity: None,
            matrix_level: None,
            risk_level: "red".into(),
            legal_basis: None,
            ai_adjusted: 0,
            adjust_reason: None,
        });
        data.note_inspection_id(1);
        data.inspections.push(InspectionItem {
            id: 1,
            risk_item_id: 1,
            company_id: "c1".into(),
            frequency: "daily".into(),
            control_level: "post".into(),
            content: "检查消防".into(),
            standard: "完好".into(),
            method: None,
            responsible_role: None,
        });
    });
    let input = parse_create_remediation(&json!({
        "requestId": "r1", "sourceKind": "article", "sourceId": "a", "title": "整改", "description": "问题",
        "responsiblePerson": "负责人", "deadline": "2026-12-31", "plan": "维修", "actor": "操作人"
    })).unwrap();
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
    let passed = db.with_mut(|data| record_inspection(data, "c1", parse_record_inspection(&json!({"inspectionItemId": 1, "result": "passed", "inspector": "检查员", "note": ""})).unwrap(), 20)).unwrap();
    let mut from_pass = input.clone();
    from_pass.request_id = "pass".into();
    from_pass.source_kind = "inspection".into();
    from_pass.source_id = passed.id.clone();
    assert!(create_remediation(&db, "c1", from_pass, 21).is_err());
    let issue = db.with_mut(|data| record_inspection(data, "c1", parse_record_inspection(&json!({"inspectionItemId": 1, "result": "issue", "inspector": "检查员", "note": "损坏"})).unwrap(), 22)).unwrap();
    db.with_mut(|data| data.inspections[0].content = "新模板".into());
    assert_eq!(
        db.with(|data| list_inspection_executions(data, "c1"))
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
    let inspection_order = create_remediation(&db, "c1", from_issue, 23).unwrap();
    assert!(inspection_order.source_snapshot.content.contains("损坏"));
    assert!(db.with_mut(|data| record_inspection(data, "c2", parse_record_inspection(&json!({"inspectionItemId": 1, "result": "passed", "inspector": "检查员", "note": ""})).unwrap(), 24)).is_err());

    let mut current = order;
    let act = |db: &RiskDb, current: &mut RemediationOrder, action: &str, note: &str| {
        let next = transition_remediation(
            db,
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
        *current = next;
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
    act(&db, &mut current, "start", "");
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
    assert!(transition_remediation(
        &db,
        "c1",
        TransitionRemediationInput {
            id: current.id.clone(),
            expected_revision: current.revision,
            action: "submit".into(),
            actor: "检查员".into(),
            note: "完成".into()
        },
        32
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
    assert!(transition_remediation(
        &db,
        "c1",
        TransitionRemediationInput {
            id: current.id.clone(),
            expected_revision: current.revision,
            action: "submit".into(),
            actor: "检查员".into(),
            note: "".into()
        },
        34
    )
    .is_err());
    act(&db, &mut current, "submit", "说明");
    assert!(
        remove_remediation_evidence(&db, "c1", &current.evidence[0].id, current.revision, 35)
            .is_err()
    );
    act(&db, &mut current, "return", "说明");
    act(&db, &mut current, "submit", "说明");
    act(&db, &mut current, "close", "说明");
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

    db.with_mut(|data| {
        for index in 0..1000 {
            data.orders.push(RemediationOrder {
                id: format!("closed-{index}"),
                company_id: "c1".into(),
                source_kind: "article".into(),
                source_id: "a".into(),
                source_snapshot: SourceSnapshot {
                    title: "t".into(),
                    content: "c".into(),
                },
                title: "整改".into(),
                description: "问题".into(),
                responsible_person: "负责人".into(),
                deadline: "2026-12-31".into(),
                plan: "维修".into(),
                status: "closed".into(),
                revision: 2,
                created_at: 10,
                updated_at: current.updated_at + index as i64 + 1,
                events: Vec::new(),
                evidence: Vec::new(),
            });
        }
    });
    let summaries = list_remediation_order_summaries(&db, "c1").unwrap();
    assert_eq!(summaries.len(), 1002);
    assert_eq!(summaries.last().unwrap().status, "open");
    let _ = fs::remove_dir_all(root);
}

#[test]
fn evidence_tamper_and_failed_event_roll_back() {
    let root = temp_dir("evidence");
    let db = RiskDb::new(&root);
    db.with_mut(|data| {
        data.insert_company(company("c1", "企业"));
        data.articles.push(Article {
            id: "a".into(),
            regulation_file_id: "f".into(),
            article_number: "第一条".into(),
            title: "标题".into(),
            content: "原文".into(),
            content_hash: String::new(),
            regulation_name: "测试法规".into(),
            is_compliant: Some(0),
            assessment_status: "non_compliant".into(),
        });
    });
    let input = parse_create_remediation(&json!({
        "requestId": "r1", "sourceKind": "article", "sourceId": "a", "title": "整改", "description": "问题",
        "responsiblePerson": "负责人", "deadline": "2026-12-31", "plan": "维修", "actor": "操作人"
    })).unwrap();
    let mut order = create_remediation(&db, "c1", input, 1).unwrap();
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

    assert!(create_remediation(&db, "c1", parse_create_remediation(&json!({
        "requestId": "other", "sourceKind": "article", "sourceId": "missing", "title": "整改", "description": "问题",
        "responsiblePerson": "负责人", "deadline": "2026-12-31", "plan": "维修", "actor": "操作人"
    })).unwrap(), 5).is_err());
    db.with_mut(|data| {
        data.articles.push(Article {
            id: "b".into(),
            regulation_file_id: "f".into(),
            article_number: "第二条".into(),
            title: "标题".into(),
            content: "另一条".into(),
            content_hash: String::new(),
            regulation_name: "测试法规".into(),
            is_compliant: Some(0),
            assessment_status: "non_compliant".into(),
        })
    });
    let mut another = create_remediation(&db, "c1", parse_create_remediation(&json!({
        "requestId": "r9", "sourceKind": "article", "sourceId": "b", "title": "另一张", "description": "问题",
        "responsiblePerson": "负责人", "deadline": "2026-12-31", "plan": "维修", "actor": "操作人"
    })).unwrap(), 6).unwrap();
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
    assert!(read_remediation_evidence(&db, "c1", &evidence_id).is_err());
    assert!(evidence_removed_at(&db, &evidence_id).unwrap() > 0);
    db.fail_next_event.set(true);
    let revision = another.revision;
    let events = another.events.len();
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
    assert_eq!(after.events.len(), events);
    let _ = fs::remove_dir_all(root);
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

fn seed_candidate_db(db: &RiskDb) {
    db.with_mut(|data| {
        data.insert_company(Company {
            id: "test-company".into(),
            name: "测试公司私有名称".into(),
            industry: String::new(),
            scale: String::new(),
            contact_person: "测试联系人".into(),
        });
        data.insert_company(company("other", "其他测试企业"));
        for (id, company_id, name, status) in [
            (1, "test-company", "车间焊接", "confirmed"),
            (2, "test-company", "草稿焊接", "draft"),
            (3, "other", "其他公司焊接", "confirmed"),
            (4, "test-company", "无匹配项目", "confirmed"),
        ] {
            data.note_activity_id(id);
            data.activities.push(Activity {
                id,
                company_id: company_id.into(),
                name: name.into(),
                activity_type: "regular".into(),
                sort_order: 0,
                status: status.into(),
                source: "manual".into(),
                created_at: String::new(),
                updated_at: String::new(),
            });
        }
        data.articles.push(Article {
            id: "private-article-id".into(),
            regulation_file_id: "private-reg-id".into(),
            article_number: "第一条".into(),
            title: String::new(),
            content: "焊接现场应采取火花飞溅防护。".into(),
            content_hash: String::new(),
            regulation_name: "安全法规".into(),
            is_compliant: None,
            assessment_status: String::new(),
        });
        data.articles.push(Article {
            id: "unrelated".into(),
            regulation_file_id: "private-reg-id".into(),
            article_number: "第二条".into(),
            title: String::new(),
            content: "不相关的满载电梯检验。".into(),
            content_hash: String::new(),
            regulation_name: "安全法规".into(),
            is_compliant: None,
            assessment_status: String::new(),
        });
    });
}

#[test]
fn risk_candidates_keep_citations_cache_and_reject_empty_adoption() {
    let root = temp_dir("candidates");
    let db = RiskDb::new(&root);
    seed_candidate_db(&db);
    let session = SessionState::new("test-company", 1);
    let received = session.current();
    let mut service = RiskCandidateService::new(Clock::new(1_000));
    let mut calls = 0;
    let generated = service.generate(&db, &session, &received, &settings(), 1, None, &mut |_| unreachable!(), &mut |_settings, prompt| {
        calls += 1;
        let material: Value = serde_json::from_str(prompt.lines().last().unwrap()).unwrap();
        assert_eq!(material, json!({"activityName": "车间焊接", "activityType": "regular", "sources": [{"alias": "R1", "excerpt": "焊接现场应采取火花飞溅防护。"}]}));
        for secret in ["测试公司私有名称", "测试联系人", "private-article-id", "不相关", "isolated-loopback-key"] {
            assert!(!prompt.contains(secret), "{secret}");
        }
        Ok(proposal(json!(["R1"])))
    }).unwrap();
    assert_eq!(calls, 1);
    assert_eq!(
        generated.items[0].citations[0].article_id,
        "private-article-id"
    );
    assert_eq!(
        db.with(|data| (data.risks.len(), data.adoptions.len())),
        (0, 0)
    );
    let candidate_id = generated.items[0].id.clone();
    assert!(
        parse_adoption(&json!({"candidateId": candidate_id, "l": "2", "e": 4, "c": 20})).is_err()
    );
    assert!(service
        .adopt(
            &db,
            &session,
            &received,
            parse_adoption(&json!({"candidateId": candidate_id, "l": 2, "e": 0, "c": 20}))
                .unwrap_or(AdoptRiskCandidateInput {
                    candidate_id: candidate_id.clone(),
                    l: 2.0,
                    e: 0.0,
                    c: 20.0
                })
        )
        .is_err());
    let adopted = service
        .adopt(
            &db,
            &session,
            &received,
            parse_adoption(&json!({"candidateId": candidate_id, "l": 2, "e": 4, "c": 20})).unwrap(),
        )
        .unwrap();
    assert_eq!(
        (
            adopted.risk_id,
            adopted.activity_id,
            adopted.lec_d,
            adopted.risk_level.as_str()
        ),
        (1, 1, 160.0, "orange")
    );
    let (legal, adjusted) = db.with(|data| {
        (
            data.risks[0].legal_basis.clone().unwrap(),
            data.risks[0].ai_adjusted,
        )
    });
    assert_eq!(legal, "[\"安全法规 第一条\"]");
    assert_eq!(adjusted, 0);
    let mut restarted = RiskCandidateService::new(service.clock.clone());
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
    let audit = db.with(|data| data.adoptions[0].clone());
    assert_eq!(audit.model, "test-model");
    assert_eq!(audit.prompt_version, "risk-candidates-v1");
    assert!(!audit.suggestion_json.contains("isolated-loopback-key"));
    let citations: Value = serde_json::from_str(&audit.citations_json).unwrap();
    assert_eq!(citations[0]["hash"].as_str().unwrap().len(), 64);
    assert!(service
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
    db.with_mut(|data| data.risks.clear());
    assert!(restarted
        .adopt(
            &db,
            &session,
            &received,
            AdoptRiskCandidateInput {
                candidate_id: candidate_id.clone(),
                l: 2.0,
                e: 4.0,
                c: 20.0
            }
        )
        .unwrap_err()
        .to_string()
        .contains("已删除"));

    let mut disabled = settings();
    disabled.api_enabled = false;
    let mut transport_calls = 0;
    assert!(service
        .generate(
            &db,
            &session,
            &received,
            &disabled,
            2,
            None,
            &mut |_| unreachable!(),
            &mut |_, _| {
                transport_calls += 1;
                Ok(proposal(json!(["R1"])))
            }
        )
        .unwrap_err()
        .to_string()
        .contains("确认"));
    assert!(service
        .generate(
            &db,
            &session,
            &received,
            &settings(),
            2,
            None,
            &mut |_| unreachable!(),
            &mut |_, _| {
                transport_calls += 1;
                Ok(String::new())
            }
        )
        .unwrap_err()
        .to_string()
        .contains("确认"));
    assert_eq!(transport_calls, 0);
    assert!(service.generate(&db, &session, &received, &settings(), 1, None, &mut |_| unreachable!(), &mut |_, _| Ok(json!({"items": [{"hazardSource": "高温金属飞溅", "hazardCategory": "energy", "accidentType": "灼烫", "verification": "核实", "citations": ["R1"], "lecD": 800}]}).to_string())).unwrap_err().to_string().contains("字段无效"));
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
    let root = temp_dir("adopt");
    let db = RiskDb::new(&root);
    seed_candidate_db(&db);
    let session = SessionState::new("test-company", 3);
    let received = session.current();
    let clock = Clock::new(5_000);
    let mut service = RiskCandidateService::new(clock.clone());
    let next = |service: &mut RiskCandidateService,
                db: &RiskDb,
                session: &SessionState,
                received: &CompanySession| {
        let generated = service
            .generate(
                db,
                session,
                received,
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
    let changed = next(&mut service, &db, &session, &received);
    db.with_mut(|data| data.activities[0].activity_type = "unusual".into());
    assert!(service
        .adopt(&db, &session, &received, changed)
        .unwrap_err()
        .to_string()
        .contains("活动已变更"));
    db.with_mut(|data| data.activities[0].activity_type = "regular".into());
    let stale = next(&mut service, &db, &session, &received);
    db.with_mut(|data| data.articles[0].content.push_str("经修订"));
    assert!(service
        .adopt(&db, &session, &received, stale)
        .unwrap_err()
        .to_string()
        .contains("条款已变更"));
    db.with_mut(|data| data.articles[0].content = "焊接现场应采取火花飞溅防护。".into());
    let expired = next(&mut service, &db, &session, &received);
    clock.set(5_000 + 15 * 60_000 + 1);
    assert!(service
        .adopt(&db, &session, &received, expired)
        .unwrap_err()
        .to_string()
        .contains("已过期"));
    clock.set(5_000);
    let other = next(&mut service, &db, &session, &received);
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
    let input = AdoptRiskCandidateInput {
        candidate_id: generated.items[0].id.clone(),
        l: 1.0,
        e: 1.0,
        c: 20.0,
    };
    assert!(service
        .adopt(
            &db,
            &session,
            &current,
            AdoptRiskCandidateInput {
                candidate_id: input.candidate_id.clone(),
                l: 1.0,
                e: 1.0,
                c: 20.0
            }
        )
        .unwrap_err()
        .to_string()
        .contains("audit insert failed"));
    assert_eq!(
        db.with(|data| (data.risks.len(), data.adoptions.len())),
        (0, 0)
    );
    let adopted = service.adopt(&db, &session, &current, input).unwrap();
    assert_eq!((adopted.lec_d, adopted.risk_level.as_str()), (20.0, "blue"));
    assert_eq!(
        db.with(|data| (data.risks.len(), data.adoptions.len())),
        (1, 1)
    );

    let mut late = String::new();
    let outcome = service.generate(
        &db,
        &session,
        &current,
        &settings(),
        1,
        None,
        &mut |_| unreachable!(),
        &mut |_, _| {
            db.with_mut(|data| data.activities[0].name = "重新确认的焊接".into());
            late = proposal(json!(["R1"]));
            Ok(late.clone())
        },
    );
    assert!(outcome.unwrap_err().to_string().contains("已变更"));
    db.with_mut(|data| data.activities[0].name = "车间焊接".into());
    session.aborted.set(true);
    assert!(service
        .generate(
            &db,
            &session,
            &current,
            &settings(),
            1,
            None,
            &mut |_| unreachable!(),
            &mut |_, _| Ok(proposal(json!(["R1"])))
        )
        .unwrap_err()
        .to_string()
        .contains("企业会话已变更"));
    session.aborted.set(false);
    let _ = fs::remove_dir_all(root);
}

#[test]
fn followup_keeps_scope_and_empty_citation_search() {
    let root = temp_dir("followup");
    let db = RiskDb::new(&root);
    seed_candidate_db(&db);
    db.with_mut(|data| {
        data.risks.push(RiskItem {
            id: 7,
            activity_id: 1,
            company_id: "test-company".into(),
            hazard_source: "飞溅".into(),
            hazard_category: "energy".into(),
            accident_type: "灼烫".into(),
            eval_method: "lec".into(),
            lec_l: Some(1.0),
            lec_e: Some(1.0),
            lec_c: Some(1.0),
            lec_d: Some(1.0),
            matrix_likelihood: None,
            matrix_severity: None,
            matrix_level: None,
            risk_level: "blue".into(),
            legal_basis: None,
            ai_adjusted: 0,
            adjust_reason: None,
        });
        data.note_risk_id(7);
    });
    let session = SessionState::new("test-company", 1);
    let received = session.current();
    let scope = json!({"asOf": "2026-01-01", "files": [], "reason": "核实"});
    let mut service = RiskFollowupService::default();
    let mut called = false;
    let generated = service.generate(
        &db,
        &session,
        &received,
        &settings(),
        &FollowupGenerateInput::Control { risk_id: 7 },
        Some(&scope),
        &mut |_input| Err(AppError::invalid("法规目录或日期已变化，请重新确认范围")),
        &mut |_, _| {
            called = true;
            Ok("{}".into())
        },
    );
    assert!(generated.is_err());
    assert!(!called);
    let generated = service.generate(&db, &session, &received, &settings(), &FollowupGenerateInput::Control { risk_id: 7 }, Some(&json!({"asOf": "2026-01-01", "files": []})), &mut |input| Ok(input.clone()), &mut |_settings, prompt| {
        let material: Value = serde_json::from_str(prompt.lines().last().unwrap()).unwrap();
        assert_eq!(material["sources"], json!([]));
        Ok(json!({"items": [{"hierarchy": "engineering", "controlLevel": "post", "content": "设置隔离设施", "responsibleRole": "作业岗位", "verification": "现场核实", "citations": []}]}).to_string())
    }).unwrap();
    assert!(generated.items[0].id().len() > 10);
    let adopted = service
        .adopt(&db, &session, &received, generated.items[0].id())
        .unwrap();
    assert_eq!(adopted.kind, "control");
    let source: Value =
        db.with(|data| serde_json::from_str(&data.followups[0].source_json).unwrap());
    assert_eq!(source["regulationScope"]["files"], json!([]));
    assert_eq!(source["risk"]["id"], 7);
    let _ = fs::remove_dir_all(root);
}

fn seed_export(db: &RiskDb) {
    db.with_mut(|data| {
        data.insert_company(company("company-a", "测试企业甲"));
        data.insert_company(company("company-b", "测试企业乙"));
        for (id, company_id, name, kind) in [
            (1, "company-a", "设备巡检", "regular"),
            (2, "company-a", "紧急维修", "emergency"),
            (3, "company-b", "他企业活动", "regular"),
            (4, "company-a", "待辨识活动", "regular"),
        ] {
            data.note_activity_id(id);
            data.activities.push(Activity {
                id,
                company_id: company_id.into(),
                name: name.into(),
                activity_type: kind.into(),
                sort_order: 0,
                status: "confirmed".into(),
                source: "manual".into(),
                created_at: String::new(),
                updated_at: String::new(),
            });
        }
        let risks = [
            (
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
                Some("旧规程 & <script>示例</script>".to_string()),
                None,
                None,
                None,
            ),
            (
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
                Some("[\"依据一\",\"依据二\"]".to_string()),
                Some("可能".to_string()),
                Some("严重".to_string()),
                Some("高".to_string()),
            ),
            (
                30,
                3,
                "company-b",
                "他企业风险",
                "material",
                "中毒",
                "lec",
                Some(1.0),
                Some(2.0),
                Some(3.0),
                Some(6.0),
                "orange",
                None,
                None,
                None,
                None,
            ),
            (
                40,
                3,
                "company-a",
                "跨企业关联风险",
                "energy",
                "灼伤",
                "lec",
                Some(1.0),
                Some(2.0),
                Some(3.0),
                Some(6.0),
                "yellow",
                None,
                None,
                None,
                None,
            ),
        ];
        for risk in risks {
            data.note_risk_id(risk.0);
            data.risks.push(RiskItem {
                id: risk.0,
                activity_id: risk.1,
                company_id: risk.2.into(),
                hazard_source: risk.3.into(),
                hazard_category: risk.4.into(),
                accident_type: risk.5.into(),
                eval_method: risk.6.into(),
                lec_l: risk.7,
                lec_e: risk.8,
                lec_c: risk.9,
                lec_d: risk.10,
                risk_level: risk.11.into(),
                legal_basis: risk.12,
                matrix_likelihood: risk.13,
                matrix_severity: risk.14,
                matrix_level: risk.15,
                ai_adjusted: 0,
                adjust_reason: None,
            });
        }
        for (id, risk_id, hierarchy, level, content, role) in [
            (100, 10, "engineering", "post", "设置隔离", Some("巡检员")),
            (101, 10, "administrative", "team", "张贴警示", Some("班长")),
            (
                102,
                30,
                "engineering",
                "post",
                "他企业措施",
                Some("他企业岗位"),
            ),
        ] {
            data.note_control_id(id);
            data.controls.push(ControlMeasure {
                id,
                risk_item_id: risk_id,
                hierarchy: hierarchy.into(),
                control_level: level.into(),
                content: content.into(),
                responsible_role: role.map(str::to_string),
            });
        }
        for (id, risk_id, company_id, frequency, level, content, role) in [
            (
                200,
                10,
                "company-a",
                "daily",
                "post",
                "检查隔离",
                Some("巡检员"),
            ),
            (
                201,
                20,
                "company-a",
                "monthly",
                "team",
                "检查断电",
                Some("电工"),
            ),
            (202, 30, "company-b", "weekly", "post", "他企业排查项", None),
            (
                203,
                30,
                "company-a",
                "daily",
                "post",
                "跨企业关联排查项",
                None,
            ),
        ] {
            data.note_inspection_id(id);
            data.inspections.push(InspectionItem {
                id,
                risk_item_id: risk_id,
                company_id: company_id.into(),
                frequency: frequency.into(),
                control_level: level.into(),
                content: content.into(),
                standard: "完整".into(),
                method: Some("目视".into()),
                responsible_role: role.map(str::to_string),
            });
        }
    });
}

#[test]
fn risk_pdf_fields_limits_and_company_fence() {
    let root = temp_dir("pdf");
    let db = RiskDb::new(&root);
    seed_export(&db);
    let data_view = db.with(|data| data.clone());
    let request = PdfRequest {
        company_id: "company-a",
        session_company_id: "company-a",
        active_company: Some(ActiveCompany {
            id: "company-a",
            name: "测试企业甲 <研发>",
        }),
        now_ms: 1_700_000_000_000,
        cancel_reason: None,
    };
    let pdf = generate_risk_pdf(&data_view, request).unwrap();
    assert!(pdf.starts_with(b"%PDF-"));
    assert!(pdf.windows(5).any(|window| window == b"%%EOF"));
    let text = String::from_utf8_lossy(&pdf);
    assert!(text.contains("测试企业甲 <研发>"));
    assert!(text.contains("作业活动 3"));
    assert!(text.contains("风险 2"));
    assert!(text.contains("管控措施 2"));
    assert!(text.contains("排查项 2"));
    assert!(text.contains("重大风险 1　较大风险 0　一般风险 0　低风险 1　未分级 0"));
    assert!(text.contains("LEC　L 0　E 2　C 4　D 0"));
    assert!(text.contains("旧规程 & <script>示例</script>"));
    assert!(text.contains("依据一") && text.contains("依据二"));
    assert!(text.contains("风险 ID 20 · 活动 ID 2"));
    assert!(text.contains("矩阵严重性 严重"));
    assert!(text.contains("措施 ID 100"));
    assert!(text.contains("责任岗位 巡检员"));
    assert!(text.contains("排查项 ID 201"));
    assert!(text.contains("责任岗位 电工"));
    assert!(!text.contains("他企业") && !text.contains("跨企业"));
    let wrong = PdfRequest {
        company_id: "company-b",
        session_company_id: "company-a",
        active_company: None,
        now_ms: 1,
        cancel_reason: None,
    };
    assert!(generate_risk_pdf(&data_view, wrong)
        .unwrap_err()
        .to_string()
        .contains("企业会话已改变"));
    let cancelled = PdfRequest {
        company_id: "company-b",
        session_company_id: "company-a",
        active_company: None,
        now_ms: 1,
        cancel_reason: Some("已取消导出"),
    };
    assert_eq!(
        generate_risk_pdf(&data_view, cancelled)
            .unwrap_err()
            .to_string(),
        "已取消导出"
    );

    let mut heavy = data_view.clone();
    for index in 0..5001 {
        heavy.note_control_id(10_000 + index);
        heavy.controls.push(ControlMeasure {
            id: 10_000 + index,
            risk_item_id: 10,
            hierarchy: "engineering".into(),
            control_level: "post".into(),
            content: "设置隔离".into(),
            responsible_role: None,
        });
    }
    assert!(render_risk_report_text(
        &heavy,
        &PdfRequest {
            company_id: "company-a",
            session_company_id: "company-a",
            active_company: None,
            now_ms: 1,
            cancel_reason: None
        }
    )
    .unwrap_err()
    .to_string()
    .contains("最多 5000 条"));
    heavy.controls.retain(|control| control.id < 10_000);
    heavy
        .risks
        .iter_mut()
        .find(|risk| risk.id == 10)
        .unwrap()
        .legal_basis = Some("x".repeat(4 * 1024 * 1024 + 1));
    assert!(render_risk_report_text(
        &heavy,
        &PdfRequest {
            company_id: "company-a",
            session_company_id: "company-a",
            active_company: None,
            now_ms: 1,
            cancel_reason: None
        }
    )
    .unwrap_err()
    .to_string()
    .contains("最多 4 MiB"));
    heavy
        .risks
        .iter_mut()
        .find(|risk| risk.id == 10)
        .unwrap()
        .legal_basis = Some("&".repeat(1024 * 1024));
    assert!(render_risk_report_text(
        &heavy,
        &PdfRequest {
            company_id: "company-a",
            session_company_id: "company-a",
            active_company: None,
            now_ms: 1,
            cancel_reason: None
        }
    )
    .unwrap_err()
    .to_string()
    .contains("最多 4 MiB"));
    heavy
        .risks
        .iter_mut()
        .find(|risk| risk.id == 10)
        .unwrap()
        .legal_basis = Some("x".repeat(2 * 1024 * 1024));
    let big = generate_risk_pdf(
        &heavy,
        PdfRequest {
            company_id: "company-a",
            session_company_id: "company-a",
            active_company: None,
            now_ms: 1,
            cancel_reason: None,
        },
    )
    .unwrap();
    assert!(big.len() > 2 * 1024 * 1024);
    assert!(big.starts_with(b"%PDF-"));
    let _ = fs::remove_dir_all(root);
}

#[test]
fn risk_excel_rows_keep_zero_lec_and_drop_other_companies() {
    let root = temp_dir("excel");
    let db = RiskDb::new(&root);
    seed_export(&db);
    db.with_mut(|data| {
        data.risks
            .iter_mut()
            .find(|risk| risk.id == 10)
            .unwrap()
            .hazard_source = "高温".into()
    });
    db.with_mut(|data| {
        data.risks
            .iter_mut()
            .find(|risk| risk.id == 10)
            .unwrap()
            .legal_basis = Some("现场规程".into())
    });
    let book = db
        .with(|data| {
            build_risk_workbook(
                data,
                "company-a",
                "company-a",
                Some(&ActiveCompany {
                    id: "company-a",
                    name: "测试企业甲",
                }),
                "2026-12-21T00:00:00.000Z".into(),
            )
        })
        .unwrap();
    assert_eq!(book.risk_sheet.len(), 3);
    assert!(matches!(book.risk_sheet[1][7], Cell::Number(value) if value == 0.0));
    assert!(matches!(&book.risk_sheet[1][11], Cell::Text(value) if value == "低风险"));
    assert!(matches!(&book.risk_sheet[1][13], Cell::Text(value) if value == "设置隔离\n张贴警示"));
    assert!(matches!(&book.risk_sheet[2][11], Cell::Text(value) if value == "重大风险"));
    assert!(matches!(&book.risk_sheet[2][7], Cell::Empty));
    assert_eq!(book.inspection_sheet.len(), 3);
    let summary = book
        .risk_summary
        .iter()
        .find(|(key, _)| key == "活动数量")
        .unwrap();
    assert!(matches!(summary.1, Cell::Int(3)));
    assert!(build_risk_workbook(
        &db.with(|data| data.clone()),
        "company-a",
        "company-b",
        None,
        "time".into()
    )
    .is_err());
    let _ = fs::remove_dir_all(root);
}
