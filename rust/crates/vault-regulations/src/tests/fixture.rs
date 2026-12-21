use rusqlite::{params, Connection};

use crate::migrate_regulation_versions;

const FIXTURE: &str = "
CREATE TABLE regulation_files (
  id TEXT PRIMARY KEY,
  file_name TEXT NOT NULL,
  file_type TEXT NOT NULL,
  upload_time INTEGER NOT NULL,
  vault_file_path TEXT,
  regulation_name TEXT NOT NULL,
  publish_org TEXT,
  publish_date TEXT,
  effective_date TEXT,
  source_url TEXT
);
CREATE TABLE articles (
  id TEXT PRIMARY KEY,
  regulation_file_id TEXT NOT NULL REFERENCES regulation_files(id) ON DELETE CASCADE,
  article_number TEXT NOT NULL,
  title TEXT,
  content TEXT NOT NULL,
  assessment_status TEXT NOT NULL DEFAULT 'unassessed'
);
CREATE TABLE reasoning_logs (
  id TEXT PRIMARY KEY,
  timestamp INTEGER NOT NULL,
  target_article_id TEXT,
  model_used TEXT NOT NULL,
  matched_articles TEXT
);
CREATE TABLE st_training_jobs (
  id TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  input TEXT NOT NULL,
  stage INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'pending',
  stage2_output TEXT
);
CREATE TABLE dp_risk_items (
  id INTEGER PRIMARY KEY,
  company_id INTEGER NOT NULL,
  hazard_source TEXT NOT NULL
);
CREATE TABLE dp_control_measures (
  id INTEGER PRIMARY KEY,
  risk_item_id INTEGER NOT NULL,
  content TEXT NOT NULL
);
CREATE TABLE dp_inspection_items (
  id INTEGER PRIMARY KEY,
  risk_item_id INTEGER NOT NULL,
  content TEXT NOT NULL
);
CREATE TABLE risk_candidate_adoptions (
  candidate_id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL,
  risk_id INTEGER NOT NULL,
  citations_json TEXT NOT NULL
);
CREATE TABLE risk_followup_adoptions (
  candidate_id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  risk_id INTEGER NOT NULL,
  item_id INTEGER NOT NULL,
  citations_json TEXT NOT NULL
);
";

pub fn open() -> Connection {
    let conn = Connection::open_in_memory().expect("memory db");
    conn.execute_batch(FIXTURE).expect("fixture");
    migrate_regulation_versions(&conn).expect("version tables");
    migrate_regulation_versions(&conn).expect("version tables are idempotent");
    conn
}

pub fn insert_file(
    conn: &Connection,
    id: &str,
    effective: Option<&str>,
    expires: Option<&str>,
    status: &str,
    series: Option<&str>,
    published: Option<&str>,
    upload_time: i64,
) {
    conn.execute(
        "INSERT INTO regulation_files(id, file_name, file_type, upload_time, vault_file_path, regulation_name, effective_date, publish_date)
         VALUES (?1, ?1, 'pdf', ?2, 'test.md', ?1, ?3, ?4)",
        params![id, upload_time, effective, published],
    )
    .expect("insert file");
    if let Some(series) = series {
        let count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM regulation_version_members",
                [],
                |row| row.get(0),
            )
            .unwrap();
        conn.execute(
            "INSERT INTO regulation_version_members(file_id, series_id, sequence, label, legal_status, expires_on)
             VALUES (?1, ?2, ?3, ?1, ?4, ?5)",
            params![id, series, count + 1, status, expires],
        )
        .expect("insert member");
    }
}

pub fn insert_article(
    conn: &Connection,
    id: &str,
    file_id: &str,
    number: &str,
    content: &str,
    status: &str,
) {
    conn.execute(
        "INSERT INTO articles(id, regulation_file_id, article_number, title, content, assessment_status)
         VALUES (?1, ?2, ?3, '', ?4, ?5)",
        params![id, file_id, number, content, status],
    )
    .expect("insert article");
}
