//! 本地 Vault 路径。默认目录随当前企业解析，不把旧绝对路径固定在设置里。

use std::path::{Path, PathBuf};

use rusqlite::{Connection, OpenFlags};

use crate::migrate::table_exists;
use crate::{absolute_lexical, nearest_existing_real, DbError};

pub fn resolved_vault_path(data_path: &Path, configured: Option<&str>) -> Result<PathBuf, DbError> {
    let default_path = default_vault_path(data_path)?;
    let Some(configured) = configured.map(str::trim).filter(|value| !value.is_empty()) else {
        return Ok(default_path);
    };
    if configured == "vault" {
        return Ok(default_path);
    }
    let resolved = absolute_lexical(Path::new(configured));
    if paths_same(&default_path, &resolved) {
        return Ok(default_path);
    }
    Ok(resolved)
}

pub fn prepare_company_vault_for_move(data_path: &Path) -> Result<(), DbError> {
    let root = absolute_lexical(data_path);
    let database_path = root.join("compliance-vault.db");
    if !database_path.is_file() {
        return Ok(());
    }
    if !nearest_existing_real(&database_path).starts_with(&nearest_existing_real(&root)) {
        return Err(DbError::message(format!("路径超出允许范围: {}", database_path.display())));
    }
    let conn = Connection::open_with_flags(&database_path, OpenFlags::SQLITE_OPEN_READ_WRITE)
        .map_err(|error| DbError::message(format!("数据库读取失败: {error}")))?;
    if !table_exists(&conn, "settings")? {
        return Ok(());
    }
    let value = conn.query_row(
        "SELECT value FROM settings WHERE key = 'vaultPath'",
        [],
        |row| row.get::<_, String>(0),
    );
    let value = match value {
        Ok(value) => value,
        Err(rusqlite::Error::QueryReturnedNoRows) => return Ok(()),
        Err(error) => return Err(DbError::message(error.to_string())),
    };
    if value.is_empty() || !Path::new(&value).is_absolute() {
        return Ok(());
    }
    let vault_dir = root.join("vault");
    if !paths_same(&vault_dir, Path::new(&value)) {
        return Ok(());
    }
    let real_value = nearest_existing_real(Path::new(&value));
    let real_root = nearest_existing_real(&root);
    if !real_value.starts_with(&real_root) {
        return Err(DbError::message(format!("路径通过符号链接逃出允许范围: {value}")));
    }
    conn.execute("UPDATE settings SET value = '' WHERE key = 'vaultPath'", [])
        .map_err(|error| DbError::message(error.to_string()))?;
    Ok(())
}

fn default_vault_path(data_path: &Path) -> Result<PathBuf, DbError> {
    let root = absolute_lexical(data_path);
    let vault = root.join("vault");
    let real_root = nearest_existing_real(&root);
    let real_vault = nearest_existing_real(&vault);
    if !real_vault.starts_with(&real_root) {
        return Err(DbError::message(format!(
            "路径通过符号链接逃出允许范围: {}",
            vault.display()
        )));
    }
    Ok(vault)
}

pub(crate) fn paths_same(left: &Path, right: &Path) -> bool {
    let left = absolute_lexical(left);
    let right = absolute_lexical(right);
    #[cfg(windows)]
    {
        left.to_string_lossy().eq_ignore_ascii_case(&right.to_string_lossy())
    }
    #[cfg(not(windows))]
    {
        left == right
    }
}
