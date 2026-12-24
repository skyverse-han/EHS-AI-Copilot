use std::fs;
use std::path::PathBuf;
use std::sync::Once;

use vault_db::init_database;
use vault_session::CompanyStore;
use vault_ui::{Screen, ShellModel};

fn enable_test_mode() {
    static ONCE: Once = Once::new();
    ONCE.call_once(|| std::env::set_var("COMPLIANCE_VAULT_TEST_MODE", "1"));
}

fn sandbox() -> PathBuf {
    enable_test_mode();
    let path = std::env::temp_dir().join(format!(
        "cv-shell-{}-{}",
        std::process::id(),
        std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()
    ));
    fs::create_dir_all(&path).unwrap();
    path
}

#[test]
fn create_company_is_still_there_after_restart_and_theme_toggles() {
    let root = sandbox();
    let mut shell = ShellModel::boot(&root).unwrap();
    assert_eq!(shell.screen(), Screen::Setup);
    assert!(shell.is_dark());
    shell.form.name = "甲公司".into();
    shell.form.industry = "制造业".into();
    shell.form.base_path = root.join("companies").to_string_lossy().into_owned();
    let before = shell.capture_session();
    shell.submit_create().unwrap();
    assert_eq!(shell.screen(), Screen::Ready);
    assert_eq!(shell.active_company().unwrap().name, "甲公司");
    assert_eq!(shell.schema_version().as_deref(), Some("13"));
    let rejected = shell.accept_observed(&before, ()).unwrap_err();
    assert_eq!(rejected.message, "企业会话已变化，已忽略旧请求结果");
    shell.toggle_theme();
    assert!(!shell.is_dark());
    drop(shell);

    let again = ShellModel::boot(&root).unwrap();
    assert_eq!(again.screen(), Screen::Ready);
    assert_eq!(again.active_company().unwrap().name, "甲公司");
    assert!(!again.is_dark());
    let theme: serde_json::Value = serde_json::from_str(&fs::read_to_string(root.join("theme.json")).unwrap()).unwrap();
    assert_eq!(theme, serde_json::json!({ "isDarkMode": false }));
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn recovery_and_selection_screens_open_the_chosen_company() {
    let root = sandbox();
    let orphan = root.join("companies").join("acme");
    init_database(&orphan).unwrap();
    let mut shell = ShellModel::boot(&root).unwrap();
    assert_eq!(shell.screen(), Screen::Recovery);
    let path = shell.companies()[0].data_path.clone();
    shell.recover(&path).unwrap();
    assert_eq!(shell.screen(), Screen::Ready);
    assert_eq!(shell.active_company().unwrap().name, "Acme");
    drop(shell);

    let selection = sandbox();
    let user = selection.clone();
    let store = CompanyStore::new(&user);
    let base = selection.join("companies");
    let first = store
        .create_company(&vault_session::NewCompany {
            name: "Alpha".into(),
            industry: "制造业".into(),
            contact_person: String::new(),
            contact_email: String::new(),
            base_path: Some(base.to_string_lossy().into_owned()),
        })
        .unwrap();
    let second = store
        .create_company(&vault_session::NewCompany {
            name: "Beta".into(),
            industry: String::new(),
            contact_person: String::new(),
            contact_email: String::new(),
            base_path: Some(base.to_string_lossy().into_owned()),
        })
        .unwrap();
    init_database(std::path::Path::new(&first.data_path)).unwrap();
    init_database(std::path::Path::new(&second.data_path)).unwrap();
    let mut config = store.read().unwrap();
    config.active_company_id = None;
    store.write(&config).unwrap();
    let mut shell = ShellModel::boot(&user).unwrap();
    assert_eq!(shell.screen(), Screen::Selection);
    assert_eq!(shell.companies().len(), 2);
    let beta = shell.companies().iter().find(|company| company.company_name == "Beta").unwrap().data_path.clone();
    shell.recover(&beta).unwrap();
    assert_eq!(shell.screen(), Screen::Ready);
    assert_eq!(shell.active_company().unwrap().id, second.id);
    let unavailable = shell.open_unavailable("safety_training");
    assert_eq!(unavailable.code, "FEATURE_UNAVAILABLE");
    assert_eq!(unavailable.message, "安全培训功能尚未实现");
    assert_eq!(shell.screen(), Screen::Ready);
    fs::remove_dir_all(root).unwrap();
    fs::remove_dir_all(selection).unwrap();
}
