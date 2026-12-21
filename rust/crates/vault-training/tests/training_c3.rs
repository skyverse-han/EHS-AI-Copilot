use rusqlite::Connection;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs;
use std::io::{Cursor, Read};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};
use vault_training::{
    build_stage1_prompt, build_stage3_prompt, build_stage4_prompt, build_stage5_quiz_prompt,
    validate_outline, validate_quiz, ErrorCode, JobPatch, JobStatus, OutlineChapter,
    RegulationExcerpt, RegulationScopeInput, Stage1Output, Stage2Output, Stage3Output,
    Stage4Output, TrainingAudience, TrainingError, TrainingJob, TrainingJobInput, TrainingModel,
    TrainingService, TrainingSource, TrainingSourceSnapshot,
};

const REFERENCE: &str = "动火作业前应隔离可燃物并设置现场监护。";
const REFERENCE_HASH: &str = "bffa9077ecc8cf52a4346f442f17b1edd34faac57b208d130159e7dbb00a051b";

static TEMP_SEQ: AtomicU64 = AtomicU64::new(0);

struct Scripted {
    replies: Vec<Result<String, TrainingError>>,
    prompts: Vec<String>,
}

impl TrainingModel for Scripted {
    fn complete(&mut self, prompt: &str) -> Result<String, TrainingError> {
        self.prompts.push(prompt.to_string());
        self.replies.remove(0)
    }
}

fn temp_path(label: &str) -> PathBuf {
    let n = TEMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    std::env::temp_dir().join(format!("vault-training-{label}-{nanos}-{n}.db"))
}

fn open_temp(label: &str) -> (PathBuf, TrainingService) {
    let path = temp_path(label);
    let service = TrainingService::open(&path).unwrap();
    (path, service)
}

fn remove_db(path: &Path) {
    for suffix in ["", "-wal", "-shm"] {
        let _ = fs::remove_file(path.with_file_name(format!(
            "{}{suffix}",
            path.file_name().unwrap().to_string_lossy()
        )));
    }
}

fn input(topic: &str) -> TrainingJobInput {
    TrainingJobInput {
        topic: topic.into(),
        audience: TrainingAudience::Operator,
        duration: 60,
        industry: None,
        emphasis: None,
        audience_count: None,
    }
}

fn empty_job(job_input: TrainingJobInput) -> TrainingJob {
    TrainingJob {
        id: "job".into(),
        created_at: 0,
        updated_at: 0,
        input: job_input,
        source_risk_item_id: None,
        source_snapshot: None,
        outline_revision: 0,
        chapter_checkpoints: None,
        stage: 1,
        status: JobStatus::Pending,
        error_message: None,
        stage1_output: None,
        stage2_output: None,
        stage3_output: None,
        stage4_output: None,
        stage5_outputs: None,
        user_edits: None,
        token_usage: None,
    }
}

fn prompt_job() -> TrainingJob {
    let mut job = empty_job(TrainingJobInput {
        topic: "动火隔离培训".into(),
        audience: TrainingAudience::Operator,
        duration: 60,
        industry: Some("制造业".into()),
        emphasis: Some("隔离".into()),
        audience_count: Some(12),
    });
    job.source_risk_item_id = Some(7);
    job.source_snapshot = Some(TrainingSourceSnapshot {
        source: TrainingSource::Risk { id: 7 },
        title: "动火飞溅点燃可燃物".into(),
        description: "作业活动：动火检修；事故类型：火灾".into(),
    });
    job
}

fn prompt_stage1() -> Stage1Output {
    Stage1Output {
        objectives: vec!["能够核对隔离".into()],
        knowledge_points: vec!["动火隔离".into()],
        search_keywords: vec!["动火".into()],
    }
}

fn prompt_stage2() -> Stage2Output {
    Stage2Output {
        regulations: vec![
            RegulationExcerpt {
                name: "合成动火规程".into(),
                article: "第一条".into(),
                summary: REFERENCE.into(),
                article_id: Some("a1".into()),
                content_hash: Some("abc".into()),
                regulation_file_id: None,
            },
            RegulationExcerpt {
                name: "无哈希".into(),
                article: "第二条".into(),
                summary: "忽略".into(),
                article_id: Some("a2".into()),
                content_hash: None,
                regulation_file_id: None,
            },
        ],
        accident_cases: Vec::new(),
        standards: Vec::new(),
        structure_notes: Vec::new(),
        regulation_scope: None,
    }
}

fn prompt_outline() -> Stage3Output {
    Stage3Output {
        outline: vault_training::OutlineBody {
            chapters: ["隔离可燃物", "确认现场监护"]
                .into_iter()
                .map(|title| OutlineChapter {
                    title: title.into(),
                    duration: 30.0,
                    objectives: vec!["能够执行".into()],
                    key_points: vec![title.into()],
                    interaction: "现场演示与复盘".into(),
                })
                .collect(),
        },
    }
}

fn prompt_stage4() -> Stage4Output {
    Stage4Output {
        chapters: ["隔离可燃物", "确认现场监护"]
            .into_iter()
            .map(|title| vault_training::ChapterContent {
                slides: vec![vault_training::SlideContent {
                    title: "隔离可燃物".into(),
                    bullets: vec!["逐项核对准备情况".into()],
                    speaker_note: "n".into(),
                    visual_description: String::new(),
                }],
                interaction: vec!["演示后复述步骤".into()],
                key_message: title.into(),
            })
            .collect(),
    }
}

fn single_question(question: &str) -> Value {
    json!({
        "question": question,
        "options": {"A": "隔离可燃物", "B": "直接点火", "C": "取消监护", "D": "移走消防器材"},
        "answer": "A",
        "explanation": "先隔离可燃物。"
    })
}

fn quiz_with(single: Vec<Value>) -> Value {
    json!({ "singleChoice": single, "multiChoice": [], "trueFalse": [], "caseAnalysis": [] })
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

fn seed_company(path: &Path) {
    let conn = Connection::open(path).unwrap();
    conn.execute_batch(&format!(
        "CREATE TABLE dp_activities (id INTEGER PRIMARY KEY, company_id TEXT NOT NULL, name TEXT NOT NULL, status TEXT NOT NULL);
         CREATE TABLE dp_risk_items (id INTEGER PRIMARY KEY, activity_id INTEGER NOT NULL, company_id TEXT NOT NULL, hazard_source TEXT NOT NULL, accident_type TEXT NOT NULL);
         INSERT INTO dp_activities (id, company_id, name, status) VALUES (1, 'co-1', '动火检修', 'confirmed');
         INSERT INTO dp_risk_items (id, activity_id, company_id, hazard_source, accident_type) VALUES (7, 1, 'co-1', '动火飞溅点燃可燃物', '火灾');
         CREATE TABLE regulation_files (id TEXT PRIMARY KEY, regulation_name TEXT NOT NULL, publish_date TEXT, effective_date TEXT);
         CREATE TABLE articles (id TEXT PRIMARY KEY, regulation_file_id TEXT NOT NULL, article_number TEXT NOT NULL, title TEXT, content TEXT NOT NULL);
         INSERT INTO regulation_files (id, regulation_name, publish_date, effective_date) VALUES
           ('file-1', '合成动火规程', '2024-01-01', '2024-02-01'),
           ('file-2', '无关规程', '2024-01-01', '2024-02-01');
         INSERT INTO articles (id, regulation_file_id, article_number, title, content) VALUES
           ('blank', 'file-1', '第零条', '空白', '   '),
           ('article-1', 'file-1', '第一条', '动火隔离', '{REFERENCE}'),
           ('decoy', 'file-2', '第二条', '动火', '动火但不在所选法规内。');"
    )).unwrap();
}

fn unzip(bytes: &[u8]) -> HashMap<String, Vec<u8>> {
    let mut archive = zip::ZipArchive::new(Cursor::new(bytes)).unwrap();
    let mut files = HashMap::new();
    for index in 0..archive.len() {
        let mut file = archive.by_index(index).unwrap();
        let mut buf = Vec::new();
        file.read_to_end(&mut buf).unwrap();
        files.insert(file.name().to_string(), buf);
    }
    files
}

#[test]
fn prompts_match_the_typescript_templates() {
    let fixture: Value = serde_json::from_str(include_str!("fixtures/prompts.json")).unwrap();
    let job = prompt_job();
    let mut bare = empty_job(input("动火隔离培训"));
    bare.input.audience = TrainingAudience::Operator;
    assert_eq!(
        build_stage1_prompt(&job),
        fixture["stage1"].as_str().unwrap()
    );
    assert_eq!(
        build_stage1_prompt(&bare),
        fixture["stage1bare"].as_str().unwrap()
    );
    let stage1 = prompt_stage1();
    let stage2 = prompt_stage2();
    assert_eq!(
        build_stage3_prompt(&job, &stage1, &stage2),
        fixture["stage3"].as_str().unwrap()
    );
    let outline = prompt_outline();
    assert_eq!(
        build_stage4_prompt(&job, &stage2, &outline.outline.chapters[1]),
        fixture["stage4"].as_str().unwrap()
    );
    assert_eq!(
        build_stage5_quiz_prompt(&job, &outline, &prompt_stage4()),
        fixture["stage5"].as_str().unwrap()
    );
}

#[test]
fn quiz_keeps_the_zod_limits() {
    let one = quiz_with(vec![single_question("动火前应先做什么？")]);
    let parsed = validate_quiz(&one).unwrap();
    assert_eq!(parsed.single_choice[0].answer, "A");

    let mut forty = Vec::new();
    for index in 0..40 {
        forty.push(single_question(&format!("第{index}题")));
    }
    assert!(validate_quiz(&quiz_with(forty.clone())).is_ok());
    forty.push(single_question("多出的一题"));
    let too_many = validate_quiz(&quiz_with(forty)).unwrap_err();
    assert_eq!(too_many.code, ErrorCode::InvalidParams);
    assert_eq!(too_many.message, "题库缺少有效题目、选项或答案，请重新生成");
    assert!(too_many.details.unwrap()["issues"]
        .as_array()
        .unwrap()
        .iter()
        .any(|issue| issue.as_str().unwrap().contains("singleChoice")));

    let empty = validate_quiz(&quiz_with(Vec::new())).unwrap_err();
    assert_eq!(empty.message, "题库缺少有效题目、选项或答案，请重新生成");

    let duplicate = json!({
        "singleChoice": [],
        "multiChoice": [{
            "question": "以下正确的有",
            "options": {"A": "甲", "B": "乙", "C": "丙", "D": "丁", "E": "戊"},
            "answer": ["A", "A"],
            "explanation": "选项重复。"
        }],
        "trueFalse": [],
        "caseAnalysis": []
    });
    assert!(validate_quiz(&duplicate).is_err());
    let trimmed = json!({
        "singleChoice": [{
            "question": "  动火前应先做什么？  ",
            "options": {"A": "隔离可燃物", "B": "直接点火", "C": "取消监护", "D": "移走消防器材"},
            "answer": "A",
            "explanation": "先隔离可燃物。"
        }],
        "multiChoice": [],
        "trueFalse": [],
        "caseAnalysis": []
    });
    assert_eq!(
        validate_quiz(&trimmed).unwrap().single_choice[0].question,
        "动火前应先做什么？"
    );
}

#[test]
fn outline_duration_allows_exactly_ten_percent() {
    let mut output = prompt_outline();
    output.outline.chapters[0].duration = 20.0;
    output.outline.chapters[1].duration = 13.0;
    assert!(validate_outline(&output, 30).is_ok());
    output.outline.chapters[1].duration = 14.0;
    let error = validate_outline(&output, 30).unwrap_err();
    assert_eq!(
        error.message,
        "各章合计 34 分钟，与培训时长 30 分钟相差超过 10%。"
    );
}

#[test]
fn opening_a_file_does_not_stamp_schema_13() {
    let path = temp_path("fresh");
    let service = TrainingService::open(&path).unwrap();
    assert_eq!(service.schema_version().unwrap(), None);
    let conn = Connection::open(&path).unwrap();
    let settings: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'settings'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(settings, 0);
    let jobs: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'st_training_jobs'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(jobs, 1);
    drop(service);
    remove_db(&path);

    let future = temp_path("future");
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
        Ok(_) => panic!("未来版本的库不应打开"),
    };
    assert_eq!(
        error.message,
        "数据库 schema_version=14 高于当前支持版本 13，拒绝降级"
    );
    remove_db(&future);

    let current = temp_path("current");
    Connection::open(&current)
        .unwrap()
        .execute_batch(
            "CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT);
         INSERT INTO settings (key, value) VALUES ('schema_version', '13');
         CREATE TABLE regulation_files (id TEXT PRIMARY KEY, regulation_name TEXT);",
        )
        .unwrap();
    let service = TrainingService::open(&current).unwrap();
    assert_eq!(service.schema_version().unwrap().as_deref(), Some("13"));
    drop(service);
    let version: String = Connection::open(&current)
        .unwrap()
        .query_row(
            "SELECT value FROM settings WHERE key = 'schema_version'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(version, "13");
    remove_db(&current);
}

#[test]
fn jobs_round_trip_through_sqlite_and_reject_stale_chapters() {
    let (path, mut service) = open_temp("jobs");
    service.set_company_id(Some("co-1".into()));
    seed_company(&path);
    let job = service
        .create_training_job(
            input("动火隔离培训"),
            Some(7),
            Some(TrainingSource::Risk { id: 7 }),
        )
        .unwrap();
    assert_eq!(
        job.source_snapshot.as_ref().unwrap().source,
        TrainingSource::Risk { id: 7 }
    );
    assert_eq!(
        job.source_snapshot.as_ref().unwrap().description,
        "作业活动：动火检修；事故类型：火灾"
    );
    drop(service);
    let mut service = TrainingService::open(&path).unwrap();
    let loaded = service.training_job(&job.id).unwrap().unwrap();
    assert_eq!(loaded.input.topic, "动火隔离培训");
    assert_eq!(loaded.source_risk_item_id, Some(7));

    let outline = prompt_outline();
    let saved = service
        .update_training_job(
            &job.id,
            JobPatch {
                expected_outline_revision: Some(0),
                stage3_output: Some(outline.clone()),
                status: Some(JobStatus::Paused),
                ..JobPatch::default()
            },
        )
        .unwrap();
    let stale = service.save_training_chapter(
        &job.id,
        0,
        saved.outline_revision + 1,
        &serde_json::from_str(&chapter_json("隔离可燃物")).unwrap(),
    );
    assert_eq!(
        stale.unwrap_err().message,
        "培训大纲已变更，请刷新任务后重试"
    );
    assert!(service
        .training_job(&job.id)
        .unwrap()
        .unwrap()
        .chapter_checkpoints
        .is_none());

    let chapter = service
        .save_training_chapter(
            &job.id,
            0,
            saved.outline_revision,
            &serde_json::from_str(&chapter_json("隔离可燃物")).unwrap(),
        )
        .unwrap();
    let again = service
        .save_training_chapter(
            &job.id,
            0,
            saved.outline_revision,
            &serde_json::from_str(&chapter_json("别的内容")).unwrap(),
        )
        .unwrap();
    assert_eq!(again.updated_at, chapter.updated_at);
    assert_eq!(
        again.chapter_checkpoints.as_ref().unwrap()[&0].key_message,
        "隔离可燃物"
    );
    let blocked = service.update_training_job(
        &job.id,
        JobPatch {
            stage4_output: Some(prompt_stage4()),
            ..JobPatch::default()
        },
    );
    assert_eq!(
        blocked.unwrap_err().message,
        "请按章节保存当前大纲的培训内容"
    );

    let mut revised = outline;
    revised.outline.chapters[0].title = "重新核对可燃物隔离".into();
    let before = service.training_job(&job.id).unwrap().unwrap();
    let after = service
        .update_training_job(
            &job.id,
            JobPatch {
                expected_outline_revision: Some(before.outline_revision),
                stage: Some(3),
                status: Some(JobStatus::Paused),
                stage3_output: Some(revised),
                ..JobPatch::default()
            },
        )
        .unwrap();
    assert_eq!(after.outline_revision, before.outline_revision + 1);
    assert!(after.stage4_output.is_none());
    assert!(after.stage5_outputs.is_none());
    assert!(after.chapter_checkpoints.is_none());
    drop(service);
    remove_db(&path);
}

#[test]
fn training_package_uses_real_rows_and_keeps_revision_conflicts() {
    let (path, mut service) = open_temp("flow");
    service.set_company_id(Some("co-1".into()));
    service.set_export_path("培训验收材料.zip");
    seed_company(&path);
    service.set_prefill(Some(TrainingSource::Risk { id: 7 }));
    let mut model = Scripted {
        replies: vec![
            Ok(r#"{"objectives":["能够核对隔离"],"knowledgePoints":["动火隔离"],"searchKeywords":["动火"]}"#.into()),
            Ok(r#"{"outline":{"chapters":[{"title":"隔离可燃物","duration":30,"objectives":["能够执行"],"keyPoints":["隔离可燃物"],"interaction":"现场演示与复盘"},{"title":"确认现场监护","duration":30,"objectives":["能够执行"],"keyPoints":["确认现场监护"],"interaction":"现场演示与复盘"}]}}"#.into()),
            Ok(chapter_json("隔离可燃物")),
            Err(TrainingError::invalid("第二章生成失败")),
            Ok(chapter_json("确认现场监护")),
            Ok(quiz_with(vec![single_question("动火前应先做什么？")]).to_string()),
        ],
        prompts: Vec::new(),
    };
    service
        .start_training(&mut model, input("动火隔离培训"))
        .unwrap();
    let created = service
        .training_jobs()
        .unwrap()
        .into_iter()
        .find(|job| job.input.topic == "动火隔离培训")
        .unwrap();
    assert_eq!(
        created.source_snapshot.as_ref().unwrap().source,
        TrainingSource::Risk { id: 7 }
    );
    assert!(created.stage1_output.is_some());

    let preview = service.preview_regulation_scope("2025-12-31").unwrap();
    let scope = RegulationScopeInput {
        as_of: "2025-12-31".into(),
        file_ids: vec!["file-1".into()],
        revision: preview.revision,
        reason: None,
    };
    assert!(service
        .run_stage(&mut model, &created.id, 2, Some(&scope))
        .unwrap());
    let sourced = service.training_job(&created.id).unwrap().unwrap();
    let stage2 = sourced.stage2_output.as_ref().unwrap();
    assert_eq!(
        stage2.regulation_scope.as_ref().unwrap().as_of,
        "2025-12-31"
    );
    assert_eq!(
        stage2.regulation_scope.as_ref().unwrap().files[0].file_id,
        "file-1"
    );
    assert!(stage2
        .regulations
        .iter()
        .any(|item| item.article_id.as_deref() == Some("article-1")
            && item.regulation_file_id.as_deref() == Some("file-1")
            && item.summary.contains(REFERENCE)
            && item.content_hash.as_deref() == Some(REFERENCE_HASH)));
    assert!(stage2
        .regulations
        .iter()
        .all(|item| item.article_id.as_deref() != Some("decoy")));
    assert!(sourced.stage1_output.is_some());

    assert!(service.run_stage(&mut model, &created.id, 3, None).unwrap());
    assert_eq!(
        service
            .training_job(&created.id)
            .unwrap()
            .unwrap()
            .stage3_output
            .as_ref()
            .unwrap()
            .outline
            .chapters
            .len(),
        2
    );
    assert!(service.run_stage(&mut model, &created.id, 4, None).unwrap());
    let failed = service.training_job(&created.id).unwrap().unwrap();
    assert_eq!(failed.status, JobStatus::Failed);
    assert_eq!(
        failed.chapter_checkpoints.as_ref().unwrap()[&0].key_message,
        "隔离可燃物"
    );
    assert!(failed
        .chapter_checkpoints
        .as_ref()
        .unwrap()
        .get(&1)
        .is_none());

    let retry_at = model.prompts.len();
    assert!(service.run_stage(&mut model, &created.id, 4, None).unwrap());
    assert_eq!(model.prompts.len() - retry_at, 1);
    assert!(model.prompts.last().unwrap().contains("确认现场监护"));
    assert_eq!(
        service
            .training_job(&created.id)
            .unwrap()
            .unwrap()
            .stage4_output
            .as_ref()
            .unwrap()
            .chapters
            .len(),
        2
    );

    assert!(service.run_stage(&mut model, &created.id, 5, None).unwrap());
    let exported = service.training_job(&created.id).unwrap().unwrap();
    assert_eq!(
        exported
            .stage5_outputs
            .as_ref()
            .unwrap()
            .package_path
            .as_deref(),
        Some("培训验收材料.zip")
    );
    let files = unzip(service.last_package().unwrap());
    let quiz: Value = serde_json::from_slice(&files["题库.json"]).unwrap();
    assert_eq!(quiz["singleChoice"][0]["answer"], "A");
    let script = String::from_utf8(files["讲稿.md"].clone()).unwrap();
    assert!(script.contains("讲师请演示核对方法"));
    assert!(script.contains("法规依据日期：2025\\-12\\-31"));
    let deck = unzip(&files["课件.pptx"]);
    let slide1 = String::from_utf8(deck["ppt/slides/slide1.xml"].clone()).unwrap();
    assert!(slide1.contains("<a:t>动火隔离培训</a:t>"));
    assert!(deck.iter().any(
        |(name, bytes)| name.starts_with("ppt/notesSlides/notesSlide")
            && String::from_utf8_lossy(bytes).contains("讲师请演示核对方法")
    ));

    let mut revised = exported.stage3_output.clone().unwrap();
    revised.outline.chapters[0].title = "重新核对可燃物隔离".into();
    service
        .update_training_job(
            &exported.id,
            JobPatch {
                expected_outline_revision: Some(exported.outline_revision),
                stage: Some(3),
                status: Some(JobStatus::Paused),
                stage3_output: Some(revised),
                ..JobPatch::default()
            },
        )
        .unwrap();
    let cleared = service.training_job(&exported.id).unwrap().unwrap();
    assert_eq!(cleared.outline_revision, exported.outline_revision + 1);
    assert!(cleared.stage4_output.is_none());
    assert!(cleared.stage5_outputs.is_none());
    assert!(cleared
        .chapter_checkpoints
        .as_ref()
        .map(|items| items.is_empty())
        .unwrap_or(true));
    drop(service);
    let reopened = TrainingService::open(&path).unwrap();
    let persisted = reopened.training_job(&exported.id).unwrap().unwrap();
    assert!(persisted.stage4_output.is_none());
    assert_eq!(persisted.outline_revision, exported.outline_revision + 1);
    drop(reopened);
    remove_db(&path);
}
