use std::path::{Path, PathBuf};

use rusqlite::{Connection, OpenFlags};

pub const CURRENT_SCHEMA_VERSION: i64 = 13;

const SCHEMA: &str = r#"
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT
);
CREATE TABLE IF NOT EXISTS companies (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  industry TEXT,
  scale TEXT,
  contact_person TEXT,
  contact_email TEXT,
  metadata TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS categories (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS regulation_files (
  id TEXT PRIMARY KEY,
  file_name TEXT NOT NULL,
  file_type TEXT NOT NULL,
  upload_time INTEGER NOT NULL,
  vault_file_path TEXT,
  regulation_name TEXT NOT NULL,
  publish_org TEXT,
  publish_date TEXT,
  effective_date TEXT,
  source_url TEXT,
  article_count INTEGER DEFAULT 0,
  category_id TEXT,
  category_confidence REAL,
  category_manually_set INTEGER DEFAULT 0,
  compliance_rate REAL DEFAULT 0,
  compliant_count INTEGER DEFAULT 0,
  non_compliant_count INTEGER DEFAULT 0,
  not_applicable_count INTEGER DEFAULT 0,
  unjudged_count INTEGER DEFAULT 0,
  auto_judged_count INTEGER DEFAULT 0,
  manual_judged_count INTEGER DEFAULT 0
);
CREATE TABLE IF NOT EXISTS articles (
  id TEXT PRIMARY KEY,
  regulation_file_id TEXT NOT NULL,
  article_number TEXT NOT NULL,
  title TEXT,
  content TEXT NOT NULL,
  content_hash TEXT,
  is_compliant INTEGER,
  source_anchor TEXT,
  assessment_status TEXT NOT NULL DEFAULT 'unassessed',
  judgment_method TEXT,
  judgment_time INTEGER,
  judgment_confidence REAL,
  notes TEXT,
  non_compliance_description TEXT,
  non_compliance_remediation_plan TEXT,
  non_compliance_responsible_person TEXT,
  non_compliance_deadline TEXT,
  reasoning_source_article_id TEXT,
  reasoning_source_regulation_name TEXT,
  reasoning_source_article_number TEXT,
  reasoning_similarity REAL,
  reasoning_logic_chain TEXT,
  reasoning_confidence REAL,
  reasoning_model_used TEXT,
  reasoning_timestamp INTEGER,
  FOREIGN KEY (regulation_file_id) REFERENCES regulation_files(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS reasoning_logs (
  id TEXT PRIMARY KEY,
  timestamp INTEGER NOT NULL,
  target_article_id TEXT,
  target_article_content TEXT,
  model_used TEXT NOT NULL,
  matched_articles TEXT,
  conclusion TEXT,
  confidence REAL,
  logic_chain TEXT,
  requires_manual_review INTEGER DEFAULT 0,
  user_action TEXT,
  override_value INTEGER,
  override_reason TEXT,
  provenance_json TEXT,
  FOREIGN KEY (target_article_id) REFERENCES articles(id) ON DELETE SET NULL
);
CREATE TABLE IF NOT EXISTS reports (
  id TEXT PRIMARY KEY,
  regulation_file_id TEXT,
  generated_time INTEGER NOT NULL,
  type TEXT NOT NULL,
  title TEXT NOT NULL,
  content TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS article_evidence (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL,
  article_id TEXT NOT NULL,
  file_name TEXT NOT NULL,
  storage_name TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  byte_size INTEGER NOT NULL,
  mime_type TEXT,
  note TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  UNIQUE(company_id, storage_name)
);
CREATE TABLE IF NOT EXISTS remediation_orders (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL,
  source_kind TEXT NOT NULL,
  source_id TEXT NOT NULL,
  status TEXT NOT NULL,
  revision INTEGER NOT NULL,
  payload TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS regulation_version_members (
  file_id TEXT PRIMARY KEY,
  series_id TEXT NOT NULL,
  sequence INTEGER NOT NULL,
  label TEXT NOT NULL,
  legal_status TEXT NOT NULL,
  expires_on TEXT,
  document_number TEXT,
  jurisdiction TEXT
);
"#;

#[derive(Debug)]
pub struct DbError(pub String);

impl std::fmt::Display for DbError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}", self.0)
    }
}

impl std::error::Error for DbError {}

impl From<rusqlite::Error> for DbError {
    fn from(value: rusqlite::Error) -> Self {
        Self(value.to_string())
    }
}

pub struct CompanyDb {
    pub data_path: PathBuf,
    conn: Connection,
}

impl CompanyDb {
    /// Opens `{data_path}/compliance-vault.db` on disk and creates the tables this
    /// crate reads when the file is new. It does not write `schema_version`:
    /// that value belongs to the existing migration sequence, and a database
    /// newer than `CURRENT_SCHEMA_VERSION` is rejected when a backup reads it.
    pub fn create(data_path: &Path) -> Result<Self, DbError> {
        std::fs::create_dir_all(data_path).map_err(|e| DbError(e.to_string()))?;
        let db_path = data_path.join("compliance-vault.db");
        if db_path.exists() {
            return Self::open(data_path);
        }
        let conn = Connection::open(&db_path)?;
        conn.execute_batch(SCHEMA)?;
        conn.pragma_update(None, "foreign_keys", "ON")?;
        conn.pragma_update(None, "journal_mode", "WAL")?;
        Ok(Self { data_path: data_path.to_path_buf(), conn })
    }

    pub fn open(data_path: &Path) -> Result<Self, DbError> {
        let db_path = data_path.join("compliance-vault.db");
        let conn = Connection::open(db_path)?;
        conn.pragma_update(None, "foreign_keys", "ON")?;
        let _ = conn.pragma_update(None, "journal_mode", "WAL");
        Ok(Self { data_path: data_path.to_path_buf(), conn })
    }

    pub fn open_readonly(data_path: &Path) -> Result<Self, DbError> {
        let db_path = data_path.join("compliance-vault.db");
        let conn = Connection::open_with_flags(db_path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        Ok(Self { data_path: data_path.to_path_buf(), conn })
    }

    pub fn conn(&self) -> &Connection {
        &self.conn
    }

    pub fn db_file(&self) -> PathBuf {
        self.data_path.join("compliance-vault.db")
    }

    pub fn seed_company(&self, id: &str, name: &str, industry: &str) -> Result<(), DbError> {
        let now = crate::util::now_ms();
        self.conn.execute(
            "INSERT INTO companies (id, name, industry, scale, contact_person, contact_email, metadata, created_at, updated_at)
             VALUES (?1, ?2, ?3, '', '', '', NULL, ?4, ?4)
             ON CONFLICT(id) DO UPDATE SET name = excluded.name, industry = excluded.industry, updated_at = excluded.updated_at",
            rusqlite::params![id, name, industry, now],
        )?;
        Ok(())
    }

    pub fn journal_mode(&self) -> Result<String, DbError> {
        let mode: String = self.conn.query_row("PRAGMA journal_mode", [], |row| row.get(0))?;
        Ok(mode)
    }

    pub fn integrity_ok(&self) -> Result<bool, DbError> {
        let value: String = self.conn.query_row("PRAGMA integrity_check", [], |row| row.get(0))?;
        Ok(value == "ok")
    }

    pub fn checkpoint(&self) -> Result<(), DbError> {
        self.conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE)")?;
        Ok(())
    }

    pub fn setting(&self, key: &str) -> Result<Option<String>, DbError> {
        let mut stmt = self.conn.prepare("SELECT value FROM settings WHERE key = ?1")?;
        let mut rows = stmt.query([key])?;
        if let Some(row) = rows.next()? {
            Ok(row.get(0)?)
        } else {
            Ok(None)
        }
    }

    pub fn set_setting(&self, key: &str, value: &str) -> Result<(), DbError> {
        self.conn.execute(
            "INSERT OR REPLACE INTO settings (key, value) VALUES (?1, ?2)",
            [key, value],
        )?;
        Ok(())
    }
}

pub fn table_exists(conn: &Connection, name: &str) -> Result<bool, rusqlite::Error> {
    let found: i64 = conn.query_row(
        "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = ?1",
        [name],
        |row| row.get(0),
    )?;
    Ok(found > 0)
}
