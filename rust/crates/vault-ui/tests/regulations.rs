use std::fs;
use std::path::PathBuf;
use std::sync::Once;

use vault_ui::{drive_frame, ManualJudgment, ShellModel};

fn enable_test_mode() {
    static ONCE: Once = Once::new();
    ONCE.call_once(|| std::env::set_var("COMPLIANCE_VAULT_TEST_MODE", "1"));
}

fn sandbox() -> PathBuf {
    enable_test_mode();
    let path = std::env::temp_dir().join(format!(
        "cv-reg-ui-{}-{}",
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
    shell.form.name = "合成版本验收企业".into();
    shell.form.industry = "制造业".into();
    shell.form.base_path = root.join("companies").to_string_lossy().into_owned();
    shell.submit_create().unwrap();
    shell.ensure_compliance_loaded();
}

#[test]
fn version_window_links_reviews_and_saves_metadata() {
    let root = sandbox();
    let mut shell = ShellModel::boot(&root).unwrap();
    company(&mut shell, &root);
    let old = shell.create_regulation("合成设备检修规程", None).unwrap();
    let old_first = shell
        .create_article("第一条", "开展设备检修前，应当切断电源。")
        .unwrap();
    shell.create_article("第二条", "应记录检修情况。").unwrap();
    shell.create_article("第三条", "旧版记录要求。").unwrap();
    shell.judge(&old_first, ManualJudgment::Compliant).unwrap();

    let newer = shell.create_regulation("合成设备检修规程", None).unwrap();
    let new_first = shell
        .create_article("第一条", "开展设备检修前，应当切断电源、加锁并验电。")
        .unwrap();
    shell.create_article("第二条", "应记录检修情况。").unwrap();
    shell
        .create_article("第四条", "完成后核对作业区域。")
        .unwrap();

    shell
        .link_versions(&old, &newer, "2022 版", "2026 版")
        .unwrap();
    assert_eq!(shell.unchanged_count(), 1);
    let mut kinds = shell
        .version_changes()
        .iter()
        .map(|change| change.kind.as_str().to_string())
        .collect::<Vec<_>>();
    kinds.sort();
    assert_eq!(kinds, ["added", "changed", "removed"]);

    let changed = shell.version_change_id("changed").unwrap();
    shell.select_version_change(&changed).unwrap();
    assert_eq!(
        shell.selected_before_content(),
        vec!["开展设备检修前，应当切断电源。".to_string()]
    );
    assert_eq!(
        shell.selected_after_content(),
        vec!["开展设备检修前，应当切断电源、加锁并验电。".to_string()]
    );
    assert!(shell
        .selected_impact_kinds()
        .iter()
        .any(|kind| kind == "assessment"));

    shell.set_review_note("已核对新增加锁和验电要求，安排更新培训。");
    shell.mark_selected_reviewed().unwrap();
    assert_eq!(shell.review_status().as_deref(), Some("reviewed"));
    assert_eq!(
        shell.review_note_saved().as_deref(),
        Some("已核对新增加锁和验电要求，安排更新培训。")
    );

    shell.begin_metadata_edit(&newer);
    shell.set_metadata_draft("2026 版", "检修规程〔2026〕1号", "全国", "in_force", "");
    shell.save_metadata_draft().unwrap();
    assert_eq!(
        shell.version_document_number(&newer).as_deref(),
        Some("检修规程〔2026〕1号")
    );
    assert_eq!(
        shell.version_legal_status(&newer).as_deref(),
        Some("in_force")
    );

    shell
        .open_version_article(&newer, Some(&new_first))
        .unwrap();
    assert_eq!(shell.selected_article_id(), Some(new_first.as_str()));

    shell.open_versions();
    drive_frame(&mut shell, 1280.0, 800.0);
    let painted = shell.painted_version_lines().join("\n");
    for text in [
        "关联法规版本",
        "条款差异",
        "差异列表",
        "旧版条款",
        "新版条款",
        "引用影响",
        "条款评价",
        "复核说明",
        "已复核",
        "版本历史",
        "文号：检修规程〔2026〕1号",
        "法律效力：有效",
        "开展设备检修前，应当切断电源、加锁并验电。",
    ] {
        assert!(painted.contains(text), "{text} missing from {painted}");
    }
}

#[test]
fn scope_dialog_requires_confirmation_for_contradictory_dates() {
    let root = sandbox();
    let mut shell = ShellModel::boot(&root).unwrap();
    company(&mut shell, &root);
    let repealed = shell.create_regulation("已废止规程", None).unwrap();
    let pending = shell.create_regulation("尚未生效规程", None).unwrap();
    let conflict = shell.create_regulation("矛盾规程", None).unwrap();
    let current = shell.create_regulation("现行规程", None).unwrap();
    shell
        .set_regulation_dates(&repealed, Some("2010-01-01"), Some("2010-06-01"))
        .unwrap();
    shell
        .set_regulation_dates(&pending, Some("2020-01-01"), Some("2999-01-01"))
        .unwrap();
    shell
        .set_regulation_dates(&conflict, Some("2024-01-01"), Some("2020-01-01"))
        .unwrap();
    shell
        .set_regulation_dates(&current, Some("2020-01-01"), Some("2020-06-01"))
        .unwrap();
    shell
        .link_versions(&repealed, &pending, "已废止", "尚未生效")
        .unwrap();
    shell.begin_metadata_edit(&repealed);
    shell.set_metadata_draft("已废止", "", "", "repealed", "2021-01-01");
    shell.save_metadata_draft().unwrap();
    shell.begin_metadata_edit(&pending);
    shell.set_metadata_draft("尚未生效", "", "", "not_yet_effective", "");
    shell.save_metadata_draft().unwrap();

    shell.set_scope_clock_day("2026-12-21");
    shell.open_scope_for_report();
    shell.set_scope_as_of("2024-06-01").unwrap();
    assert_eq!(
        shell.scope_disposition(&current).as_deref(),
        Some("recommended")
    );
    assert_eq!(
        shell.scope_disposition(&conflict).as_deref(),
        Some("needs_confirmation")
    );
    assert!(shell.scope_explanation(&conflict).unwrap().contains("矛盾"));
    assert_eq!(
        shell.scope_disposition(&pending).as_deref(),
        Some("excluded")
    );
    assert!(shell
        .scope_explanation(&pending)
        .unwrap()
        .contains("尚未生效"));
    assert_eq!(
        shell.scope_disposition(&repealed).as_deref(),
        Some("excluded")
    );
    assert!(shell.scope_explanation(&repealed).unwrap().contains("失效"));
    assert_eq!(
        shell.scope_summary_line(),
        "尚未生效 1 · 已废止 1 · 日期矛盾需确认 1"
    );

    shell.toggle_scope_file(&conflict, true);
    assert!(shell.scope_needs_reason());
    assert!(!shell.scope_can_confirm());
    drive_frame(&mut shell, 1100.0, 760.0);
    let painted = shell.painted_scope_lines().join("\n");
    for text in [
        "选择法规依据",
        "法规依据日期",
        "尚未生效 1 · 已废止 1 · 日期矛盾需确认 1",
        "建议纳入",
        "建议排除",
        "待确认",
        "日期矛盾需确认",
        "选用理由（必填）",
        "确认范围并继续",
    ] {
        assert!(painted.contains(text), "{text} missing from {painted}");
    }

    let error = shell.confirm_scope().unwrap_err();
    assert_eq!(error.code, "CONFIRMATION_REQUIRED");
    assert!(error.message.contains("依据"));
    assert!(shell.scope_open());

    shell.toggle_scope_file(&conflict, false);
    assert!(shell.scope_can_confirm());
    shell.confirm_scope().unwrap();
    let first = shell.active_report().unwrap().content.clone();
    assert!(first.contains("法规依据截至日期：2024-06-01"));
    assert!(first.contains(&current));
    assert!(!first.contains(&conflict));

    shell.open_scope_for_report();
    shell.set_scope_as_of("2024-06-01").unwrap();
    shell.toggle_scope_file(&conflict, true);
    shell.set_scope_reason("核对过渡安排，保留旧规程作为本次比较依据。");
    shell.confirm_scope().unwrap();
    let second = shell.active_report().unwrap().content.clone();
    assert!(second.contains("法规依据截至日期：2024-06-01"));
    assert!(second.contains("核对过渡安排，保留旧规程作为本次比较依据。"));
    assert!(second.contains(&current));
    assert!(second.contains(&conflict));
    assert!(shell
        .saved_reports()
        .iter()
        .any(|report| report.content == first));
}

#[test]
fn version_history_refuses_regulation_delete_with_the_original_sentence() {
    let root = sandbox();
    let mut shell = ShellModel::boot(&root).unwrap();
    company(&mut shell, &root);
    let old = shell.create_regulation("合成设备检修规程", None).unwrap();
    shell
        .create_article("第一条", "开展设备检修前，应当切断电源。")
        .unwrap();
    let newer = shell.create_regulation("合成设备检修规程", None).unwrap();
    shell
        .create_article("第一条", "开展设备检修前，应当切断电源、加锁并验电。")
        .unwrap();
    shell
        .link_versions(&old, &newer, "2022 版", "2026 版")
        .unwrap();
    shell.toggle_file_selection(&old);
    let error = shell.delete_selected_regulations().unwrap_err();
    assert_eq!(error.message, "该法规已纳入版本历史，不能删除。");
    assert!(shell.regulations().iter().any(|file| file.id == old));
}

#[test]
fn version_citation_impact_shows_the_training_task_name() {
    let root = sandbox();
    let mut shell = ShellModel::boot(&root).unwrap();
    company(&mut shell, &root);
    let old = shell.create_regulation("合成设备检修规程", None).unwrap();
    let old_first = shell
        .create_article("第一条", "开展设备检修前，应当切断电源。")
        .unwrap();
    shell.judge(&old_first, ManualJudgment::Compliant).unwrap();
    let newer = shell.create_regulation("合成设备检修规程", None).unwrap();
    shell
        .create_article("第一条", "开展设备检修前，应当切断电源、加锁并验电。")
        .unwrap();

    shell.open_training_module();
    shell.ensure_training_loaded();
    let data_path = PathBuf::from(shell.active_company().unwrap().data_path);
    let conn = rusqlite::Connection::open(data_path.join("compliance-vault.db")).unwrap();
    conn.execute(
        "INSERT INTO st_training_jobs(id, created_at, updated_at, input, stage, status, stage2_output)
         VALUES ('training-1', 1, 1, ?1, 2, 'paused', ?2)",
        rusqlite::params![
            r#"{"topic":"检修断电培训","audience":"operator","duration":30}"#,
            format!(
                r#"{{"regulations":[{{"name":"合成设备检修规程","article":"第一条","summary":"开展设备检修前，应当切断电源。","articleId":"{old_first}","contentHash":"abc"}}],"accidentCases":[],"standards":[],"structureNotes":[]}}"#
            ),
        ],
    )
    .unwrap();

    shell
        .link_versions(&old, &newer, "2022 版", "2026 版")
        .unwrap();
    let changed = shell.version_change_id("changed").unwrap();
    shell.select_version_change(&changed).unwrap();
    assert!(shell
        .selected_impact_kinds()
        .iter()
        .any(|kind| kind == "training"));
    shell.open_versions();
    drive_frame(&mut shell, 1280.0, 800.0);
    let painted = shell.painted_version_lines().join("\n");
    assert!(
        painted.contains("检修断电培训"),
        "training task name missing from {painted}"
    );
    assert!(painted.contains("培训任务"), "{painted}");
}
