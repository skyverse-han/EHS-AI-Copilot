use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Once;

use rusqlite::Connection;
use vault_db::init_database;
use vault_session::{CompanyRuntime, CompanyStore, NewCompany};

fn enable_test_mode() {
    static ONCE: Once = Once::new();
    ONCE.call_once(|| std::env::set_var("COMPLIANCE_VAULT_TEST_MODE", "1"));
}

fn sandbox(prefix: &str) -> PathBuf {
    enable_test_mode();
    let path = std::env::temp_dir().join(format!(
        "{prefix}-{}-{}",
        std::process::id(),
        std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()
    ));
    fs::create_dir_all(&path).unwrap();
    path
}

fn new_company(name: &str, base: &Path) -> NewCompany {
    NewCompany {
        name: name.into(),
        industry: String::new(),
        contact_person: String::new(),
        contact_email: String::new(),
        base_path: Some(base.to_string_lossy().into_owned()),
    }
}

fn booted_active(root: &Path) -> (CompanyRuntime, vault_session::CompanyInfo) {
    let user_data = root.join("userData");
    fs::create_dir_all(&user_data).unwrap();
    let store = CompanyStore::new(&user_data);
    let active = store.create_company(&new_company("active", &root.join("companies"))).unwrap();
    init_database(Path::new(&active.data_path)).unwrap();
    let runtime = CompanyRuntime::boot(&user_data).unwrap();
    runtime.reinitialize_session(Some(active.id.clone()), 0).unwrap();
    (runtime, active)
}

#[test]
fn moving_the_active_company_makes_the_old_vault_path_dynamic() {
    let root = sandbox("cv-company-vault-move");
    let (mut runtime, active) = booted_active(&root);
    let legacy = Path::new(&active.data_path).join("vault");
    runtime.set_vault_path_raw(&legacy.to_string_lossy()).unwrap();
    let moved = runtime.update_data_path(&active.id, &root.join("moved").to_string_lossy()).unwrap();
    assert_eq!(runtime.db_data_path().unwrap(), Path::new(&moved.data_path));
    assert_eq!(runtime.vault_path().unwrap(), Path::new(&moved.data_path).join("vault"));
    assert_eq!(runtime.vault_path_raw().unwrap().as_deref(), Some(""));
    assert_eq!(runtime.session().revision, 1);
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn failed_open_rolls_back_the_directory_and_keeps_the_revision() {
    let root = sandbox("cv-company-vault-rollback");
    let (mut runtime, active) = booted_active(&root);
    runtime.set_vault_path_raw(&Path::new(&active.data_path).join("vault").to_string_lossy()).unwrap();
    let blocker = root.join("moved").join(Path::new(&active.data_path).file_name().unwrap());
    fs::create_dir_all(blocker.parent().unwrap()).unwrap();
    fs::write(&blocker, "occupied").unwrap();
    let error = runtime.update_data_path(&active.id, &root.join("moved").to_string_lossy()).unwrap_err();
    assert!(error.to_string().contains("已存在"), "{error}");
    assert_eq!(runtime.active_company().unwrap().unwrap().data_path, active.data_path);
    assert_eq!(runtime.db_data_path().unwrap(), Path::new(&active.data_path));
    assert_eq!(runtime.vault_path().unwrap(), Path::new(&active.data_path).join("vault"));
    assert_eq!(runtime.session().revision, 0);
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn target_open_failure_after_a_move_rolls_back() {
    let root = sandbox("cv-company-open-fail");
    let (mut runtime, active) = booted_active(&root);
    runtime
        .set_vault_path_raw(&Path::new(&active.data_path).join("vault").to_string_lossy())
        .unwrap();
    runtime.fail_next_database_open();
    let error = runtime.update_data_path(&active.id, &root.join("moved").to_string_lossy()).unwrap_err();
    assert_eq!(error.to_string(), "target-open-failed");
    assert_eq!(runtime.active_company().unwrap().unwrap().data_path, active.data_path);
    assert_eq!(runtime.db_data_path().unwrap(), Path::new(&active.data_path));
    assert_eq!(runtime.vault_path().unwrap(), Path::new(&active.data_path).join("vault"));
    assert_eq!(runtime.session().revision, 0);
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn inactive_company_without_a_database_can_move() {
    let root = sandbox("cv-company-inactive");
    let (mut runtime, active) = booted_active(&root);
    let second = runtime.config().create_company(&new_company("never-opened", &root.join("companies"))).unwrap();
    assert!(!Path::new(&second.data_path).join("compliance-vault.db").exists());
    let moved = runtime.update_data_path(&second.id, &root.join("moved").to_string_lossy()).unwrap();
    assert!(Path::new(&moved.data_path).exists());
    assert_eq!(runtime.active_company().unwrap().unwrap().id, active.id);
    assert_eq!(runtime.db_data_path().unwrap(), Path::new(&active.data_path));
    assert_eq!(runtime.session().revision, 0);
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn legacy_database_without_settings_moves_and_external_vault_is_kept() {
    let root = sandbox("cv-company-legacy");
    let (mut runtime, active) = booted_active(&root);
    let legacy = runtime.config().create_company(&new_company("legacy", &root.join("companies"))).unwrap();
    let database = Connection::open(Path::new(&legacy.data_path).join("compliance-vault.db")).unwrap();
    database.execute_batch("CREATE TABLE old_data (id TEXT)").unwrap();
    drop(database);
    runtime.update_data_path(&legacy.id, &root.join("moved").to_string_lossy()).unwrap();
    let custom = root.join("external-vault");
    runtime.set_vault_path_raw(&custom.to_string_lossy()).unwrap();
    runtime.update_data_path(&active.id, &root.join("moved").to_string_lossy()).unwrap();
    assert_eq!(runtime.vault_path().unwrap(), custom);
    assert_eq!(runtime.config().read().unwrap().active_company_id.as_deref(), Some(active.id.as_str()));
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn creating_a_company_survives_restart_and_stale_tasks_are_rejected() {
    let root = sandbox("cv-company-restart");
    let user_data = root.join("userData");
    fs::create_dir_all(&user_data).unwrap();
    let mut runtime = CompanyRuntime::boot(&user_data).unwrap();
    assert_eq!(runtime.startup().kind(), "first_time");
    let created = runtime
        .create_company(NewCompany {
            name: "甲公司".into(),
            industry: "制造业".into(),
            contact_person: "张三".into(),
            contact_email: String::new(),
            base_path: Some(root.join("companies").to_string_lossy().into_owned()),
        })
        .unwrap();
    assert_eq!(runtime.startup().kind(), "ready");
    assert_eq!(runtime.schema_version().unwrap().as_deref(), Some("13"));
    assert_eq!(runtime.session().company_id.as_deref(), Some(created.id.as_str()));
    assert_eq!(runtime.session().revision, 1);
    drop(runtime);

    let mut again = CompanyRuntime::boot(&user_data).unwrap();
    assert_eq!(again.startup().kind(), "ready");
    assert_eq!(again.active_company().unwrap().unwrap().name, "甲公司");
    assert_eq!(again.session().company_id.as_deref(), Some(created.id.as_str()));
    assert_eq!(again.schema_version().unwrap().as_deref(), Some("13"));

    let second = again
        .create_company(NewCompany {
            name: "乙公司".into(),
            industry: String::new(),
            contact_person: String::new(),
            contact_email: String::new(),
            base_path: Some(root.join("companies").to_string_lossy().into_owned()),
        })
        .unwrap();
    assert_eq!(again.active_company().unwrap().unwrap().id, created.id);
    assert_eq!(again.session().revision, 1);
    let mut current = again.admit_task().unwrap();
    current.release_lease();
    again.switch_company(&second.id).unwrap();
    let rejected = again.accept_task_result(&current, ()).unwrap_err();
    assert_eq!(rejected.code, "SESSION_STALE");
    assert_eq!(rejected.message, "公司会话已变更，请刷新当前数据后重试");
    assert_eq!(again.session().company_id.as_deref(), Some(second.id.as_str()));
    assert_eq!(again.session().revision, 2);
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn config_loss_scans_the_company_directory() {
    let root = sandbox("cv-company-scan");
    let user_data = root.join("userData");
    let orphan = user_data.join("companies").join("acme");
    init_database(&orphan).unwrap();
    let runtime = CompanyRuntime::boot(&user_data).unwrap();
    assert_eq!(runtime.startup().kind(), "config_recovery");
    assert_eq!(runtime.startup().companies().len(), 1);
    assert_eq!(runtime.startup().companies()[0].company_name, "Acme");
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn future_schema_is_refused_with_the_existing_chinese_sentence() {
    let root = sandbox("cv-future-schema");
    let user_data = root.join("userData");
    fs::create_dir_all(&user_data).unwrap();
    let store = CompanyStore::new(&user_data);
    let company = store
        .create_company(&new_company("未来", &root.join("companies")))
        .unwrap();
    let db_path = Path::new(&company.data_path).join("compliance-vault.db");
    let db = Connection::open(&db_path).unwrap();
    db.execute_batch(
        "CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT);
         INSERT INTO settings VALUES ('schema_version','99');
         CREATE TABLE regulation_files (id TEXT);
         CREATE TABLE articles (id TEXT);",
    )
    .unwrap();
    drop(db);
    let runtime = CompanyRuntime::boot(&user_data).unwrap();
    assert_ne!(runtime.startup().kind(), "ready");
    let message = runtime.last_error().unwrap_or("");
    assert!(
        message.contains("数据库 schema_version=99 高于当前支持版本 13，拒绝降级"),
        "{message}"
    );
    fs::remove_dir_all(root).unwrap();
}
