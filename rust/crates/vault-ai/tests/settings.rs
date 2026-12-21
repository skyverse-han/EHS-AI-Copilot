use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;

use rusqlite::Connection;
use vault_ai::{
    prepare_company_vault_for_move, MemorySecretStore, SensitiveKey, SettingLookup, SettingsDb,
    SettingsUpdate, KEYRING_MARKER, LEGACY_SAFE_STORAGE_PREFIX,
};

struct TempRoot {
    path: PathBuf,
}

impl TempRoot {
    fn new() -> Self {
        static COUNTER: AtomicU64 = AtomicU64::new(0);
        let path = std::env::temp_dir().join(format!(
            "cv-vault-settings-{}-{}",
            std::process::id(),
            COUNTER.fetch_add(1, Ordering::Relaxed)
        ));
        std::fs::create_dir_all(&path).unwrap();
        Self { path }
    }

    fn path(&self) -> &Path {
        &self.path
    }
}

impl Drop for TempRoot {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.path);
    }
}

fn open(data_path: &Path) -> SettingsDb {
    SettingsDb::open_with_secrets(data_path, Arc::new(MemorySecretStore::unavailable())).unwrap()
}

fn raw(database: &Path, key: &str) -> Option<String> {
    let connection = Connection::open(database).unwrap();
    connection
        .query_row("SELECT value FROM settings WHERE key = ?1", [key], |row| {
            row.get(0)
        })
        .ok()
}

fn raw_set(database: &Path, key: &str, value: &str) {
    let connection = Connection::open(database).unwrap();
    connection
        .execute(
            "INSERT OR REPLACE INTO settings (key, value) VALUES (?1, ?2)",
            rusqlite::params![key, value],
        )
        .unwrap();
}

#[test]
fn unset_empty_and_historical_vault_resolve_without_writing() {
    let root = TempRoot::new();
    let first = root.path().join("first");
    let db = open(&first);
    let database = first.join("compliance-vault.db");
    let expected = first.join("vault").display().to_string();
    for value in [None, Some(""), Some("vault")] {
        if let Some(value) = value {
            raw_set(&database, "vaultPath", value);
        }
        match db.get_setting("vaultPath").unwrap() {
            SettingLookup::Value(path) => assert_eq!(path, expected),
            other => panic!("unexpected {other:?}"),
        }
        assert_eq!(db.get_settings().unwrap().settings.vault_path, expected);
        assert_eq!(raw(&database, "vaultPath").as_deref(), value);
    }
    assert!(matches!(
        db.get_setting("missing-key").unwrap(),
        SettingLookup::Missing
    ));
}

#[test]
fn round_trip_does_not_persist_the_default_directory_and_follows_the_company() {
    let root = TempRoot::new();
    let first = root.path().join("first");
    let store = Arc::new(MemorySecretStore::unavailable());
    let db = SettingsDb::open_with_secrets(&first, store.clone()).unwrap();
    let loaded = db.get_settings().unwrap();
    db.save_settings(&SettingsUpdate::from_settings(&loaded.settings))
        .unwrap();
    let database = first.join("compliance-vault.db");
    assert_eq!(raw(&database, "vaultPath").as_deref(), Some(""));
    drop(db);

    let second = root.path().join("second");
    let second_db = SettingsDb::open_with_secrets(&second, store.clone()).unwrap();
    assert_eq!(
        second_db.get_setting("vaultPath").unwrap(),
        SettingLookup::Value(second.join("vault").display().to_string())
    );
    drop(second_db);

    let moved = root.path().join("moved");
    std::fs::rename(&first, &moved).unwrap();
    let moved_db = SettingsDb::open_with_secrets(&moved, store).unwrap();
    assert_eq!(
        moved_db.get_settings().unwrap().settings.vault_path,
        moved.join("vault").display().to_string()
    );
    assert_eq!(
        raw(&moved.join("compliance-vault.db"), "vaultPath").as_deref(),
        Some("")
    );
}

#[test]
fn custom_absolute_vault_is_kept_and_relative_or_traversal_is_rejected() {
    let root = TempRoot::new();
    let first = root.path().join("first");
    let db = open(&first);
    let custom = root.path().join("shared-custom");
    db.save_settings(&SettingsUpdate {
        vault_path: Some(custom.display().to_string()),
        ..SettingsUpdate::default()
    })
    .unwrap();
    let loaded = db.get_settings().unwrap();
    db.save_settings(&SettingsUpdate::from_settings(&loaded.settings))
        .unwrap();
    let database = first.join("compliance-vault.db");
    assert_eq!(
        raw(&database, "vaultPath").as_deref(),
        Some(custom.display().to_string().as_str())
    );
    assert_eq!(
        db.get_setting("vaultPath").unwrap(),
        SettingLookup::Value(custom.display().to_string())
    );

    let relative = db.save_settings(&SettingsUpdate {
        vault_path: Some("some-relative-folder".to_string()),
        ..SettingsUpdate::default()
    });
    assert!(relative.unwrap_err().to_string().contains("只允许绝对路径"));
    let traversal = format!(
        "{}{}..{}escape",
        root.path().join("safe").display(),
        std::path::MAIN_SEPARATOR,
        std::path::MAIN_SEPARATOR
    );
    let rejected = db.save_settings(&SettingsUpdate {
        vault_path: Some(traversal),
        ..SettingsUpdate::default()
    });
    assert!(rejected.unwrap_err().to_string().contains("路径遍历"));
    assert_eq!(
        raw(&database, "vaultPath").as_deref(),
        Some(custom.display().to_string().as_str())
    );
}

#[test]
fn move_converts_only_the_exact_local_vault() {
    let root = TempRoot::new();
    let first = root.path().join("first");
    let db = open(&first);
    let database = first.join("compliance-vault.db");
    raw_set(
        &database,
        "vaultPath",
        &first.join("vault").display().to_string(),
    );
    drop(db);
    prepare_company_vault_for_move(&first).unwrap();
    let db = open(&first);
    assert_eq!(raw(&database, "vaultPath").as_deref(), Some(""));
    drop(db);

    let custom = root.path().join("other").join("vault");
    raw_set(&database, "vaultPath", &custom.display().to_string());
    prepare_company_vault_for_move(&first).unwrap();
    assert_eq!(
        raw(&database, "vaultPath").as_deref(),
        Some(custom.display().to_string().as_str())
    );
}

#[test]
fn symlink_escape_of_the_default_vault_is_rejected() {
    let root = TempRoot::new();
    let first = root.path().join("first");
    let external = root.path().join("outside");
    std::fs::create_dir_all(&external).unwrap();
    let db = open(&first);
    #[cfg(unix)]
    std::os::unix::fs::symlink(&external, first.join("vault")).unwrap();
    #[cfg(windows)]
    std::os::windows::fs::symlink_dir(&external, first.join("vault")).unwrap();
    let setting = db.get_setting("vaultPath").unwrap_err();
    let loaded = db.get_settings().unwrap_err();
    assert!(setting.to_string().contains("超出允许范围"));
    assert!(loaded.to_string().contains("超出允许范围"));
}

#[test]
fn legacy_safestorage_ciphertext_requires_reentry_and_leaves_other_rows() {
    let root = TempRoot::new();
    let first = root.path().join("first");
    let store = Arc::new(MemorySecretStore::available());
    let db = SettingsDb::open_with_secrets(&first, store.clone()).unwrap();
    let database = first.join("compliance-vault.db");
    let ciphertext = format!("{LEGACY_SAFE_STORAGE_PREFIX}Q0lQSEVSVEVYVA==");
    raw_set(&database, "apiKey", &ciphertext);
    raw_set(&database, "apiTokenPlan", "tok-plain-legacy");
    raw_set(
        &database,
        "openWeatherMapApiKey",
        &format!("{LEGACY_SAFE_STORAGE_PREFIX}not-base64"),
    );
    raw_set(&database, "apiModel", "glm-4.5");
    raw_set(&database, "apiBaseUrl", "https://proxy.example.com/v1");

    let loaded = db.get_settings().unwrap();
    assert!(loaded.settings.api_key.is_empty());
    assert!(!loaded
        .settings
        .api_key
        .starts_with(LEGACY_SAFE_STORAGE_PREFIX));
    assert!(!loaded.settings.api_key.contains("Q0lQSEVSVEVYVA"));
    assert_eq!(loaded.settings.api_token_plan, "tok-plain-legacy");
    assert!(loaded.settings.open_weather_map_api_key.is_empty());
    assert_eq!(loaded.settings.api_model, "glm-4.5");
    assert_eq!(loaded.settings.api_base_url, "https://proxy.example.com/v1");
    assert!(loaded
        .secrets_needing_reentry
        .contains(&SensitiveKey::ApiKey));
    assert!(loaded
        .secrets_needing_reentry
        .contains(&SensitiveKey::OpenWeatherMapApiKey));
    assert!(!loaded
        .secrets_needing_reentry
        .contains(&SensitiveKey::ApiTokenPlan));
    assert!(loaded
        .plaintext_secrets
        .contains(&SensitiveKey::ApiTokenPlan));
    assert!(matches!(
        db.get_setting("apiKey").unwrap(),
        SettingLookup::NeedsReentry
    ));
    assert_eq!(
        raw(&database, "apiKey").as_deref(),
        Some(ciphertext.as_str())
    );
    assert_eq!(raw(&database, "apiModel").as_deref(), Some("glm-4.5"));
    assert!(store.stored_secrets().is_empty());
    let rendered = format!("{:?}", loaded.settings);
    assert!(!rendered.contains("Q0lQSEVSVEVYVA"));
    assert!(!rendered.contains("tok-plain-legacy"));
}

#[test]
fn new_secrets_go_to_the_keyring_and_plaintext_fallback_stays_out_of_enc_prefix() {
    let root = TempRoot::new();
    let first = root.path().join("first");
    let store = Arc::new(MemorySecretStore::available());
    let db = SettingsDb::open_with_secrets(&first, store.clone()).unwrap();
    db.save_settings(&SettingsUpdate {
        api_key: Some("sk-new-UNIQUE-secret".to_string()),
        api_token_plan: Some("tp-new-UNIQUE-token".to_string()),
        open_weather_map_api_key: Some("weather-UNIQUE".to_string()),
        api_model: Some("qwen-plus".to_string()),
        ..SettingsUpdate::default()
    })
    .unwrap();
    let database = first.join("compliance-vault.db");
    for key in ["apiKey", "apiTokenPlan", "openWeatherMapApiKey"] {
        assert_eq!(raw(&database, key).as_deref(), Some(KEYRING_MARKER));
    }
    let raw_dump = std::fs::read(&database).unwrap();
    let raw_text = String::from_utf8_lossy(&raw_dump);
    assert!(!raw_text.contains("UNIQUE"));
    let loaded = db.get_settings().unwrap();
    assert_eq!(loaded.settings.api_key, "sk-new-UNIQUE-secret");
    assert_eq!(loaded.settings.api_token_plan, "tp-new-UNIQUE-token");
    assert_eq!(loaded.settings.open_weather_map_api_key, "weather-UNIQUE");
    assert_eq!(loaded.settings.api_model, "qwen-plus");
    assert!(loaded.secrets_needing_reentry.is_empty());
    assert!(loaded.plaintext_secrets.is_empty());

    db.save_settings(&SettingsUpdate {
        api_key: Some(String::new()),
        ..SettingsUpdate::default()
    })
    .unwrap();
    assert_eq!(raw(&database, "apiKey").as_deref(), Some(""));
    assert!(
        matches!(db.get_setting("apiKey").unwrap(), SettingLookup::Value(value) if value.is_empty())
    );

    drop(db);
    let plain =
        SettingsDb::open_with_secrets(&first, Arc::new(MemorySecretStore::unavailable())).unwrap();
    plain
        .save_settings(&SettingsUpdate {
            api_key: Some("sk-plain-fallback".to_string()),
            ..SettingsUpdate::default()
        })
        .unwrap();
    assert_eq!(
        raw(&database, "apiKey").as_deref(),
        Some("sk-plain-fallback")
    );
    let loaded = plain.get_settings().unwrap();
    assert_eq!(loaded.settings.api_key, "sk-plain-fallback");
    assert!(loaded.plaintext_secrets.contains(&SensitiveKey::ApiKey));
    let rejected = plain.save_settings(&SettingsUpdate {
        api_token_plan: Some(format!("{LEGACY_SAFE_STORAGE_PREFIX}user-typed")),
        ..SettingsUpdate::default()
    });
    assert!(rejected.unwrap_err().to_string().contains("重新输入"));
    assert_eq!(
        raw(&database, "apiTokenPlan").as_deref(),
        Some(KEYRING_MARKER)
    );
}

#[test]
fn missing_database_and_missing_settings_table_are_left_alone() {
    let root = TempRoot::new();
    let empty = root.path().join("empty");
    std::fs::create_dir_all(&empty).unwrap();
    prepare_company_vault_for_move(&empty).unwrap();
    assert!(!empty.join("compliance-vault.db").exists());

    let bare = root.path().join("bare");
    std::fs::create_dir_all(&bare).unwrap();
    let database = bare.join("compliance-vault.db");
    Connection::open(&database)
        .unwrap()
        .execute_batch("CREATE TABLE other (id INTEGER)")
        .unwrap();
    prepare_company_vault_for_move(&bare).unwrap();
    let connection = Connection::open(&database).unwrap();
    let settings_table: Option<i64> = connection
        .query_row(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'settings'",
            [],
            |row| row.get(0),
        )
        .ok();
    assert!(settings_table.is_none());
}
