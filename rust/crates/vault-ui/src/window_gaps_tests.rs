use std::fs;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, Once};
use std::time::Duration;

use async_trait::async_trait;
use vault_ai::{
    ApiProviderId, AppSettings, AuthMethod, HttpRequest, HttpResponse, HttpTransport, TransportError,
};
use crate::drive_frame;
use crate::drive_frame_texts;
use crate::model::ShellModel;
use crate::risk_desk::RiskStep;
use crate::{ManualJudgment, Screen};

fn enable_test_mode() {
    static ONCE: Once = Once::new();
    ONCE.call_once(|| std::env::set_var("COMPLIANCE_VAULT_TEST_MODE", "1"));
}

fn sandbox() -> PathBuf {
    enable_test_mode();
    let path = std::env::temp_dir().join(format!(
        "cv-window-gaps-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    fs::create_dir_all(&path).unwrap();
    path
}

fn company(shell: &mut ShellModel, root: &std::path::Path, name: &str) {
    shell.form.name = name.into();
    shell.form.industry = "制造业".into();
    shell.form.base_path = root.join("companies").to_string_lossy().into_owned();
    shell.submit_create().unwrap();
}

struct ScriptedTransport {
    replies: Mutex<Vec<String>>,
    prompts: Mutex<Vec<String>>,
}

impl ScriptedTransport {
    fn new(replies: Vec<String>) -> Self {
        Self {
            replies: Mutex::new(replies),
            prompts: Mutex::new(Vec::new()),
        }
    }
}

#[async_trait]
impl HttpTransport for ScriptedTransport {
    async fn post(&self, request: HttpRequest) -> Result<HttpResponse, TransportError> {
        self.prompts.lock().unwrap().push(request.body.clone());
        let mut replies = self.replies.lock().unwrap();
        let text = if replies.is_empty() {
            String::new()
        } else {
            replies.remove(0)
        };
        let body = serde_json::json!({ "content": [{ "text": text }] }).to_string();
        let _ = Duration::from_secs(0);
        Ok(HttpResponse {
            status: 200,
            status_text: "OK".into(),
            body,
        })
    }
}

fn enable_model(shell: &mut ShellModel, replies: Vec<String>) -> Arc<ScriptedTransport> {
    shell.use_memory_secrets(true);
    let transport = Arc::new(ScriptedTransport::new(replies));
    shell.set_ping_transport(transport.clone());
    shell.open_settings();
    shell.settings.draft = AppSettings {
        api_provider: ApiProviderId::Anthropic,
        api_auth_method: AuthMethod::ApiKey,
        api_key: "sk-window-gaps".into(),
        api_enabled: true,
        ..AppSettings::default()
    };
    shell.save_settings_from_draft().unwrap();
    shell.close_settings();
    transport
}

#[test]
fn company_switch_delete_and_data_path_work_after_entering() {
    let root = sandbox();
    let mut shell = ShellModel::boot(&root).unwrap();
    company(&mut shell, &root, "甲企业");
    let first = shell.active_company().unwrap();
    shell.create_regulation("甲企业法规", None).unwrap();
    shell.show_create_form();
    company(&mut shell, &root, "乙企业");
    let second = shell.active_company().unwrap();
    assert_ne!(first.data_path, second.data_path);
    assert_eq!(shell.screen(), Screen::Ready);
    shell.create_regulation("乙企业法规", None).unwrap();
    assert!(shell.regulations().iter().any(|file| file.name == "乙企业法规"));

    shell.switch_active_company(&first.id).unwrap();
    assert_eq!(shell.active_company().unwrap().id, first.id);
    assert!(shell.regulations().iter().any(|file| file.name == "甲企业法规"));
    assert!(!shell.regulations().iter().any(|file| file.name == "乙企业法规"));

    let moved = root.join("moved-a");
    fs::create_dir_all(&moved).unwrap();
    let updated = shell
        .change_active_data_path(&moved.to_string_lossy())
        .unwrap();
    assert!(updated.data_path.contains("moved-a") || updated.base_path.contains("moved-a"));
    let again = ShellModel::boot(&root).unwrap();
    assert!(again
        .active_company()
        .unwrap()
        .data_path
        .contains("moved-a")
        || again.active_company().unwrap().base_path.contains("moved-a"));

    let mut shell = ShellModel::boot(&root).unwrap();
    shell.delete_listed_company(&second.id).unwrap();
    assert!(shell
        .listed_companies()
        .iter()
        .all(|company| company.id != second.id));
    let _ = fs::remove_dir_all(root);
}

#[test]
fn language_switch_falls_back_to_chinese_source() {
    let root = sandbox();
    let mut shell = ShellModel::boot(&root).unwrap();
    company(&mut shell, &root, "语言企业");
    assert_eq!(shell.tr("法规合规"), "法规合规");
    shell.set_locale(crate::Locale::En);
    assert_eq!(shell.tr("法规合规"), "Regulatory compliance");
    assert_eq!(
        shell.tr("这是一条没有英文对照的源串"),
        "这是一条没有英文对照的源串"
    );
    drive_frame(&mut shell, 1280.0, 800.0);
    let _ = fs::remove_dir_all(root);
}

#[test]
fn regulation_metadata_batch_delete_article_edit_and_evidence() {
    let root = sandbox();
    let mut shell = ShellModel::boot(&root).unwrap();
    company(&mut shell, &root, "法规窗口企业");
    let first = shell.create_regulation("旧名称", None).unwrap();
    let second = shell.create_regulation("待删法规", None).unwrap();
    shell.select_file(&first).unwrap();
    shell.open_regulation_metadata().unwrap();
    shell.desk.edit_name = "新名称".into();
    shell.desk.edit_org = "应急管理部".into();
    shell.save_regulation_metadata().unwrap();
    assert!(shell.regulations().iter().any(|file| file.name == "新名称"));

    let article = shell.create_article("第一条", "原始条文").unwrap();
    shell.select_article(&article).unwrap();
    shell.desk.article_edit = "改过的条文".into();
    shell.save_selected_article_text().unwrap();
    shell.desk.note_edit = "现场备注".into();
    shell.save_selected_article_note().unwrap();
    shell.toggle_article_selection(&article);
    assert_eq!(
        shell.batch_judge_selected(ManualJudgment::Compliant).unwrap(),
        1
    );

    let evidence = root.join("现场照片.txt");
    fs::write(&evidence, "证据内容").unwrap();
    shell.select_article(&article).unwrap();
    shell.add_selected_article_evidence(&evidence).unwrap();
    assert_eq!(shell.desk.evidence.len(), 1);
    assert!(!shell.desk.evidence[0].sha256.is_empty());

    shell.toggle_file_selection(&second);
    assert_eq!(shell.delete_selected_regulations().unwrap(), 1);
    assert!(shell.regulations().iter().all(|file| file.id != second));
    let _ = fs::remove_dir_all(root);
}

#[test]
fn risk_steps_and_candidates_use_configured_http() {
    let root = sandbox();
    let mut shell = ShellModel::boot(&root).unwrap();
    company(&mut shell, &root, "风险模型企业");
    shell.create_regulation("吊装安全规程", None).unwrap();
    shell
        .create_article("第一条", "吊装作业应当设置警戒区域并检查吊索。")
        .unwrap();
    let transport = enable_model(
        &mut shell,
        vec![
            r#"["吊装风险","高处坠落"]"#.into(),
            r#"[{"name":"吊装","activityType":"regular"}]"#.into(),
            r#"[{"hazardSource":"吊装坠落","hazardCategory":"energy","accidentType":"物体打击","lecL":1,"lecE":1,"lecC":1}]"#.into(),
            r#"[{"hierarchy":"engineering","controlLevel":"workshop","content":"设置吊装警戒区","responsibleRole":"现场监护"}]"#.into(),
            r#"[{"frequency":"daily","controlLevel":"post","content":"检查吊索","standard":"无断丝"}]"#.into(),
            serde_json::json!({
                "items": [{
                    "hazardSource": "吊装坠落",
                    "hazardCategory": "energy",
                    "accidentType": "物体打击",
                    "verification": "核实现场警戒和吊索",
                    "citations": ["R1"]
                }]
            })
            .to_string(),
            serde_json::json!({
                "items": [{
                    "hazardSource": "吊装坠落",
                    "hazardCategory": "energy",
                    "accidentType": "物体打击",
                    "verification": "核实现场警戒和吊索",
                    "citations": []
                }]
            })
            .to_string(),
        ],
    );
    shell.open_risk_module();
    shell.ensure_risk_loaded();
    shell.risk.scale = "小型".into();
    shell.risk.process_desc = "车间吊装".into();
    shell
        .generate_risk_step_from_model(RiskStep::Profile)
        .unwrap();
    assert!(shell.risk.tags.contains("吊装"));
    shell
        .generate_risk_step_from_model(RiskStep::Activities)
        .unwrap();
    assert!(shell.risk.activities.iter().any(|item| item.name == "吊装"));
    shell.confirm_risk_activities().unwrap();
    let activity_id = shell.risk.activities[0].id;
    shell.select_activity(activity_id);
    shell
        .generate_risk_step_from_model(RiskStep::Evaluation)
        .unwrap();
    assert!(!shell.risk.risks.is_empty());
    let risk_id = shell.risk.risks[0].id;
    shell.select_risk(risk_id);
    shell
        .generate_risk_step_from_model(RiskStep::Controls)
        .unwrap();
    assert!(shell
        .risk
        .controls
        .iter()
        .any(|item| item.content == "设置吊装警戒区"));
    shell
        .generate_risk_step_from_model(RiskStep::Inspections)
        .unwrap();
    assert!(shell
        .risk
        .inspections
        .iter()
        .any(|item| item.content == "检查吊索"));

    shell.risk.model_reply.clear();
    assert_eq!(shell.generate_shown_candidates().unwrap(), 1);
    assert!(shell.risk.candidates_shown[0].citations[0].starts_with("R1 "));
    shell.risk.adopt_l = "1".into();
    shell.risk.adopt_e = "1".into();
    shell.risk.adopt_c = "1".into();
    shell.adopt_selected_candidate().unwrap();

    shell.risk.model_reply.clear();
    assert_eq!(shell.generate_shown_candidates().unwrap(), 1);
    assert!(shell.risk.candidates_shown[0].citations.is_empty());
    let rejected = shell.adopt_selected_candidate().unwrap_err();
    assert!(rejected.message.contains("无法规引用"));
    assert!(!transport.prompts.lock().unwrap().is_empty());
    let _ = fs::remove_dir_all(root);
}

#[test]
fn training_stage1_outline_and_quiz_use_configured_http() {
    let root = sandbox();
    let mut shell = ShellModel::boot(&root).unwrap();
    company(&mut shell, &root, "培训模型企业");
    let file_id = shell.create_regulation("动火作业安全规程", None).unwrap();
    shell
        .create_article("第一条", "动火作业前应隔离可燃物并设置现场监护。")
        .unwrap();
    let conn = rusqlite::Connection::open(
        PathBuf::from(shell.active_company().unwrap().data_path).join("compliance-vault.db"),
    )
    .unwrap();
    conn.execute(
        "UPDATE regulation_files SET publish_date = '2024-01-01', effective_date = '2024-02-01'",
        [],
    )
    .unwrap();
    drop(conn);

    let stage1 = serde_json::json!({
        "objectives": ["能够核对隔离"],
        "knowledgePoints": ["动火隔离"],
        "searchKeywords": ["动火"]
    })
    .to_string();
    let outline = serde_json::json!({
        "outline": {
            "chapters": [
                {
                    "title": "隔离可燃物",
                    "duration": 30,
                    "objectives": ["能够执行"],
                    "keyPoints": ["隔离可燃物"],
                    "interaction": "现场演示与复盘"
                },
                {
                    "title": "确认现场监护",
                    "duration": 30,
                    "objectives": ["能够执行"],
                    "keyPoints": ["确认现场监护"],
                    "interaction": "现场演示与复盘"
                }
            ]
        }
    })
    .to_string();
    let chapter = |name: &str| {
        serde_json::json!({
            "slides": [{
                "title": name,
                "bullets": ["逐项核对准备情况", "发现异常时停止作业"],
                "speakerNote": format!("{name}：讲师请演示核对方法。"),
                "visualDescription": ""
            }],
            "interaction": ["演示后复述步骤"],
            "keyMessage": name
        })
        .to_string()
    };
    let quiz = serde_json::json!({
        "singleChoice": [{
            "question": "动火前应先做什么？",
            "options": {"A": "隔离可燃物", "B": "直接点火", "C": "取消监护", "D": "移走消防器材"},
            "answer": "A",
            "explanation": "先隔离可燃物。"
        }],
        "multiChoice": [],
        "trueFalse": [],
        "caseAnalysis": []
    })
    .to_string();
    enable_model(
        &mut shell,
        vec![
            stage1,
            outline,
            chapter("隔离可燃物"),
            chapter("确认现场监护"),
            quiz,
        ],
    );

    shell.open_training_module();
    shell.ensure_training_loaded();
    shell.training.topic = "动火作业安全".into();
    shell.training.audience = "operator".into();
    shell.training.duration = "60".into();
    shell.create_training_from_form().unwrap();
    shell.generate_training_stage1_from_model().unwrap();
    assert!(shell.training.current.as_ref().unwrap().stage1_output.is_some());
    shell.training.as_of = "2025-12-31".into();
    shell.open_training_scope().unwrap();
    if !shell
        .training
        .selected_file_ids
        .iter()
        .any(|id| id == &file_id)
    {
        shell.toggle_training_scope_file(&file_id);
        shell.training.scope_reason = "按基准日核对本企业动火规程".into();
    }
    shell.collect_training_sources_from_scope().unwrap();
    shell.generate_training_stage3_from_model().unwrap();
    shell.generate_training_chapters_from_model().unwrap();
    shell.generate_training_quiz_from_model().unwrap();
    let export_path = root.join("模型培训包.zip");
    shell.training.export_path = export_path.to_string_lossy().into_owned();
    let saved = shell.export_training_package_from_form().unwrap();
    let bytes = fs::read(&saved).unwrap();
    assert!(bytes.windows("课件.pptx".len()).any(|window| window == "课件.pptx".as_bytes()));
    let _ = fs::remove_dir_all(root);
}

#[test]
fn permit_custom_type_equipment_export_and_file_sync() {
    let root = sandbox();
    let mut shell = ShellModel::boot(&root).unwrap();
    company(&mut shell, &root, "许可窗口企业");
    shell.open_permit_module();
    shell.ensure_permit_loaded();
    shell.permits.custom_type_name = "设备检修".into();
    let type_id = shell.create_custom_work_type().unwrap();
    assert!(shell
        .permits
        .work_types
        .iter()
        .any(|item| item.id == type_id && item.name == "设备检修"));

    let source = root.join("equipment.json");
    fs::write(
        &source,
        r#"[{"id":"eq-1","name":"桥式起重机","code":"QZ-1","type":"起重","status":"正常","location":"车间"}]"#,
    )
    .unwrap();
    shell.permits.sync_kind = "file".into();
    shell.permits.sync_file_path = source.to_string_lossy().into_owned();
    shell.sync_equipment_from_config().unwrap();
    assert!(shell
        .permits
        .equipment
        .iter()
        .any(|item| item.equipment_name == "桥式起重机"));
    let export = root.join("equipment.csv");
    shell.export_equipment_file(&export).unwrap();
    let csv = fs::read_to_string(&export).unwrap();
    assert!(csv.contains("桥式起重机"));
    let json_path = root.join("equipment.json");
    shell.export_equipment_file(&json_path).unwrap();
    let json = fs::read_to_string(&json_path).unwrap();
    assert!(json.contains("桥式起重机"));
    let xlsx_path = root.join("equipment.xlsx");
    shell.export_equipment_file(&xlsx_path).unwrap();
    let imported = vault_permits::read_equipment_file(&xlsx_path).unwrap();
    assert!(imported.iter().any(|item| item.name == "桥式起重机"));
    let _ = fs::remove_dir_all(root);
}

#[test]
fn backup_restore_keeps_original_company_lifecycle() {
    let root = sandbox();
    let mut shell = ShellModel::boot(&root).unwrap();
    company(&mut shell, &root, "生命周期企业");
    let original = shell.active_company().unwrap();
    let file_id = shell.create_regulation("生命周期法规", None).unwrap();
    let article = shell.create_article("第一条", "每月检查消防设施。").unwrap();
    shell
        .judge(&article, ManualJudgment::Compliant)
        .unwrap();
    let zip = root.join("company.zip");
    assert_eq!(shell.create_backup_at(&zip.display().to_string()).unwrap(), 2);

    let restored = root.join("restored-company");
    shell
        .restore_backup_at(&zip.display().to_string(), &restored.display().to_string())
        .unwrap();

    let restore_profile = sandbox();
    let mut restored_shell = ShellModel::boot(&restore_profile).unwrap();
    let recovered = restored_shell
        .recover(&restored.display().to_string())
        .unwrap();
    assert_eq!(recovered.id, original.id);
    assert_eq!(recovered.name, original.name);
    restored_shell.ensure_compliance_loaded();
    assert!(restored_shell
        .regulations()
        .iter()
        .any(|file| file.id == file_id && file.name == "生命周期法规"));
    restored_shell.select_file(&file_id).unwrap();
    assert_eq!(
        restored_shell.article_status_label(&article),
        Some("合规")
    );
    let continued = restored_shell
        .create_article("第二条", "恢复后继续记录条款。")
        .unwrap();
    restored_shell
        .judge(&continued, ManualJudgment::NotApplicable)
        .unwrap();
    assert_eq!(
        restored_shell.article_status_label(&continued),
        Some("不适用")
    );
    let _ = fs::remove_dir_all(root);
    let _ = fs::remove_dir_all(restore_profile);
}

#[test]
fn risk_candidate_http_rejects_bad_and_overflow_citations() {
    let root = sandbox();
    let mut shell = ShellModel::boot(&root).unwrap();
    company(&mut shell, &root, "候选HTTP企业");
    shell.create_regulation("吊装安全规程", None).unwrap();
    shell
        .create_article("第一条", "吊装作业应当设置警戒区域并检查吊索。")
        .unwrap();
    let too_many_items = serde_json::json!({
        "items": (0..7).map(|_| serde_json::json!({
            "hazardSource": "吊装坠落",
            "hazardCategory": "energy",
            "accidentType": "物体打击",
            "verification": "核实现场警戒和吊索",
            "citations": ["R1"]
        })).collect::<Vec<_>>()
    })
    .to_string();
    let too_many_citations = serde_json::json!({
        "items": [{
            "hazardSource": "吊装坠落",
            "hazardCategory": "energy",
            "accidentType": "物体打击",
            "verification": "核实现场警戒和吊索",
            "citations": ["R1", "R2", "R3", "R4", "R5", "R6", "R1"]
        }]
    })
    .to_string();
    let bad_citation = serde_json::json!({
        "items": [{
            "hazardSource": "吊装坠落",
            "hazardCategory": "energy",
            "accidentType": "物体打击",
            "verification": "核实现场警戒和吊索",
            "citations": ["R7"]
        }]
    })
    .to_string();
    let transport = enable_model(
        &mut shell,
        vec![too_many_items, too_many_citations, bad_citation],
    );
    shell.open_risk_module();
    shell.ensure_risk_loaded();
    shell.risk.activity_name = "吊装".into();
    shell.save_activity_form().unwrap();
    shell.confirm_risk_activities().unwrap();
    shell.set_risk_step(RiskStep::Evaluation);
    shell.risk.model_reply.clear();

    let overflow_items = shell.generate_shown_candidates().unwrap_err();
    assert!(overflow_items.message.contains("字段无效"), "{}", overflow_items.message);
    let overflow_citations = shell.generate_shown_candidates().unwrap_err();
    assert!(
        overflow_citations.message.contains("字段无效"),
        "{}",
        overflow_citations.message
    );
    let bad = shell.generate_shown_candidates().unwrap_err();
    assert!(bad.message.contains("字段无效"), "{}", bad.message);
    assert_eq!(transport.prompts.lock().unwrap().len(), 3);
    let _ = fs::remove_dir_all(root);
}

#[test]
fn permit_lifecycle_runs_through_close() {
    let root = sandbox();
    let mut shell = ShellModel::boot(&root).unwrap();
    company(&mut shell, &root, "许可关闭企业");
    shell.open_permit_module();
    shell.ensure_permit_loaded();
    let now = chrono::Local::now().timestamp_millis();
    let start = now - 60 * 60 * 1000;
    let end = now + 2 * 60 * 60 * 1000;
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
    assert_eq!(
        shell
            .transition_permit(vault_permits::WorkPermitAction::Submit)
            .unwrap(),
        vault_permits::WorkPermitStatus::Submitted
    );
    shell.permits.actor = "审核人".into();
    shell.permits.note = "资质已核".into();
    assert_eq!(
        shell
            .transition_permit(vault_permits::WorkPermitAction::Approve)
            .unwrap(),
        vault_permits::WorkPermitStatus::Approved
    );
    shell.permits.actor = "甲".into();
    shell.permits.note = "开工".into();
    assert_eq!(
        shell
            .transition_permit(vault_permits::WorkPermitAction::Start)
            .unwrap(),
        vault_permits::WorkPermitStatus::Executing
    );
    shell.permits.note = "完成关闭".into();
    assert_eq!(
        shell
            .transition_permit(vault_permits::WorkPermitAction::Close)
            .unwrap(),
        vault_permits::WorkPermitStatus::Closed
    );
    let closed_again = shell
        .transition_permit(vault_permits::WorkPermitAction::Start)
        .unwrap_err();
    assert!(!closed_again.message.is_empty());
    let _ = fs::remove_dir_all(root);
}

#[test]
fn training_model_generation_sends_one_request() {
    let root = sandbox();
    let mut shell = ShellModel::boot(&root).unwrap();
    company(&mut shell, &root, "培训一次请求企业");
    let stage1 = serde_json::json!({
        "objectives": ["能够核对隔离"],
        "knowledgePoints": ["动火隔离"],
        "searchKeywords": ["动火"]
    })
    .to_string();
    let transport = enable_model(&mut shell, vec![stage1]);
    shell.open_training_module();
    shell.ensure_training_loaded();
    shell.training.topic = "动火作业安全".into();
    shell.training.audience = "operator".into();
    shell.training.duration = "60".into();
    shell.create_training_from_form().unwrap();
    shell.generate_training_stage1_from_model().unwrap();
    assert_eq!(transport.prompts.lock().unwrap().len(), 1);
    assert!(shell.training.current.as_ref().unwrap().stage1_output.is_some());
    let _ = fs::remove_dir_all(root);
}

#[test]
fn right_panel_can_adopt_or_override_reasoning() {
    let root = sandbox();
    let mut shell = ShellModel::boot(&root).unwrap();
    company(&mut shell, &root, "推理面板企业");
    shell.create_regulation("消防管理规定", None).unwrap();
    let cited = shell
        .create_article("第一条", "每月检查消防设施。")
        .unwrap();
    let target = shell
        .create_article("第四条", "企业应当完成消防设施维修并留存验收记录。")
        .unwrap();
    shell.judge(&cited, ManualJudgment::Compliant).unwrap();
    let company_id = shell.active_company().unwrap().id;
    let data_path = PathBuf::from(shell.active_company().unwrap().data_path);
    let evidence_id = uuid::Uuid::new_v4().to_string();
    let bytes = b"test attachment bytes";
    let sha = {
        use sha2::{Digest, Sha256};
        format!("{:x}", Sha256::digest(bytes))
    };
    fs::create_dir_all(data_path.join("evidence")).unwrap();
    fs::write(
        data_path.join("evidence").join(format!("{evidence_id}.pdf")),
        bytes,
    )
    .unwrap();
    let note = "9月维修验收记录待复核";
    let adopt_id = uuid::Uuid::new_v4().to_string();
    let override_id = uuid::Uuid::new_v4().to_string();
    let target_content = "企业应当完成消防设施维修并留存验收记录。";
    let source_content = "每月检查消防设施。";
    let hash = |text: &str| {
        use sha2::{Digest, Sha256};
        format!("{:x}", Sha256::digest(text.as_bytes()))
    };
    let provenance = |log_target: &str| {
        serde_json::json!({
            "version": 1,
            "promptVersion": "grounded-compliance-v1",
            "modelId": "mock-api",
            "modelUsed": "api",
            "companyId": company_id,
            "target": {"articleId": log_target, "contentHash": hash(target_content), "content": target_content},
            "citations": [{
                "articleId": cited, "contentHash": hash(source_content),
                "regulationName": "消防管理规定", "articleNumber": "第一条", "title": "检查",
                "content": source_content, "assessmentStatus": "compliant"
            }],
            "evidence": [{
                "id": evidence_id, "articleId": target, "sha256": sha, "fileName": "维修验收记录.pdf",
                "byteSize": bytes.len(), "mimeType": "application/pdf", "note": note, "createdAt": 50
            }],
            "suggestion": {"conclusion": false, "missingInformation": ["需要核对整改是否完成。"], "recommendedActions": ["补充维修验收记录。"]},
            "generatedAt": 100
        })
    };
    let conn = rusqlite::Connection::open(data_path.join("compliance-vault.db")).unwrap();
    conn.execute(
        "INSERT INTO article_evidence (id, company_id, article_id, file_name, storage_name, sha256, byte_size, mime_type, note, created_at)
         VALUES (?1, ?2, ?3, '维修验收记录.pdf', ?4, ?5, ?6, 'application/pdf', ?7, 50)",
        rusqlite::params![evidence_id, company_id, target, format!("{evidence_id}.pdf"), sha, bytes.len() as i64, note],
    )
    .unwrap();
    for log_id in [&adopt_id, &override_id] {
        conn.execute(
            "INSERT INTO reasoning_logs (id, timestamp, target_article_id, target_article_content, model_used, conclusion, confidence, logic_chain, requires_manual_review, user_action, provenance_json)
             VALUES (?1, 100, ?2, ?3, 'api', 'AI建议：不合规（待人工确认）', 0, '[]', 1, NULL, ?4)",
            rusqlite::params![log_id, target, target_content, provenance(&target).to_string()],
        )
        .unwrap();
    }
    drop(conn);

    shell.select_article(&target).unwrap();
    assert_eq!(shell.reasoning_logs().len(), 2);
    shell.adopt_selected_reasoning(&adopt_id).unwrap();
    assert_eq!(shell.article_status_label(&target), Some("不合规"));
    shell.select_article(&target).unwrap();
    shell.desk.override_reason = "现场已整改，覆盖为合规".into();
    shell.desk.override_compliant = true;
    shell.override_selected_reasoning(&override_id).unwrap();
    let conn = rusqlite::Connection::open(data_path.join("compliance-vault.db")).unwrap();
    let action: String = conn
        .query_row(
            "SELECT user_action FROM reasoning_logs WHERE id = ?1",
            [&override_id],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(action, "overridden");
    drive_frame(&mut shell, 1100.0, 760.0);
    let _ = fs::remove_dir_all(root);
}

#[test]
fn english_first_run_and_workbench_translate_primary_labels() {
    let root = sandbox();
    let mut shell = ShellModel::boot(&root).unwrap();
    shell.set_locale(crate::Locale::En);
    assert_eq!(shell.tr("欢迎使用 EHS management system"), "Welcome to the EHS management system");
    assert_eq!(shell.tr("开始使用"), "Get started");
    drive_frame(&mut shell, 1100.0, 760.0);
    company(&mut shell, &root, "English Co");
    shell.set_locale(crate::Locale::En);
    assert_eq!(shell.tr("法规"), "Regulations");
    assert_eq!(shell.tr("条款"), "Articles");
    assert_eq!(shell.tr("未判定"), "Undetermined");
    assert_eq!(shell.tr("使用浅色"), "Use light theme");
    assert_eq!(
        shell.tr("用已配置模型生成后续候选"),
        "Generate follow-up candidates with the configured model"
    );
    drive_frame(&mut shell, 1100.0, 760.0);
    let _ = fs::remove_dir_all(root);
}

#[test]
fn english_window_paints_translated_headings_and_revision_lines() {
    let root = sandbox();
    let mut shell = ShellModel::boot(&root).unwrap();
    company(&mut shell, &root, "English Gaps Co");
    let older = shell.create_regulation("合成设备检修规程", None).unwrap();
    shell
        .create_article("第一条", "开展设备检修前，应当切断电源。")
        .unwrap();
    let newer = shell.create_regulation("合成设备检修规程", None).unwrap();
    shell
        .create_article("第一条", "开展设备检修前，应当切断电源并验电。")
        .unwrap();
    shell
        .link_versions(&older, &newer, "2022 版", "2026 版")
        .unwrap();
    let changed = shell.version_change_id("changed").unwrap();
    shell.select_version_change(&changed).unwrap();
    shell.set_locale(crate::Locale::En);
    shell.open_versions();
    drive_frame(&mut shell, 1280.0, 800.0);
    let versions = shell.painted_version_lines().join("\n");
    for text in [
        "Linked regulation version",
        "Article differences",
        "Version history",
        "Review status:",
    ] {
        assert!(versions.contains(text), "缺少「{text}」\n{versions}");
    }
    assert!(!versions.contains("关联法规版本"), "{versions}");
    assert!(!versions.contains("条款差异"), "{versions}");
    assert!(!versions.contains("版本历史"), "{versions}");
    assert!(!versions.contains("复核状态："), "{versions}");

    shell.open_scope_dialog();
    drive_frame(&mut shell, 1280.0, 800.0);
    let scope = shell.painted_scope_lines().join("\n");
    assert!(scope.contains("Choose regulation basis"), "{scope}");
    assert!(!scope.contains("选择法规依据"), "{scope}");

    shell.open_risk_module();
    shell.ensure_risk_loaded();
    shell.risk.activity_name = "吊装".into();
    let activity_id = shell.save_activity_form().unwrap();
    shell.confirm_risk_activities().unwrap();
    shell.select_activity(activity_id);
    shell.risk.hazard_source = "吊装坠落".into();
    shell.risk.accident_type = "物体打击".into();
    shell.risk.lec_l = "1".into();
    shell.risk.lec_e = "1".into();
    shell.risk.lec_c = "1".into();
    shell.save_lec_risk().unwrap();
    shell.risk.inspection_content = "检查吊索".into();
    shell.risk.inspection_standard = "无断丝".into();
    shell.save_inspection_form().unwrap();
    shell.risk.inspector = "张三".into();
    shell.risk.inspection_result = "issue".into();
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
    drive_frame(&mut shell, 1280.0, 800.0);
    let risk = shell.painted_risk_lines().join("\n");
    assert!(risk.contains("revision"), "{risk}");
    assert!(!risk.contains("修订"), "{risk}");

    shell.open_permit_module();
    shell.ensure_permit_loaded();
    shell.permits.work_type_id = "wt-hot-work".into();
    shell.permits.work_location = "一车间".into();
    shell.permits.work_start = "1910000000000".into();
    shell.permits.work_end = "1910003600000".into();
    shell.permits.work_content = "管道动火".into();
    shell.permits.applicant_name = "甲".into();
    let permit_id = shell.create_permit_from_form().unwrap();
    shell.select_permit(&permit_id).unwrap();
    drive_frame(&mut shell, 1280.0, 800.0);
    let permit = shell.painted_permit_lines().join("\n");
    assert!(permit.contains("revision"), "{permit}");
    assert!(!permit.contains("修订"), "{permit}");
    let _ = fs::remove_dir_all(root);
}

#[test]
fn followup_candidates_use_loopback_http_without_privacy_fields() {
    let root = sandbox();
    let mut shell = ShellModel::boot(&root).unwrap();
    shell.form.contact_person = "机密联系人".into();
    shell.form.contact_email = "secret-privacy@example.com".into();
    company(&mut shell, &root, "隐私隔离企业");
    shell.create_regulation("吊装安全规程", None).unwrap();
    shell
        .create_article("第一条", "吊装作业应当设置警戒区域并检查吊索。")
        .unwrap();
    let transport = enable_model(
        &mut shell,
        vec![serde_json::json!({
            "items": [{
                "hierarchy": "engineering",
                "controlLevel": "workshop",
                "content": "设置吊装警戒区",
                "responsibleRole": "现场监护",
                "verification": "核实现场警戒",
                "citations": ["R1"]
            }]
        })
        .to_string()],
    );
    shell.open_risk_module();
    shell.ensure_risk_loaded();
    shell.risk.activity_name = "吊装".into();
    let activity_id = shell.save_activity_form().unwrap();
    shell.confirm_risk_activities().unwrap();
    shell.select_activity(activity_id);
    shell.risk.hazard_source = "吊装坠落".into();
    shell.risk.accident_type = "物体打击".into();
    shell.risk.lec_l = "1".into();
    shell.risk.lec_e = "1".into();
    shell.risk.lec_c = "1".into();
    let risk_id = shell.save_lec_risk().unwrap();
    shell.select_risk(risk_id);
    shell.set_risk_step(RiskStep::Controls);
    let before = shell.risk.controls.len();
    shell.risk.model_reply.clear();
    assert_eq!(shell.generate_shown_followups().unwrap(), 1);
    assert_eq!(shell.risk.controls.len(), before);
    let prompts = transport.prompts.lock().unwrap().clone();
    assert_eq!(prompts.len(), 1);
    let prompt = &prompts[0];
    for secret in [
        "隐私隔离企业",
        "机密联系人",
        "secret-privacy@example.com",
        root.to_string_lossy().as_ref(),
    ] {
        assert!(
            !prompt.contains(secret),
            "提示词含有企业隐私字段 {secret}\n{prompt}"
        );
    }
    let adopted = shell.adopt_selected_followup().unwrap();
    assert!(shell
        .risk
        .controls
        .iter()
        .any(|control| control.id == adopted && control.content == "设置吊装警戒区"));
    let conn = rusqlite::Connection::open(
        PathBuf::from(shell.active_company().unwrap().data_path).join("compliance-vault.db"),
    )
    .unwrap();
    let audits: i64 = conn
        .query_row("SELECT COUNT(*) FROM risk_followup_adoptions", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(audits, 1);
    let _ = fs::remove_dir_all(root);
}

#[test]
fn default_width_keeps_english_unassessed_and_followup_model_visible() {
    let root = sandbox();
    let mut shell = ShellModel::boot(&root).unwrap();
    company(&mut shell, &root, "宽度企业");
    let file_id = shell.create_regulation("宽度法规", None).unwrap();
    shell.select_file(&file_id).unwrap();
    shell.create_article("第一条", "宽度断言条文").unwrap();
    let texts = drive_frame_texts(&mut shell, 1100.0, 760.0).join("\n");
    assert!(texts.contains("English"), "{texts}");
    assert!(texts.contains("未判定"), "{texts}");

    shell.open_risk_module();
    shell.ensure_risk_loaded();
    shell.risk.activity_name = "吊装".into();
    let activity_id = shell.save_activity_form().unwrap();
    shell.confirm_risk_activities().unwrap();
    shell.select_activity(activity_id);
    shell.risk.hazard_source = "吊装坠落".into();
    shell.risk.accident_type = "物体打击".into();
    shell.risk.lec_l = "1".into();
    shell.risk.lec_e = "1".into();
    shell.risk.lec_c = "1".into();
    let risk_id = shell.save_lec_risk().unwrap();
    shell.select_risk(risk_id);
    shell.set_risk_step(RiskStep::Controls);
    let risk_texts = drive_frame_texts(&mut shell, 1100.0, 760.0).join("\n");
    assert!(
        risk_texts.contains("用已配置模型生成后续候选"),
        "{risk_texts}"
    );
    let _ = fs::remove_dir_all(root);
}
