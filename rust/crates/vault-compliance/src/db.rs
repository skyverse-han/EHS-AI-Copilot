//! 检索和日志用的小工具。表结构不在这里创建。
//! 企业库由 `vault-db` 打开，并重放 `src/db/init.ts` 的 schema 1–13 迁移。

use std::time::{SystemTime, UNIX_EPOCH};

use rusqlite::{Connection, ToSql};
use sha2::{Digest, Sha256};

use crate::error::Result;

pub const MAX_EVIDENCE_BYTES: u64 = 100 * 1024 * 1024;

pub use vault_db::{init_database, CompanyProfile, VaultDb, CURRENT_SCHEMA_VERSION};

pub(crate) enum SqlVal {
    Text(String),
    Int(i64),
    Real(f64),
    Null,
}

impl ToSql for SqlVal {
    fn to_sql(&self) -> rusqlite::Result<rusqlite::types::ToSqlOutput<'_>> {
        match self {
            Self::Text(value) => value.to_sql(),
            Self::Int(value) => value.to_sql(),
            Self::Real(value) => value.to_sql(),
            Self::Null => Ok(rusqlite::types::ToSqlOutput::Owned(
                rusqlite::types::Value::Null,
            )),
        }
    }
}

pub(crate) fn sha256_hex(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

pub(crate) fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or(0)
}

pub(crate) fn with_write_tx<T>(
    conn: &Connection,
    work: impl FnOnce(&Connection) -> Result<T>,
) -> Result<T> {
    if conn.is_autocommit() {
        let tx = conn.unchecked_transaction()?;
        let value = work(&tx)?;
        tx.commit()?;
        Ok(value)
    } else {
        work(conn)
    }
}
