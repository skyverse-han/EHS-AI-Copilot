use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Once;
use std::time::{Duration, Instant};

use crate::drive_frame;
use crate::model::ShellModel;
use crate::ManualJudgment;

fn enable_test_mode() {
    static ONCE: Once = Once::new();
    ONCE.call_once(|| std::env::set_var("COMPLIANCE_VAULT_TEST_MODE", "1"));
}

fn sandbox() -> PathBuf {
    enable_test_mode();
    let path = std::env::temp_dir().join(format!(
        "cv-library-gaps-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    fs::create_dir_all(&path).unwrap();
    path
}

fn company(shell: &mut ShellModel, root: &Path) {
    shell.form.name = "接线验收企业".into();
    shell.form.industry = "制造业".into();
    shell.form.base_path = root.join("companies").to_string_lossy().into_owned();
    shell.submit_create().unwrap();
    shell.ensure_compliance_loaded();
}

fn db_path(shell: &ShellModel) -> PathBuf {
    PathBuf::from(shell.active_company().unwrap().data_path).join("compliance-vault.db")
}

fn wait_for(path_exists: impl Fn() -> bool, timeout: Duration) -> bool {
    let start = Instant::now();
    while start.elapsed() < timeout {
        if path_exists() {
            return true;
        }
        std::thread::sleep(Duration::from_millis(40));
    }
    path_exists()
}

fn vault_has_markdown(vault: &Path, needle: &str) -> bool {
    let regulations = vault.join("regulations");
    let Ok(entries) = fs::read_dir(regulations) else {
        return false;
    };
    for entry in entries.flatten() {
        if let Ok(text) = fs::read_to_string(entry.path()) {
            if text.contains(needle) {
                return true;
            }
        }
    }
    false
}

#[test]
fn import_classifies_a_fire_regulation() {
    let root = sandbox();
    let mut shell = ShellModel::boot(&root).unwrap();
    company(&mut shell, &root);

    let pdf = vault_docs::simple_pdf("第一条 消防设施应当保持完好。\n第二条 疏散通道应当畅通。");
    shell.import_bytes("消防管理规定.pdf", &pdf).unwrap();
    shell.set_review_name("消防管理规定");
    let file_id = shell.commit_import().unwrap();
    assert_eq!(
        shell.regulations()[0].category_name.as_deref(),
        Some("消防类")
    );
    let conn = rusqlite::Connection::open(db_path(&shell)).unwrap();
    let (category_id, confidence, manual): (Option<String>, Option<f64>, i64) = conn
        .query_row(
            "SELECT category_id, category_confidence, category_manually_set FROM regulation_files WHERE id = ?",
            [&file_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .unwrap();
    assert_eq!(category_id.as_deref(), Some("cat-safety-fire"));
    assert!(confidence.unwrap_or(0.0) > 0.0);
    assert_eq!(manual, 0);

    let category = shell
        .category_choices()
        .into_iter()
        .find(|choice| choice.name == "环保类")
        .expect("seeded category");
    let manual_id = shell
        .create_regulation("手工指定分类的法规", Some(&category.id))
        .unwrap();
    let (picked, picked_confidence, picked_manual): (Option<String>, Option<f64>, i64) = conn
        .query_row(
            "SELECT category_id, category_confidence, category_manually_set FROM regulation_files WHERE id = ?",
            [&manual_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .unwrap();
    assert_eq!(picked.as_deref(), Some(category.id.as_str()));
    assert_eq!(picked_confidence, None);
    assert_eq!(picked_manual, 1);

    let auto_id = shell.create_regulation("消防管理规定", None).unwrap();
    let (auto_category, auto_confidence, auto_manual): (Option<String>, Option<f64>, i64) = conn
        .query_row(
            "SELECT category_id, category_confidence, category_manually_set FROM regulation_files WHERE id = ?",
            [&auto_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .unwrap();
    assert_eq!(auto_category.as_deref(), Some("cat-safety-fire"));
    assert!(auto_confidence.unwrap_or(0.0) > 0.0);
    assert_eq!(auto_manual, 0);
}

#[test]
fn judgment_debounces_vault_markdown() {
    let root = sandbox();
    let mut shell = ShellModel::boot(&root).unwrap();
    company(&mut shell, &root);
    shell.create_regulation("安全生产法", None).unwrap();
    let article = shell
        .create_article("第一条", "动火作业必须办理许可")
        .unwrap();
    let vault = root.join("vault-out");
    shell
        .set_vault_directory(&vault.display().to_string())
        .unwrap();
    shell.judge(&article, ManualJudgment::Compliant).unwrap();
    std::thread::sleep(Duration::from_millis(250));
    assert!(
        !vault_has_markdown(&vault, "动火作业必须办理许可"),
        "判定后应等待防抖，而不是立刻写出"
    );
    assert!(
        wait_for(
            || vault_has_markdown(&vault, "## 第一条 - 合规"),
            Duration::from_secs(4)
        ),
        "判定后的 Vault Markdown 没有在延迟后出现"
    );
}

#[test]
fn noncompliant_article_opens_an_article_remediation_ticket() {
    let root = sandbox();
    let mut shell = ShellModel::boot(&root).unwrap();
    company(&mut shell, &root);
    shell.create_regulation("动火作业安全规程", None).unwrap();
    let article = shell
        .create_article("第一条", "动火作业必须办理许可")
        .unwrap();
    shell.judge(&article, ManualJudgment::NonCompliant).unwrap();
    shell.set_non_compliance_description("现场未办理许可");
    shell.confirm_non_compliance().unwrap();
    shell.select_article(&article).unwrap();
    shell.open_article_remediation().unwrap();
    drive_frame(&mut shell, 1200.0, 800.0);
    assert!(shell.article_remediation_open());
    shell.desk.article_rem_title = "补办动火许可".into();
    shell.desk.article_rem_description = "现场未办理许可".into();
    shell.desk.article_rem_person = "张三".into();
    shell.desk.article_rem_deadline = "2026-12-31".into();
    shell.desk.article_rem_plan = "立即停工并补办许可".into();
    shell.desk.article_rem_actor = "李四".into();
    let order_id = shell.create_article_remediation().unwrap();
    assert!(!shell.article_remediation_open());
    let conn = rusqlite::Connection::open(db_path(&shell)).unwrap();
    let (source_kind, source_id): (String, String) = conn
        .query_row(
            "SELECT source_kind, source_id FROM remediation_orders WHERE id = ?",
            [&order_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(source_kind, "article");
    assert_eq!(source_id, article);
}

#[test]
fn reasoning_panel_generates_and_skips_a_suggestion() {
    let root = sandbox();
    let mut shell = ShellModel::boot(&root).unwrap();
    company(&mut shell, &root);
    shell.create_regulation("安全生产法", None).unwrap();
    let cited = shell
        .create_article("第一条", "动火作业必须办理许可")
        .unwrap();
    shell.judge(&cited, ManualJudgment::Compliant).unwrap();
    let target = shell
        .create_article("第二条", "动火作业应当办理作业许可")
        .unwrap();
    shell.select_article(&target).unwrap();
    let log_id = shell.generate_selected_reasoning().unwrap();
    assert!(shell
        .reasoning_logs()
        .iter()
        .any(|log| log.id == log_id && log.user_action.is_none()));
    drive_frame(&mut shell, 1200.0, 800.0);
    shell.skip_selected_reasoning(&log_id).unwrap();
    assert_eq!(
        shell
            .reasoning_logs()
            .iter()
            .find(|log| log.id == log_id)
            .and_then(|log| log.user_action.as_deref()),
        Some("skipped")
    );
    assert_eq!(shell.article_status_label(&target), Some("未判定"));
}
