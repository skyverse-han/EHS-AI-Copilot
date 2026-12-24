use std::fs;
use std::io::{Cursor, Read};
use std::path::PathBuf;
use std::sync::Once;

use rusqlite::Connection;
use serde_json::json;
use vault_training::TrainingService;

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
        "cv-training-ui-{}-{}",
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
    shell.form.name = "安全培训验收企业".into();
    shell.form.industry = "制造业".into();
    shell.form.base_path = root.join("companies").to_string_lossy().into_owned();
    shell.submit_create().unwrap();
}

fn db_file(shell: &ShellModel) -> PathBuf {
    PathBuf::from(shell.active_company().unwrap().data_path).join("compliance-vault.db")
}

fn stamp_regulation_dates(shell: &ShellModel) {
    let conn = Connection::open(db_file(shell)).unwrap();
    conn.execute(
        "UPDATE regulation_files SET publish_date = '2024-01-01', effective_date = '2024-02-01'",
        [],
    )
    .unwrap();
}

fn seed_risk(shell: &mut ShellModel) -> i64 {
    shell.open_risk_module();
    shell.ensure_risk_loaded();
    shell.risk.scale = "小型".into();
    shell.save_risk_profile().unwrap();
    shell.risk.activity_name = "动火检修".into();
    shell.risk.activity_type = "regular".into();
    shell.set_risk_step(RiskStep::Activities);
    let activity_id = shell.save_activity_form().unwrap();
    shell.confirm_risk_activities().unwrap();
    shell.select_activity(activity_id);
    shell.risk.hazard_source = "动火飞溅点燃可燃物".into();
    shell.risk.hazard_category = "energy".into();
    shell.risk.accident_type = "火灾".into();
    shell.risk.lec_l = "1".into();
    shell.risk.lec_e = "2".into();
    shell.risk.lec_c = "3".into();
    shell.set_risk_step(RiskStep::Evaluation);
    shell.save_lec_risk().unwrap()
}

fn seed_order(shell: &mut ShellModel) -> String {
    seed_risk(shell);
    shell.risk.inspector = "张三".into();
    shell.risk.inspection_content = "检查隔离".into();
    shell.risk.inspection_standard = "可燃物已清".into();
    shell.risk.frequency = "daily".into();
    shell.risk.inspection_level = "post".into();
    shell.set_risk_step(RiskStep::Inspections);
    shell.save_inspection_form().unwrap();
    shell.risk.inspection_result = "issue".into();
    shell.risk.inspection_note = "现场仍有可燃物".into();
    shell.record_risk_inspection().unwrap();
    shell.risk.rem_title = "清理动火现场可燃物".into();
    shell.risk.rem_description = "动火前未隔离可燃物".into();
    shell.risk.rem_person = "李四".into();
    shell.risk.rem_deadline = "2026-12-31".into();
    shell.risk.rem_plan = "清理并复查".into();
    shell.risk.rem_actor = "王五".into();
    shell.open_remediation_dialog();
    shell.create_inspection_remediation().unwrap()
}

fn stage1_json() -> String {
    json!({
        "objectives": ["能够核对隔离"],
        "knowledgePoints": ["动火隔离"],
        "searchKeywords": ["动火"]
    })
    .to_string()
}

fn outline_json() -> String {
    json!({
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
    .to_string()
}

fn chapter_json(name: &str) -> String {
    json!({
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
}

fn quiz_json(count: usize) -> String {
    let questions: Vec<_> = (0..count)
        .map(|index| {
            json!({
                "question": format!("动火前应先做什么？{index}"),
                "options": {"A": "隔离可燃物", "B": "直接点火", "C": "取消监护", "D": "移走消防器材"},
                "answer": "A",
                "explanation": "先隔离可燃物。"
            })
        })
        .collect();
    json!({
        "singleChoice": questions,
        "multiChoice": [],
        "trueFalse": [],
        "caseAnalysis": []
    })
    .to_string()
}

fn unzip_names(bytes: &[u8]) -> Vec<String> {
    let mut archive = zip::ZipArchive::new(Cursor::new(bytes)).unwrap();
    (0..archive.len())
        .map(|index| archive.by_index(index).unwrap().name().to_string())
        .collect()
}

fn read_zip_file(bytes: &[u8], name: &str) -> Vec<u8> {
    let mut archive = zip::ZipArchive::new(Cursor::new(bytes)).unwrap();
    let mut file = archive.by_name(name).unwrap();
    let mut buf = Vec::new();
    file.read_to_end(&mut buf).unwrap();
    buf
}

#[test]
fn training_window_collects_sources_saves_a_chapter_and_exports_pptx() {
    let root = sandbox();
    let mut shell = ShellModel::boot(&root).unwrap();
    company(&mut shell, &root);
    assert_eq!(shell.schema_version().as_deref(), Some("13"));

    let file_id = shell.create_regulation("合成动火规程", None).unwrap();
    shell
        .create_article("第一条", "动火作业前应隔离可燃物并设置现场监护。")
        .unwrap();
    stamp_regulation_dates(&shell);
    let risk_id = seed_risk(&mut shell);
    let order_id = seed_order(&mut shell);

    shell.launch_training_from_risk(risk_id).unwrap();
    assert!(shell.training_open());
    shell.ensure_training_loaded();
    assert_eq!(shell.training_schema_version().unwrap(), "13");
    assert_eq!(shell.schema_version().as_deref(), Some("13"));

    shell.training.audience = "operator".into();
    shell.training.duration = "60".into();
    let job_id = shell.create_training_from_form().unwrap();
    let created = shell.training.current.clone().unwrap();
    assert_eq!(created.source_snapshot.as_ref().unwrap().source, vault_training::TrainingSource::Risk { id: risk_id });
    assert_eq!(
        created.source_snapshot.as_ref().unwrap().title,
        "动火飞溅点燃可燃物"
    );

    let conn = Connection::open(db_file(&shell)).unwrap();
    let stored: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM st_training_jobs WHERE id = ?1",
            [&job_id],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(stored, 1);
    let version: String = conn
        .query_row(
            "SELECT value FROM settings WHERE key = 'schema_version'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(version, "13");
    drop(conn);

    shell.training.stage1_json = stage1_json();
    shell.apply_training_stage1_json().unwrap();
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
    let sourced = shell.training.current.clone().unwrap();
    let stage2 = sourced.stage2_output.as_ref().unwrap();
    assert_eq!(stage2.regulation_scope.as_ref().unwrap().as_of, "2025-12-31");
    assert!(stage2.regulations.iter().any(|item| {
        item.regulation_file_id.as_deref() == Some(file_id.as_str())
            && item.summary.contains("动火作业前应隔离可燃物并设置现场监护。")
    }));

    shell.training.stage3_json = outline_json();
    shell.apply_training_stage3_json().unwrap();
    let outlined = shell.training.current.clone().unwrap();
    assert_eq!(outlined.stage3_output.as_ref().unwrap().outline.chapters.len(), 2);

    let stale_revision = outlined.outline_revision;
    shell.training.chapter_index = "0".into();
    shell.training.chapter_json = chapter_json("隔离可燃物");
    shell.training.held_revision = stale_revision.to_string();
    shell.save_training_chapter_from_form().unwrap();
    let after_first = shell.training.current.clone().unwrap();
    assert_eq!(
        after_first.chapter_checkpoints.as_ref().unwrap()[&0].key_message,
        "隔离可燃物"
    );
    assert!(after_first.stage4_output.is_none());

    shell.training.outline_title = "重新核对可燃物隔离".into();
    shell.save_training_outline_title().unwrap();
    let revised = shell.training.current.clone().unwrap();
    assert_eq!(revised.outline_revision, stale_revision + 1);
    assert!(revised.chapter_checkpoints.is_none());
    assert!(revised.stage4_output.is_none());

    shell.training.held_revision = stale_revision.to_string();
    shell.training.chapter_json = chapter_json("不该写进去").into();
    let conflict = shell.save_training_chapter_from_form().unwrap_err();
    assert_eq!(conflict.message, "培训大纲已变更，请刷新任务后重试");
    let unchanged = shell.training.current.clone().unwrap();
    assert!(unchanged.chapter_checkpoints.is_none());
    assert_eq!(
        unchanged.stage3_output.as_ref().unwrap().outline.chapters[0].title,
        "重新核对可燃物隔离"
    );

    shell.training.held_revision = revised.outline_revision.to_string();
    shell.training.chapter_index = "0".into();
    shell.training.chapter_json = chapter_json("重新核对可燃物隔离");
    shell.save_training_chapter_from_form().unwrap();
    shell.training.chapter_index = "1".into();
    shell.training.chapter_json = chapter_json("确认现场监护");
    shell.save_training_chapter_from_form().unwrap();
    assert_eq!(
        shell
            .training
            .current
            .as_ref()
            .unwrap()
            .stage4_output
            .as_ref()
            .unwrap()
            .chapters
            .len(),
        2
    );

    let export_path = root.join("培训验收材料.zip");
    shell.training.export_path = export_path.to_string_lossy().into_owned();
    shell.training.quiz_json = quiz_json(0);
    let empty = shell.export_training_package_from_form().unwrap_err();
    assert_eq!(empty.message, "题库缺少有效题目、选项或答案，请重新生成");
    shell.training.quiz_json = quiz_json(41);
    let too_many = shell.export_training_package_from_form().unwrap_err();
    assert_eq!(too_many.message, "题库缺少有效题目、选项或答案，请重新生成");
    shell.training.quiz_json = quiz_json(1);
    let saved = shell.export_training_package_from_form().unwrap();
    let bytes = fs::read(&saved).unwrap();
    let names = unzip_names(&bytes);
    assert!(names.iter().any(|name| name == "课件.pptx"), "{names:?}");
    assert!(names.iter().any(|name| name == "题库.json"), "{names:?}");
    let quiz: serde_json::Value = serde_json::from_slice(&read_zip_file(&bytes, "题库.json")).unwrap();
    assert_eq!(quiz["singleChoice"][0]["answer"], "A");
    let deck = read_zip_file(&bytes, "课件.pptx");
    assert!(deck.starts_with(b"PK"));
    let slide_names = unzip_names(&deck);
    assert!(slide_names.iter().any(|name| name == "ppt/slides/slide1.xml"));

    shell.launch_training_from_order(&order_id).unwrap();
    drive_frame(&mut shell, 1280.0, 800.0);
    let draft = shell.painted_training_lines().join("\n");
    for text in [
        "安全培训内容生成器",
        "测验每种题最多 40 道，并且至少一道",
        "修订冲突不能覆盖保存",
        "从整改工单发起",
    ] {
        assert!(draft.contains(text), "缺少「{text}」\n{draft}");
    }
    shell.training.duration = "60".into();
    let order_job = shell.create_training_from_form().unwrap();
    let from_order = shell
        .training
        .jobs
        .iter()
        .find(|job| job.id == order_job)
        .unwrap();
    assert_eq!(
        from_order.source_snapshot.as_ref().unwrap().source,
        vault_training::TrainingSource::Remediation { id: order_id }
    );

    drive_frame(&mut shell, 1280.0, 800.0);
    let painted = shell.painted_training_lines().join("\n");
    for text in [
        "安全培训管理",
        "安全培训",
        "阶段 1：需求解析",
        "整改工单 · 清理动火现场可燃物",
    ] {
        assert!(painted.contains(text), "缺少「{text}」\n{painted}");
    }
    assert_eq!(shell.schema_version().as_deref(), Some("13"));
    let _ = fs::remove_dir_all(root);
}

#[test]
fn training_open_rejects_schema_newer_than_13_and_does_not_stamp_version() {
    let root = sandbox();
    fs::create_dir_all(&root).unwrap();
    let fresh = root.join("fresh.db");
    let service = TrainingService::open(&fresh).unwrap();
    assert_eq!(service.schema_version().unwrap(), None);
    drop(service);
    let conn = Connection::open(&fresh).unwrap();
    let settings: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'settings'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(settings, 0);
    drop(conn);

    let future = root.join("future.db");
    Connection::open(&future)
        .unwrap()
        .execute_batch(
            "CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT);
             INSERT INTO settings (key, value) VALUES ('schema_version', '14');
             CREATE TABLE regulation_files (id TEXT PRIMARY KEY);",
        )
        .unwrap();
    let error = match TrainingService::open(&future) {
        Err(error) => error,
        Ok(_) => panic!("高于 13 的库必须拒绝"),
    };
    assert_eq!(
        error.message,
        "数据库 schema_version=14 高于当前支持版本 13，拒绝降级"
    );
    let _ = fs::remove_dir_all(root);
}
