use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Once;

use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use vault_db::{
    init_database, CompanyProfile, CURRENT_SCHEMA_VERSION,
};

fn enable_test_mode() {
    static ONCE: Once = Once::new();
    ONCE.call_once(|| std::env::set_var("COMPLIANCE_VAULT_TEST_MODE", "1"));
}

fn sandbox(prefix: &str) -> PathBuf {
    enable_test_mode();
    let path = std::env::temp_dir().join(format!(
        "{prefix}-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    fs::create_dir_all(&path).unwrap();
    path
}

fn rows(conn: &Connection, sql: &str) -> Vec<Value> {
    let mut statement = conn.prepare(sql).unwrap();
    let names = statement.column_names().iter().map(|name| (*name).to_string()).collect::<Vec<_>>();
    let mut query = statement.query([]).unwrap();
    let mut out = Vec::new();
    while let Some(row) = query.next().unwrap() {
        let mut object = serde_json::Map::new();
        for (index, name) in names.iter().enumerate() {
            object.insert(name.clone(), sql_to_json(row.get_ref(index).unwrap()));
        }
        out.push(Value::Object(object));
    }
    out
}

fn sql_to_json(value: rusqlite::types::ValueRef<'_>) -> Value {
    match value {
        rusqlite::types::ValueRef::Null => Value::Null,
        rusqlite::types::ValueRef::Integer(value) => json!(value),
        rusqlite::types::ValueRef::Real(value) => json!(value),
        rusqlite::types::ValueRef::Text(value) => json!(String::from_utf8_lossy(value)),
        rusqlite::types::ValueRef::Blob(value) => json!(value),
    }
}

fn snapshot(conn: &Connection) -> Value {
    json!({
        "schema": rows(conn, "SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name"),
        "companies": rows(conn, "SELECT * FROM companies ORDER BY id"),
        "files": rows(conn, "SELECT * FROM regulation_files ORDER BY id"),
        "articles": rows(conn, "SELECT * FROM articles ORDER BY id"),
        "categories": rows(conn, "SELECT * FROM categories ORDER BY id"),
        "settings": rows(conn, "SELECT * FROM settings ORDER BY key"),
    })
}

#[test]
fn fresh_database_reaches_schema_13_and_repairs_without_a_backup() {
    let data_path = sandbox("compliance-vault-db");
    let db = init_database(&data_path).unwrap();
    assert_eq!(db.settings_schema_version().unwrap().as_deref(), Some("13"));
    assert!(db.foreign_keys_enabled().unwrap());
    assert_eq!(db.foreign_key_violations().unwrap(), 0);
    assert_eq!(
        db.connection()
            .query_row("SELECT COUNT(*) FROM work_types", [], |row| row.get::<_, i64>(0))
            .unwrap(),
        8
    );
    assert!(vault_db_has_fts(db.connection()));
    db.seed_company_profile(&CompanyProfile {
        id: "company-repeat".into(),
        name: "重复打开测试企业".into(),
        industry: None,
        scale: None,
        contact_person: None,
        contact_email: None,
        created_at: None,
        updated_at: None,
        metadata: None,
    })
    .unwrap();
    db.connection()
        .execute(
            "INSERT INTO regulation_files (id, file_name, file_type, upload_time, regulation_name) VALUES (?1, ?2, 'pdf', 1, ?3)",
            params!["file-repeat", "重复打开法规.pdf", "重复打开法规"],
        )
        .unwrap();
    db.connection()
        .execute(
            "INSERT INTO articles (id, regulation_file_id, article_number, title, content) VALUES (?1, 'file-repeat', '第1条', '安全要求', '持久化条款内容')",
            ["article-repeat"],
        )
        .unwrap();
    db.connection()
        .execute(
            "INSERT INTO categories (id, name, parent_id, level) VALUES ('category-repeat', '自定义分类', NULL, 1)",
            [],
        )
        .unwrap();
    db.connection()
        .execute("UPDATE regulation_files SET category_id = 'category-repeat' WHERE id = 'file-repeat'", [])
        .unwrap();
    let original = snapshot(db.connection());
    assert_eq!(
        db.connection()
            .query_row("SELECT value FROM settings WHERE key = 'schema_version'", [], |row| row.get::<_, String>(0))
            .unwrap(),
        "13"
    );
    assert_eq!(
        db.connection()
            .query_row("SELECT COUNT(*) FROM article_evidence", [], |row| row.get::<_, i64>(0))
            .unwrap(),
        0
    );
    db.connection().execute_batch("DROP TABLE article_evidence").unwrap();
    drop(db);

    let reopened = init_database(&data_path).unwrap();
    assert_eq!(snapshot(reopened.connection()), original);
    assert!(reopened.foreign_keys_enabled().unwrap());
    assert_eq!(reopened.foreign_key_violations().unwrap(), 0);
    assert!(!data_path.join("compliance-vault.db.backup").exists());
    let schema_version = reopened.sqlite_schema_version().unwrap();
    drop(reopened);

    let again = init_database(&data_path).unwrap();
    assert_eq!(snapshot(again.connection()), original);
    assert_eq!(again.sqlite_schema_version().unwrap(), schema_version);
    assert!(again.foreign_keys_enabled().unwrap());
    assert_eq!(again.foreign_key_violations().unwrap(), 0);
    assert!(!data_path.join("compliance-vault.db.backup").exists());
    drop(again);
    fs::remove_dir_all(data_path).unwrap();
}

fn vault_db_has_fts(conn: &Connection) -> bool {
    let table = conn
        .query_row(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'articles_fts'",
            [],
            |_| Ok(1),
        )
        .optional()
        .unwrap()
        .is_some();
    let triggers: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE type = 'trigger' AND name IN (
                'c1_articles_search_insert','c1_articles_search_delete',
                'c1_articles_search_update','c1_regulation_search_update')",
            [],
            |row| row.get(0),
        )
        .unwrap();
    table && triggers == 4
}

#[test]
fn migrates_v5_without_losing_rows_and_refuses_a_future_schema() {
    let data_path = sandbox("compliance-vault-legacy");
    create_legacy_v5(&data_path, false, &[]);
    let db = init_database(&data_path).unwrap();
    let conn = db.connection();
    assert_eq!(
        conn.query_row("SELECT value FROM settings WHERE key = 'schema_version'", [], |row| row.get::<_, String>(0))
            .unwrap(),
        CURRENT_SCHEMA_VERSION.to_string()
    );
    let status: (String, String) = conn
        .query_row(
            "SELECT assessment_status, judgment_method FROM articles",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(status, ("not_applicable".into(), "pending_review".into()));
    assert_eq!(count(conn, "reports"), 1);
    assert_eq!(count(conn, "reasoning_logs"), 1);
    let columns: Vec<String> = {
        let mut info = conn.prepare("PRAGMA table_info(reasoning_logs)").unwrap();
        info.query_map([], |row| row.get::<_, String>(1)).unwrap().map(|item| item.unwrap()).collect()
    };
    assert!(columns.iter().any(|name| name == "provenance_json"));
    conn.execute("DELETE FROM articles WHERE id = 'legacy-article'", []).unwrap();
    assert_eq!(
        conn.query_row("SELECT target_article_id FROM reasoning_logs", [], |row| row.get::<_, Option<String>>(0))
            .unwrap(),
        None
    );
    assert_eq!(count(conn, "regulation_files"), 1);
    assert!(data_path.join("compliance-vault.db.backup").exists());
    drop(db);

    let broken = sandbox("compliance-vault-broken");
    create_legacy_v5(&broken, true, &[]);
    let error = init_database(&broken).unwrap_err();
    assert!(error.to_string().contains("迁移失败"), "{error}");
    let failed = Connection::open_with_flags(
        broken.join("compliance-vault.db"),
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
    )
    .unwrap();
    assert_eq!(
        failed
            .query_row("SELECT value FROM settings WHERE key = 'schema_version'", [], |row| row.get::<_, String>(0))
            .unwrap(),
        "5"
    );
    drop(failed);
    assert!(broken.join("compliance-vault.db.backup").exists());

    let future = sandbox("compliance-vault-future");
    let future_db = Connection::open(future.join("compliance-vault.db")).unwrap();
    future_db
        .execute_batch("CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT); INSERT INTO settings VALUES ('schema_version','99');")
        .unwrap();
    drop(future_db);
    let error = init_database(&future).unwrap_err();
    assert_eq!(
        error.to_string(),
        format!("数据库 schema_version=99 高于当前支持版本 {CURRENT_SCHEMA_VERSION}，拒绝降级")
    );
    fs::remove_dir_all(data_path).unwrap();
    fs::remove_dir_all(broken).unwrap();
    fs::remove_dir_all(future).unwrap();
}

#[test]
fn rebuilds_v1_parents_and_maps_one_legacy_company_owner() {
    let data_path = sandbox("compliance-vault-v1");
    let legacy = Connection::open(data_path.join("compliance-vault.db")).unwrap();
    legacy.pragma_update(None, "foreign_keys", "ON").unwrap();
    legacy
        .execute_batch(
            "
            CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT);
            INSERT INTO settings(key, value) VALUES ('schema_version', '1');
            CREATE TABLE regulation_files (
              id TEXT PRIMARY KEY, file_name TEXT NOT NULL,
              file_type TEXT NOT NULL CHECK(file_type IN ('pdf', 'docx')),
              upload_time INTEGER NOT NULL, vault_file_path TEXT,
              regulation_name TEXT NOT NULL, publish_org TEXT,
              publish_date TEXT, effective_date TEXT, article_count INTEGER DEFAULT 0,
              compliance_rate REAL DEFAULT 0, compliant_count INTEGER DEFAULT 0,
              non_compliant_count INTEGER DEFAULT 0, not_applicable_count INTEGER DEFAULT 0,
              unjudged_count INTEGER DEFAULT 0, auto_judged_count INTEGER DEFAULT 0,
              manual_judged_count INTEGER DEFAULT 0
            );
            CREATE TABLE articles (
              id TEXT PRIMARY KEY, regulation_file_id TEXT NOT NULL,
              article_number TEXT NOT NULL, title TEXT, content TEXT NOT NULL,
              content_hash TEXT, is_compliant INTEGER, judgment_method TEXT,
              FOREIGN KEY (regulation_file_id) REFERENCES regulation_files(id) ON DELETE CASCADE
            );
            CREATE TABLE reports (
              id TEXT PRIMARY KEY, regulation_file_id TEXT, generated_time INTEGER NOT NULL,
              type TEXT NOT NULL, title TEXT NOT NULL, content TEXT NOT NULL,
              FOREIGN KEY (regulation_file_id) REFERENCES regulation_files(id) ON DELETE SET NULL
            );
            INSERT INTO regulation_files(id,file_name,file_type,upload_time,regulation_name)
              VALUES ('v1-file','v1.pdf','pdf',1,'v1法规');
            INSERT INTO articles(id,regulation_file_id,article_number,content)
              VALUES ('v1-article','v1-file','第一条','v1内容');
            INSERT INTO reports(id,regulation_file_id,generated_time,type,title,content)
              VALUES ('v1-report','v1-file',1,'single','v1报告','保留');
            ",
        )
        .unwrap();
    drop(legacy);
    let db = init_database(&data_path).unwrap();
    assert_eq!(count(db.connection(), "regulation_files"), 1);
    assert_eq!(count(db.connection(), "articles"), 1);
    assert_eq!(count(db.connection(), "reports"), 1);
    assert_eq!(db.foreign_key_violations().unwrap(), 0);
    drop(db);
    fs::remove_dir_all(data_path).unwrap();

    let owned = sandbox("compliance-vault-owner");
    create_legacy_v5(&owned, false, &[7]);
    let db = init_database(&owned).unwrap();
    assert_eq!(db.foreign_key_violations().unwrap(), 0);
    db.seed_company_profile(&CompanyProfile {
        id: "company-uuid-7".into(),
        name: "当前企业".into(),
        industry: None,
        scale: None,
        contact_person: None,
        contact_email: None,
        created_at: None,
        updated_at: None,
        metadata: None,
    })
    .unwrap();
    let company: (String, String) = db
        .connection()
        .query_row("SELECT id, name FROM companies WHERE id = 'company-uuid-7'", [], |row| {
            Ok((row.get(0)?, row.get(1)?))
        })
        .unwrap();
    assert_eq!(company, ("company-uuid-7".into(), "当前企业".into()));
    for table in ["dp_activities", "dp_risk_items", "dp_inspection_items"] {
        let company_id: String = db
            .connection()
            .query_row(&format!("SELECT company_id FROM {table}"), [], |row| row.get(0))
            .unwrap();
        assert_eq!(company_id, "company-uuid-7");
    }
    let diagnostics = count_where(db.connection(), "company_data_diagnostics", "legacy_company_id = '7'");
    assert_eq!(diagnostics, 3);
    assert_eq!(db.foreign_key_violations().unwrap(), 0);
    drop(db);

    let ambiguous = sandbox("compliance-vault-ambiguous");
    create_legacy_v5(&ambiguous, false, &[7, 8]);
    let db = init_database(&ambiguous).unwrap();
    let error = db
        .seed_company_profile(&CompanyProfile {
            id: "company-uuid-ambiguous".into(),
            name: "不能猜测".into(),
            industry: None,
            scale: None,
            contact_person: None,
            contact_email: None,
            created_at: None,
            updated_at: None,
            metadata: None,
        })
        .unwrap_err();
    assert!(error.to_string().contains("多个企业归属"), "{error}");
    let missing = db
        .connection()
        .query_row("SELECT id FROM companies WHERE id = 'company-uuid-ambiguous'", [], |row| row.get::<_, String>(0))
        .optional()
        .unwrap();
    assert!(missing.is_none());
    let mut owners = rows(
        db.connection(),
        "SELECT DISTINCT CAST(company_id AS TEXT) AS company_id FROM dp_activities ORDER BY company_id",
    );
    owners.sort_by_key(|row| row.get("company_id").and_then(Value::as_str).unwrap_or("").to_string());
    assert_eq!(owners, vec![json!({"company_id": "7"}), json!({"company_id": "8"})]);
    assert_eq!(db.foreign_key_violations().unwrap(), 0);
    drop(db);
    fs::remove_dir_all(owned).unwrap();
    fs::remove_dir_all(ambiguous).unwrap();
}

#[test]
fn test_database_outside_temp_is_rejected() {
    enable_test_mode();
    let error = vault_db::enforce_test_database_location(Path::new("/usr")).unwrap_err();
    assert!(error.to_string().contains("临时目录"), "{error}");
}

fn count(conn: &Connection, table: &str) -> i64 {
    conn.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |row| row.get(0))
        .unwrap()
}

fn count_where(conn: &Connection, table: &str, clause: &str) -> i64 {
    conn.query_row(&format!("SELECT COUNT(*) FROM {table} WHERE {clause}"), [], |row| row.get(0))
        .unwrap()
}

fn create_legacy_v5(data_path: &Path, broken_log: bool, company_ids: &[i64]) {
    let legacy = Connection::open(data_path.join("compliance-vault.db")).unwrap();
    legacy.pragma_update(None, "foreign_keys", "ON").unwrap();
    let reasoning = if broken_log {
        "CREATE TABLE reasoning_logs (id TEXT PRIMARY KEY, timestamp INTEGER NOT NULL, target_article_id TEXT NOT NULL, model_used TEXT NOT NULL);"
    } else {
        "CREATE TABLE reasoning_logs (
            id TEXT PRIMARY KEY, timestamp INTEGER NOT NULL, target_article_id TEXT NOT NULL,
            target_article_content TEXT, model_used TEXT NOT NULL, matched_articles TEXT,
            conclusion TEXT, confidence REAL, logic_chain TEXT, requires_manual_review INTEGER,
            user_action TEXT, override_value INTEGER, override_reason TEXT,
            FOREIGN KEY (target_article_id) REFERENCES articles(id) ON DELETE SET NULL
          );"
    };
    legacy
        .execute_batch(&format!(
            "
            CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT);
            INSERT INTO settings(key, value) VALUES ('schema_version', '5');
            CREATE TABLE regulation_files (
              id TEXT PRIMARY KEY, file_name TEXT NOT NULL,
              file_type TEXT NOT NULL, upload_time INTEGER NOT NULL,
              vault_file_path TEXT, regulation_name TEXT NOT NULL,
              publish_org TEXT, publish_date TEXT, effective_date TEXT,
              article_count INTEGER DEFAULT 0, category_id TEXT,
              category_confidence REAL, category_manually_set INTEGER DEFAULT 0,
              compliance_rate REAL DEFAULT 0, compliant_count INTEGER DEFAULT 0,
              non_compliant_count INTEGER DEFAULT 0, not_applicable_count INTEGER DEFAULT 0,
              unjudged_count INTEGER DEFAULT 0, auto_judged_count INTEGER DEFAULT 0,
              manual_judged_count INTEGER DEFAULT 0
            );
            CREATE TABLE articles (
              id TEXT PRIMARY KEY, regulation_file_id TEXT NOT NULL,
              article_number TEXT NOT NULL, title TEXT, content TEXT NOT NULL,
              content_hash TEXT, is_compliant INTEGER,
              judgment_method TEXT, judgment_time INTEGER, judgment_confidence REAL,
              notes TEXT, non_compliance_description TEXT,
              non_compliance_remediation_plan TEXT, non_compliance_responsible_person TEXT,
              non_compliance_deadline TEXT, reasoning_source_article_id TEXT,
              reasoning_source_regulation_name TEXT, reasoning_source_article_number TEXT,
              reasoning_similarity REAL, reasoning_logic_chain TEXT,
              reasoning_confidence REAL, reasoning_model_used TEXT, reasoning_timestamp INTEGER,
              FOREIGN KEY (regulation_file_id) REFERENCES regulation_files(id) ON DELETE CASCADE
            );
            {reasoning}
            CREATE TABLE reports (
              id TEXT PRIMARY KEY, regulation_file_id TEXT, generated_time INTEGER NOT NULL,
              type TEXT NOT NULL, title TEXT NOT NULL, content TEXT NOT NULL,
              FOREIGN KEY (regulation_file_id) REFERENCES regulation_files(id) ON DELETE SET NULL
            );
            CREATE TABLE dp_activities (
              id INTEGER PRIMARY KEY, company_id INTEGER NOT NULL, name TEXT NOT NULL,
              activity_type TEXT NOT NULL, sort_order INTEGER NOT NULL DEFAULT 0,
              status TEXT NOT NULL DEFAULT 'confirmed', source TEXT NOT NULL DEFAULT 'manual',
              created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')),
              FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE
            );
            CREATE TABLE dp_risk_items (
              id INTEGER PRIMARY KEY, activity_id INTEGER NOT NULL, company_id INTEGER NOT NULL,
              hazard_source TEXT NOT NULL, hazard_category TEXT NOT NULL, accident_type TEXT NOT NULL,
              risk_level TEXT NOT NULL,
              FOREIGN KEY (activity_id) REFERENCES dp_activities(id) ON DELETE CASCADE,
              FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE
            );
            CREATE TABLE dp_inspection_items (
              id INTEGER PRIMARY KEY, risk_item_id INTEGER NOT NULL, company_id INTEGER NOT NULL,
              frequency TEXT NOT NULL, control_level TEXT NOT NULL, content TEXT NOT NULL, standard TEXT NOT NULL,
              FOREIGN KEY (risk_item_id) REFERENCES dp_risk_items(id) ON DELETE CASCADE,
              FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE
            );
            "
        ))
        .unwrap();
    if !broken_log {
        legacy
            .execute(
                "INSERT INTO regulation_files (id,file_name,file_type,upload_time,regulation_name) VALUES (?,?,?,?,?)",
                params!["legacy-file", "legacy.pdf", "pdf", 1_i64, "旧法规"],
            )
            .unwrap();
        legacy
            .execute(
                "INSERT INTO articles (id,regulation_file_id,article_number,title,content,is_compliant,judgment_method) VALUES (?,?,?,?,?,?,?)",
                params!["legacy-article", "legacy-file", "第一条", "旧条款", "旧安全要求", Option::<i64>::None, "not_applicable"],
            )
            .unwrap();
        legacy
            .execute(
                "INSERT INTO reasoning_logs (id,timestamp,target_article_id,target_article_content,model_used) VALUES (?,?,?,?,?)",
                params!["legacy-log", 1_i64, "legacy-article", "旧安全要求", "local"],
            )
            .unwrap();
        legacy
            .execute(
                "INSERT INTO reports (id,regulation_file_id,generated_time,type,title,content) VALUES (?,?,?,?,?,?)",
                params!["legacy-report", "legacy-file", 1_i64, "single", "旧报告", "保留"],
            )
            .unwrap();
    }
    legacy.pragma_update(None, "foreign_keys", "OFF").unwrap();
    for (index, company_id) in company_ids.iter().enumerate() {
        let activity_id = 100 + index as i64;
        let risk_id = 200 + index as i64;
        let inspection_id = 300 + index as i64;
        legacy
            .execute(
                "INSERT INTO dp_activities (id, company_id, name, activity_type) VALUES (?, ?, ?, 'regular')",
                params![activity_id, company_id, format!("旧活动{company_id}")],
            )
            .unwrap();
        legacy
            .execute(
                "INSERT INTO dp_risk_items (id, activity_id, company_id, hazard_source, hazard_category, accident_type, risk_level) VALUES (?, ?, ?, ?, 'energy', 'fire', 'red')",
                params![risk_id, activity_id, company_id, format!("旧危险源{company_id}")],
            )
            .unwrap();
        legacy
            .execute(
                "INSERT INTO dp_inspection_items (id, risk_item_id, company_id, frequency, control_level, content, standard) VALUES (?, ?, ?, 'daily', 'post', ?, '旧标准')",
                params![inspection_id, risk_id, company_id, format!("旧排查项{company_id}")],
            )
            .unwrap();
    }
    drop(legacy);
}
