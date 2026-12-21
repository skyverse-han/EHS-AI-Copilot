use std::cell::{Cell, RefCell};
use std::path::{Path, PathBuf};

use rusqlite::Connection;

use crate::error::{invalid, AppError};

/// 打开已经迁移到 schema 13 的 `compliance-vault.db`。
/// 不创建表，不改 `schema_version`，不重放 1–12。
pub struct RiskDb {
    data_path: PathBuf,
    conn: RefCell<Connection>,
    pub fail_next_event: Cell<bool>,
    pub fail_next_adoption: Cell<bool>,
}

impl RiskDb {
    pub fn open(data_path: &Path) -> Result<Self, AppError> {
        let db_path = data_path.join("compliance-vault.db");
        if !db_path.is_file() {
            return Err(invalid("数据库文件不存在"));
        }
        let conn = Connection::open(&db_path).map_err(|error| invalid(error.to_string()))?;
        conn.pragma_update(None, "foreign_keys", "ON")
            .map_err(|error| invalid(error.to_string()))?;
        let version: String = conn
            .query_row(
                "SELECT value FROM settings WHERE key = 'schema_version'",
                [],
                |row| row.get(0),
            )
            .map_err(|_| invalid("企业数据库尚未完成迁移"))?;
        if version != "13" {
            return Err(invalid(format!(
                "只能打开 schema 13 的企业库，当前是 {version}"
            )));
        }
        Ok(Self {
            data_path: data_path.to_path_buf(),
            conn: RefCell::new(conn),
            fail_next_event: Cell::new(false),
            fail_next_adoption: Cell::new(false),
        })
    }

    pub fn data_path(&self) -> &Path {
        &self.data_path
    }

    pub fn with_conn<T>(&self, function: impl FnOnce(&Connection) -> T) -> T {
        function(&self.conn.borrow())
    }

    pub fn transaction<T>(
        &self,
        function: impl FnOnce(&Connection) -> Result<T, AppError>,
    ) -> Result<T, AppError> {
        let mut conn = self.conn.borrow_mut();
        let tx = conn
            .transaction()
            .map_err(|error| invalid(error.to_string()))?;
        match function(&tx) {
            Ok(value) => {
                tx.commit().map_err(|error| invalid(error.to_string()))?;
                Ok(value)
            }
            Err(error) => {
                let _ = tx.rollback();
                Err(error)
            }
        }
    }
}
