use std::fs;
use std::path::PathBuf;
use std::sync::Once;

use vault_ui::{drive_frame, ManualJudgment, Screen, SearchHit, ShellModel, SCORE_DISCLAIMER};

fn enable_test_mode() {
    static ONCE: Once = Once::new();
    ONCE.call_once(|| std::env::set_var("COMPLIANCE_VAULT_TEST_MODE", "1"));
}

fn sandbox() -> PathBuf {
    enable_test_mode();
    let path = std::env::temp_dir().join(format!(
        "cv-workbench-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    fs::create_dir_all(&path).unwrap();
    path
}

#[test]
fn record_judge_and_search_from_the_company_window() {
    let root = sandbox();
    let mut shell = ShellModel::boot(&root).unwrap();
    shell.form.name = "甲公司".into();
    shell.form.industry = "制造业".into();
    shell.form.base_path = root.join("companies").to_string_lossy().into_owned();
    shell.submit_create().unwrap();
    assert_eq!(shell.screen(), Screen::Ready);
    assert_eq!(shell.schema_version().as_deref(), Some("13"));
    assert!(!shell.embedding_available());
    assert!(shell.embedding_reason().contains("本地向量推理不可用"));
    assert_eq!(shell.score_disclaimer(), SCORE_DISCLAIMER);

    shell.ensure_compliance_loaded();
    let category = shell
        .category_choices()
        .into_iter()
        .find(|choice| choice.name == "消防类")
        .expect("seeded category");
    shell
        .create_regulation("安全生产法", Some(&category.id))
        .unwrap();
    assert_eq!(shell.regulations()[0].name, "安全生产法");
    assert_eq!(
        shell.regulations()[0].category_name.as_deref(),
        Some("消防类")
    );

    let first = shell
        .create_article("第一条", "动火作业必须办理许可")
        .unwrap();
    let second = shell
        .create_article("第二条", "动火作业应当办理作业许可")
        .unwrap();
    assert_eq!(shell.article_status_label(&first), Some("未判定"));
    assert_eq!(shell.regulations()[0].article_count, 2);

    shell.judge(&first, ManualJudgment::Compliant).unwrap();
    assert_eq!(shell.article_status_label(&first), Some("合规"));
    assert!(!shell.non_compliance_open());

    shell.judge(&second, ManualJudgment::NotApplicable).unwrap();
    assert_eq!(shell.article_status_label(&second), Some("不适用"));
    shell.judge(&second, ManualJudgment::Unassessed).unwrap();
    assert_eq!(shell.article_status_label(&second), Some("未判定"));
    shell.judge(&second, ManualJudgment::NonCompliant).unwrap();
    assert!(shell.non_compliance_open());
    assert_eq!(shell.article_status_label(&second), Some("未判定"));
    let rejected = shell.confirm_non_compliance().unwrap_err();
    assert_eq!(rejected.message, "请填写不合规情况描述");
    shell.set_non_compliance_description("未办理许可");
    shell.confirm_non_compliance().unwrap();
    assert!(!shell.non_compliance_open());
    assert_eq!(shell.article_status_label(&second), Some("不合规"));
    assert_eq!(
        shell.non_compliance_description(&second).as_deref(),
        Some("未办理许可")
    );

    shell.set_search_query("动火");
    shell.search().unwrap();
    let mut found = shell.search_result_ids();
    found.sort();
    let mut expected = vec![first.clone(), second.clone()];
    expected.sort();
    assert_eq!(found, expected);

    shell.select_article(&second).unwrap();
    let overlap = shell
        .keyword_hits()
        .iter()
        .find(|hit| hit.article_id == first)
        .expect("keyword hit");
    assert!(overlap.score > 0);
    assert_eq!(
        overlap.overlap_label(),
        format!("文本重合 {}%", overlap.score)
    );
    assert!(overlap.overlap_label().contains("文本重合"));
    assert!(!overlap.overlap_label().contains("合规概率"));
    assert!(shell.conclusion_absent());
    assert!(shell
        .reasoning_lines()
        .iter()
        .any(|line| line.contains("不是合规概率")));
    assert_eq!(shell.article_status_label(&second), Some("不合规"));

    shell.probe_embedding();
    assert!(!shell.embedding_available());
    assert_eq!(shell.embedding_code(), Some("MODEL_UNAVAILABLE"));

    let ticket = shell.navigation_ticket();
    shell.select_article(&first).unwrap();
    let dropped = shell.commit_search(
        ticket.clone(),
        vec![SearchHit {
            article_id: "stale".into(),
            regulation_file_id: shell.regulations()[0].id.clone(),
            regulation_name: "安全生产法".into(),
            article_number: "第九十九条".into(),
            snippet: "过期结果".into(),
            score: None,
        }],
    );
    assert!(!dropped);
    assert!(!shell.search_result_ids().iter().any(|id| id == "stale"));
    assert_eq!(
        shell
            .complete_navigation(&ticket, &shell.regulations()[0].id, &second)
            .unwrap(),
        false
    );
    assert_eq!(shell.selected_article_id(), Some(first.as_str()));

    drive_frame(&mut shell, 1280.0, 800.0);
    assert_eq!(shell.screen(), Screen::Ready);
    drop(shell);

    let mut again = ShellModel::boot(&root).unwrap();
    again.reload_compliance().unwrap();
    assert_eq!(again.article_status_label(&first), Some("合规"));
    assert_eq!(again.article_status_label(&second), Some("不合规"));
    assert_eq!(
        again.non_compliance_description(&second).as_deref(),
        Some("未办理许可")
    );
    assert!(!again.embedding_available());
    fs::remove_dir_all(root).unwrap();
}
