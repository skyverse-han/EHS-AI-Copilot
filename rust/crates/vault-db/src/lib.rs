//! 企业 SQLite。迁移顺序与 `src/db/init.ts` 一致，不另起一套表。

mod fts;
mod migrate;
mod settings;

use std::path::{Component, Path, PathBuf};
use std::time::Duration;

use rusqlite::Connection;
use serde_json::Value as JsonValue;
use thiserror::Error;

pub use migrate::CURRENT_SCHEMA_VERSION;
pub use settings::{prepare_company_vault_for_move, resolved_vault_path};

#[derive(Debug, Error)]
pub enum DbError {
    #[error("{0}")]
    Message(String),
}

impl DbError {
    pub fn message(text: impl Into<String>) -> Self {
        Self::Message(text.into())
    }
}

#[derive(Debug, Clone)]
pub struct CompanyProfile {
    pub id: String,
    pub name: String,
    pub industry: Option<String>,
    pub scale: Option<String>,
    pub contact_person: Option<String>,
    pub contact_email: Option<String>,
    pub created_at: Option<i64>,
    pub updated_at: Option<i64>,
    pub metadata: Option<JsonValue>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IntegrityReport {
    pub valid: bool,
    pub error: Option<String>,
}

pub struct VaultDb {
    data_path: PathBuf,
    conn: Connection,
}

impl std::fmt::Debug for VaultDb {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.debug_struct("VaultDb").field("data_path", &self.data_path).finish()
    }
}

impl VaultDb {
    pub fn data_path(&self) -> &Path {
        &self.data_path
    }

    pub fn connection(&self) -> &Connection {
        &self.conn
    }

    pub fn connection_mut(&mut self) -> &mut Connection {
        &mut self.conn
    }

    pub fn settings_schema_version(&self) -> Result<Option<String>, DbError> {
        if !migrate::table_exists(&self.conn, "settings")? {
            return Ok(None);
        }
        let value = self.conn.query_row(
            "SELECT value FROM settings WHERE key = 'schema_version'",
            [],
            |row| row.get::<_, String>(0),
        );
        match value {
            Ok(value) => Ok(Some(value)),
            Err(rusqlite::Error::QueryReturnedNoRows) => Ok(None),
            Err(error) => Err(DbError::message(error.to_string())),
        }
    }

    pub fn sqlite_schema_version(&self) -> Result<i64, DbError> {
        self.conn
            .pragma_query_value(None, "schema_version", |row| row.get(0))
            .map_err(|error| DbError::message(error.to_string()))
    }

    pub fn foreign_keys_enabled(&self) -> Result<bool, DbError> {
        let value: i64 = self
            .conn
            .pragma_query_value(None, "foreign_keys", |row| row.get(0))
            .map_err(|error| DbError::message(error.to_string()))?;
        Ok(value != 0)
    }

    pub fn foreign_key_violations(&self) -> Result<usize, DbError> {
        migrate::foreign_key_violations(&self.conn)
    }

    pub fn setting_raw(&self, key: &str) -> Result<Option<String>, DbError> {
        let value = self.conn.query_row(
            "SELECT value FROM settings WHERE key = ?1",
            [key],
            |row| row.get::<_, String>(0),
        );
        match value {
            Ok(value) => Ok(Some(value)),
            Err(rusqlite::Error::QueryReturnedNoRows) => Ok(None),
            Err(error) => Err(DbError::message(error.to_string())),
        }
    }

    pub fn set_setting_raw(&self, key: &str, value: &str) -> Result<(), DbError> {
        self.conn
            .execute(
                "INSERT OR REPLACE INTO settings (key, value) VALUES (?1, ?2)",
                rusqlite::params![key, value],
            )
            .map_err(|error| DbError::message(error.to_string()))?;
        Ok(())
    }

    pub fn resolved_vault_path(&self) -> Result<PathBuf, DbError> {
        let configured = self.setting_raw("vaultPath")?;
        resolved_vault_path(&self.data_path, configured.as_deref())
    }

    pub fn seed_company_profile(&self, company: &CompanyProfile) -> Result<(), DbError> {
        migrate::seed_company_profile(&self.conn, company)
    }
}

pub fn init_database(data_path: &Path) -> Result<VaultDb, DbError> {
    enforce_test_database_location(data_path)?;
    if data_path.as_os_str().is_empty() {
        return Err(DbError::message("数据库路径未设置，请先调用 setDBPath()"));
    }
    std::fs::create_dir_all(data_path).map_err(|error| DbError::message(error.to_string()))?;
    let db_path = data_path.join("compliance-vault.db");
    let conn = Connection::open(&db_path).map_err(|error| DbError::message(error.to_string()))?;
    conn.busy_timeout(Duration::from_secs(5))
        .map_err(|error| DbError::message(error.to_string()))?;
    conn.pragma_update(None, "journal_mode", "WAL")
        .map_err(|error| DbError::message(error.to_string()))?;
    conn.pragma_update(None, "foreign_keys", "ON")
        .map_err(|error| DbError::message(error.to_string()))?;
    migrate::migrate(data_path, &conn)?;
    let _ = fts::ensure_fts(&conn);
    Ok(VaultDb {
        data_path: data_path.to_path_buf(),
        conn,
    })
}

pub fn validate_database_integrity(data_path: &Path) -> IntegrityReport {
    let db_path = data_path.join("compliance-vault.db");
    if !db_path.is_file() {
        return IntegrityReport {
            valid: false,
            error: Some("数据库文件不存在".to_string()),
        };
    }
    let conn = match Connection::open_with_flags(
        &db_path,
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
    ) {
        Ok(conn) => conn,
        Err(error) => {
            return IntegrityReport {
                valid: false,
                error: Some(format!("数据库读取失败: {error}")),
            };
        }
    };
    match integrity_of(&conn) {
        Ok(report) => report,
        Err(error) => IntegrityReport {
            valid: false,
            error: Some(format!("数据库读取失败: {error}")),
        },
    }
}

pub(crate) fn integrity_of(conn: &Connection) -> Result<IntegrityReport, DbError> {
    let mut statement = conn
        .prepare("PRAGMA integrity_check")
        .map_err(|error| DbError::message(error.to_string()))?;
    let mut rows = statement
        .query([])
        .map_err(|error| DbError::message(error.to_string()))?;
    let first = rows
        .next()
        .map_err(|error| DbError::message(error.to_string()))?
        .map(|row| row.get::<_, String>(0))
        .transpose()
        .map_err(|error| DbError::message(error.to_string()))?;
    if first.as_deref() != Some("ok") {
        return Ok(IntegrityReport {
            valid: false,
            error: Some("数据库文件已损坏".to_string()),
        });
    }
    let mut tables = conn
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
        .map_err(|error| DbError::message(error.to_string()))?;
    let names = tables
        .query_map([], |row| row.get::<_, String>(0))
        .map_err(|error| DbError::message(error.to_string()))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| DbError::message(error.to_string()))?;
    for required in ["regulation_files", "articles", "settings"] {
        if !names.iter().any(|name| name == required) {
            return Ok(IntegrityReport {
                valid: false,
                error: Some(format!("缺少必需表: {required}")),
            });
        }
    }
    Ok(IntegrityReport {
        valid: true,
        error: None,
    })
}

/// 测试模式与 `COMPLIANCE_VAULT_TEST_USER_DATA` 相同：库必须落在系统临时目录里面。
pub fn enforce_test_database_location(path: &Path) -> Result<(), DbError> {
    if std::env::var("COMPLIANCE_VAULT_TEST_MODE").ok().as_deref() != Some("1") {
        return Ok(());
    }
    ensure_strictly_inside_temp(path).map_err(DbError::message)
}

pub fn ensure_strictly_inside_temp(path: &Path) -> Result<(), String> {
    if path.as_os_str().is_empty() || path_has_parent_segment(path) || path_has_null(path) {
        return Err("测试数据库必须位于系统临时目录内部".to_string());
    }
    let temp_root = canonical_existing(&std::env::temp_dir());
    let candidate = nearest_existing_real(path);
    if candidate == temp_root || !candidate.starts_with(&temp_root) {
        return Err("测试数据库必须位于系统临时目录内部".to_string());
    }
    Ok(())
}

fn path_has_null(path: &Path) -> bool {
    path.as_os_str().to_string_lossy().contains('\0')
}

fn path_has_parent_segment(path: &Path) -> bool {
    path.components().any(|component| matches!(component, Component::ParentDir))
}

fn canonical_existing(path: &Path) -> PathBuf {
    std::fs::canonicalize(path).unwrap_or_else(|_| absolute_lexical(path))
}

pub fn nearest_existing_real(path: &Path) -> PathBuf {
    let absolute = absolute_lexical(path);
    let mut current = absolute.clone();
    let mut suffix = Vec::new();
    while !current.exists() {
        let parent = current.parent().map(Path::to_path_buf);
        match parent {
            Some(parent) if parent != current => {
                if let Some(name) = current.file_name() {
                    suffix.push(name.to_os_string());
                }
                current = parent;
            }
            _ => return absolute,
        }
    }
    let mut resolved = std::fs::canonicalize(&current).unwrap_or(current);
    for part in suffix.iter().rev() {
        resolved.push(part);
    }
    resolved
}

pub fn absolute_lexical(path: &Path) -> PathBuf {
    let absolute = if path.is_absolute() {
        path.to_path_buf()
    } else {
        std::env::current_dir().unwrap_or_else(|_| PathBuf::from(".")).join(path)
    };
    let mut out = PathBuf::new();
    for component in absolute.components() {
        match component {
            Component::CurDir => {}
            Component::ParentDir => {
                out.pop();
            }
            other => out.push(other.as_os_str()),
        }
    }
    out
}

pub fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or(0)
}
