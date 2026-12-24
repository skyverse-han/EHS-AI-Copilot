use std::fs;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, Once};
use std::time::Duration;

use async_trait::async_trait;
use vault_ai::{
    ApiProviderId, AppSettings, AuthMethod, HttpRequest, HttpResponse, HttpTransport, TransportError,
};
use crate::drive_frame;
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
    let _ = fs::remove_dir_all(root);
}
