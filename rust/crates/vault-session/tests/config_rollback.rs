use std::fs;
use std::path::PathBuf;
use std::sync::Once;

use vault_session::{CompanyStore, NewCompany};

fn enable_test_mode() {
    static ONCE: Once = Once::new();
    ONCE.call_once(|| std::env::set_var("COMPLIANCE_VAULT_TEST_MODE", "1"));
}

fn sandbox() -> PathBuf {
    enable_test_mode();
    let path = std::env::temp_dir().join(format!(
        "cv-companies-test-{}-{}",
        std::process::id(),
        std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()
    ));
    fs::create_dir_all(path.join("user-data")).unwrap();
    path
}

fn new_company(name: &str, base: &std::path::Path) -> NewCompany {
    NewCompany {
        name: name.into(),
        industry: String::new(),
        contact_person: String::new(),
        contact_email: String::new(),
        base_path: Some(base.to_string_lossy().into_owned()),
    }
}

fn make_two(store: &CompanyStore, root: &std::path::Path) -> (vault_session::CompanyInfo, vault_session::CompanyInfo) {
    let base = root.join("companies");
    let first = store.create_company(&new_company("Alpha", &base)).unwrap();
    let second = store.create_company(&new_company("Beta", &base)).unwrap();
    store.switch_company(&first.id).unwrap();
    (first, second)
}

#[test]
fn keeps_the_old_active_company_when_switch_cannot_commit() {
    let root = sandbox();
    let store = CompanyStore::new(root.join("user-data"));
    let (first, second) = make_two(&store, &root);
    let before = store.read().unwrap();
    store.fail_next_commit();
    let error = store.switch_company(&second.id).unwrap_err();
    assert!(error.to_string().contains("config commit failed"), "{error}");
    assert_eq!(store.read().unwrap(), before);
    assert!(std::path::Path::new(&first.data_path).exists());
    assert!(std::path::Path::new(&second.data_path).exists());
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn moves_data_back_when_config_update_fails_and_supports_later_rollback() {
    let root = sandbox();
    let store = CompanyStore::new(root.join("user-data"));
    let (first, _) = make_two(&store, &root);
    let previous = first.clone();
    let next_base = root.join("moved-company-data");
    store.fail_next_commit();
    let error = store.update_data_path(&first.id, &next_base.to_string_lossy()).unwrap_err();
    assert!(error.to_string().contains("config commit failed"), "{error}");
    assert_eq!(
        store.read().unwrap().companies.iter().find(|company| company.id == first.id).unwrap().data_path,
        previous.data_path
    );
    assert!(std::path::Path::new(&previous.data_path).exists());
    assert!(!next_base.join(std::path::Path::new(&previous.data_path).file_name().unwrap()).exists());

    let moved = store.update_data_path(&first.id, &next_base.to_string_lossy()).unwrap();
    assert!(std::path::Path::new(&moved.data_path).exists());
    store.rollback_data_path(&previous).unwrap();
    assert_eq!(
        store.read().unwrap().companies.iter().find(|company| company.id == first.id).unwrap(),
        &previous
    );
    assert!(std::path::Path::new(&previous.data_path).exists());
    assert!(!std::path::Path::new(&moved.data_path).exists());
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn restores_config_and_files_when_deletion_rolls_back() {
    let root = sandbox();
    let store = CompanyStore::new(root.join("user-data"));
    let (first, second) = make_two(&store, &root);
    let before = store.read().unwrap();
    store.fail_next_commit();
    let error = match store.stage_deletion(&first.id) {
        Ok(_) => panic!("配置提交失败时不应留下删除阶段"),
        Err(error) => error,
    };
    assert!(error.to_string().contains("config commit failed"), "{error}");
    assert_eq!(store.read().unwrap(), before);
    assert!(std::path::Path::new(&first.data_path).exists());

    let mut staged = store.stage_deletion(&first.id).unwrap();
    assert_eq!(store.read().unwrap().active_company_id.as_deref(), Some(second.id.as_str()));
    assert!(!std::path::Path::new(&first.data_path).exists());
    staged.rollback().unwrap();
    assert_eq!(store.read().unwrap(), before);
    assert!(std::path::Path::new(&first.data_path).exists());
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn removes_deleted_company_only_after_commit() {
    let root = sandbox();
    let store = CompanyStore::new(root.join("user-data"));
    let (first, second) = make_two(&store, &root);
    let mut staged = store.stage_deletion(&first.id).unwrap();
    assert_eq!(
        store.read().unwrap().companies.iter().map(|company| company.id.as_str()).collect::<Vec<_>>(),
        vec![second.id.as_str()]
    );
    staged.commit().unwrap();
    assert!(!std::path::Path::new(&first.data_path).exists());
    assert_eq!(
        store.read().unwrap().companies.iter().map(|company| company.id.as_str()).collect::<Vec<_>>(),
        vec![second.id.as_str()]
    );
    fs::remove_dir_all(root).unwrap();
}
