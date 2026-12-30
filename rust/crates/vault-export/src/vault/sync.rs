use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use crate::path_security::is_within;
use crate::vault::markdown::{generate_assessment_markdown, generate_regulation_markdown, VaultArticleRow, VaultFileRow};
use crate::vault::paths::get_vault_artifact_relative_paths;

#[derive(Debug)]
pub struct VaultError {
    pub message: String,
}

impl std::fmt::Display for VaultError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}", self.message)
    }
}

impl std::error::Error for VaultError {}

impl VaultError {
    pub fn new(message: impl Into<String>) -> Self {
        Self { message: message.into() }
    }
}

#[derive(Debug, Clone)]
pub struct VaultSyncContext {
    pub data_path: Option<PathBuf>,
    pub vault_path: Option<PathBuf>,
    pub company_id: Option<String>,
}

pub trait VaultSource {
    fn capture(&self) -> Result<VaultSyncContext, VaultError>;
    fn load(&self, context: &VaultSyncContext, regulation_file_id: &str) -> Result<Option<(VaultFileRow, Vec<VaultArticleRow>)>, VaultError>;
}

struct Pending {
    key: String,
    regulation_file_id: String,
    context: VaultSyncContext,
}

pub struct VaultSync<S: VaultSource> {
    source: S,
    pending: Mutex<HashMap<String, Pending>>,
}

impl<S: VaultSource> VaultSync<S> {
    pub fn new(source: S) -> Self {
        Self { source, pending: Mutex::new(HashMap::new()) }
    }

    pub fn schedule(&self, regulation_file_id: &str) -> Result<(), VaultError> {
        let context = self.source.capture()?;
        if context.data_path.is_none() || context.vault_path.as_ref().map(|p| p.as_os_str().is_empty()).unwrap_or(true) {
            return Ok(());
        }
        let key = sync_key(regulation_file_id, &context);
        self.pending.lock().expect("vault queue").insert(key.clone(), Pending {
            key,
            regulation_file_id: regulation_file_id.to_string(),
            context,
        });
        Ok(())
    }

    pub fn flush(&self) -> Result<(), VaultError> {
        loop {
            let items: Vec<Pending> = {
                let mut pending = self.pending.lock().expect("vault queue");
                pending.drain().map(|(_, item)| item).collect()
            };
            if items.is_empty() {
                return Ok(());
            }
            let mut first_error = None;
            for item in items {
                if let Err(error) = self.run(item) {
                    if first_error.is_none() {
                        first_error = Some(error);
                    }
                }
            }
            if let Some(error) = first_error {
                return Err(error);
            }
        }
    }

    pub fn cancel(&self) {
        self.pending.lock().expect("vault queue").clear();
    }

    fn run(&self, item: Pending) -> Result<(), VaultError> {
        match sync_one(&self.source, &item.regulation_file_id, &item.context) {
            Ok(()) => Ok(()),
            Err(error) => {
                let mut pending = self.pending.lock().expect("vault queue");
                if !pending.contains_key(&item.key) {
                    pending.insert(item.key.clone(), item);
                }
                Err(error)
            }
        }
    }
}

pub(crate) fn sync_key(regulation_file_id: &str, context: &VaultSyncContext) -> String {
    format!(
        "{}\0{}\0{}\0{regulation_file_id}",
        context.company_id.as_deref().unwrap_or(""),
        context.data_path.as_ref().map(|p| p.display().to_string()).unwrap_or_default(),
        context.vault_path.as_ref().map(|p| p.display().to_string()).unwrap_or_default()
    )
}

fn still_has_dotdot(path: &str) -> bool {
    let absolute = path.starts_with('/') || (path.len() >= 3 && path.as_bytes()[1] == b':' );
    let mut parts: Vec<&str> = Vec::new();
    for part in path.split(['/', '\\']) {
        if part.is_empty() || part == "." {
            continue;
        }
        if part == ".." {
            if parts.last().copied() == Some("..") || parts.is_empty() {
                if !absolute {
                    parts.push("..");
                }
            } else {
                parts.pop();
            }
        } else {
            parts.push(part);
        }
    }
    parts.iter().any(|part| *part == "..")
}

pub fn sync_one<S: VaultSource>(source: &S, regulation_file_id: &str, context: &VaultSyncContext) -> Result<(), VaultError> {
    let Some(vault_path) = context.vault_path.clone() else { return Ok(()) };
    if still_has_dotdot(&vault_path.to_string_lossy()) {
        return Ok(());
    }
    let Some((file, articles)) = source.load(context, regulation_file_id)? else { return Ok(()) };
    std::fs::create_dir_all(vault_path.join("regulations")).map_err(|e| VaultError::new(e.to_string()))?;
    std::fs::create_dir_all(vault_path.join("assessments")).map_err(|e| VaultError::new(e.to_string()))?;
    let company_id = context.company_id.clone();
    let paths = get_vault_artifact_relative_paths(&file.regulation_name, &file.id, company_id.as_deref());
    write_inside(&vault_path, &paths.regulation, &generate_regulation_markdown(&file, &articles))?;
    write_inside(&vault_path, &paths.assessment, &generate_assessment_markdown(&file, &articles))?;
    Ok(())
}

fn write_inside(vault: &Path, relative: &str, body: &str) -> Result<(), VaultError> {
    if relative.split(['/', '\\']).any(|part| part.is_empty() || part == "." || part == "..") {
        return Err(VaultError::new("Vault 相对路径非法"));
    }
    let destination = relative.split('/').fold(vault.to_path_buf(), |path, part| path.join(part));
    if !is_within(vault, &destination) {
        return Err(VaultError::new("Vault 路径超出允许范围"));
    }
    if let Some(parent) = destination.parent() {
        std::fs::create_dir_all(parent).map_err(|e| VaultError::new(e.to_string()))?;
    }
    std::fs::write(&destination, body).map_err(|e| VaultError::new(e.to_string()))
}

pub struct SqliteVaultSource<'a> {
    pub conn: &'a rusqlite::Connection,
    pub data_path: &'a Path,
}

impl VaultSource for SqliteVaultSource<'_> {
    fn capture(&self) -> Result<VaultSyncContext, VaultError> {
        let vault = self.conn.query_row("SELECT value FROM settings WHERE key = 'vaultPath'", [], |row| row.get::<_, String>(0)).ok();
        let company = self.conn.query_row(
            "SELECT id FROM companies ORDER BY updated_at DESC LIMIT 1",
            [],
            |row| row.get::<_, String>(0),
        ).ok().filter(|id| !id.trim().is_empty());
        Ok(VaultSyncContext {
            data_path: Some(self.data_path.to_path_buf()),
            vault_path: vault.filter(|path| !path.trim().is_empty()).map(PathBuf::from),
            company_id: company,
        })
    }

    fn load(&self, context: &VaultSyncContext, regulation_file_id: &str) -> Result<Option<(VaultFileRow, Vec<VaultArticleRow>)>, VaultError> {
        if let Some(data_path) = &context.data_path {
            if data_path != self.data_path {
                let conn = rusqlite::Connection::open_with_flags(
                    data_path.join("compliance-vault.db"),
                    rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
                ).map_err(|e| VaultError::new(e.to_string()))?;
                return load_from(&conn, regulation_file_id);
            }
        }
        load_from(self.conn, regulation_file_id)
    }
}

/// Opens `{data_path}/compliance-vault.db` on each capture and load so a
/// debounced write can run after the scheduling connection has been released.
#[derive(Debug, Clone)]
pub struct OwnedSqliteVaultSource {
    pub data_path: PathBuf,
}

impl VaultSource for OwnedSqliteVaultSource {
    fn capture(&self) -> Result<VaultSyncContext, VaultError> {
        let conn = rusqlite::Connection::open_with_flags(
            self.data_path.join("compliance-vault.db"),
            rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
        ).map_err(|e| VaultError::new(e.to_string()))?;
        SqliteVaultSource { conn: &conn, data_path: &self.data_path }.capture()
    }

    fn load(&self, context: &VaultSyncContext, regulation_file_id: &str) -> Result<Option<(VaultFileRow, Vec<VaultArticleRow>)>, VaultError> {
        let data_path = context.data_path.as_deref().unwrap_or(self.data_path.as_path());
        let conn = rusqlite::Connection::open_with_flags(
            data_path.join("compliance-vault.db"),
            rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
        ).map_err(|e| VaultError::new(e.to_string()))?;
        load_from(&conn, regulation_file_id)
    }
}

pub(crate) fn load_from(conn: &rusqlite::Connection, id: &str) -> Result<Option<(VaultFileRow, Vec<VaultArticleRow>)>, VaultError> {
    let file = conn.query_row(
        "SELECT id, file_name, file_type, upload_time, regulation_name, publish_org, publish_date, effective_date FROM regulation_files WHERE id = ?1",
        [id],
        |row| Ok(VaultFileRow {
            id: row.get(0)?,
            file_name: row.get(1)?,
            file_type: row.get(2)?,
            upload_time: row.get(3)?,
            regulation_name: row.get(4)?,
            publish_org: row.get(5)?,
            publish_date: row.get(6)?,
            effective_date: row.get(7)?,
        }),
    );
    let file = match file {
        Ok(file) => file,
        Err(rusqlite::Error::QueryReturnedNoRows) => return Ok(None),
        Err(error) => return Err(VaultError::new(error.to_string())),
    };
    let mut stmt = conn.prepare(
        "SELECT article_number, content, is_compliant, judgment_method, judgment_confidence, judgment_time, notes,
                non_compliance_description, non_compliance_remediation_plan, non_compliance_responsible_person, non_compliance_deadline,
                reasoning_source_article_id, reasoning_source_regulation_name, reasoning_source_article_number, reasoning_similarity
         FROM articles WHERE regulation_file_id = ?1 ORDER BY rowid",
    ).map_err(|e| VaultError::new(e.to_string()))?;
    let rows = stmt.query_map([id], |row| {
        Ok(VaultArticleRow {
            article_number: row.get(0)?,
            content: row.get(1)?,
            is_compliant: row.get(2)?,
            judgment_method: row.get(3)?,
            judgment_confidence: row.get(4)?,
            judgment_time: row.get(5)?,
            notes: row.get(6)?,
            non_compliance_description: row.get(7)?,
            non_compliance_remediation_plan: row.get(8)?,
            non_compliance_responsible_person: row.get(9)?,
            non_compliance_deadline: row.get(10)?,
            reasoning_source_article_id: row.get(11)?,
            reasoning_source_regulation_name: row.get(12)?,
            reasoning_source_article_number: row.get(13)?,
            reasoning_similarity: row.get(14)?,
        })
    }).map_err(|e| VaultError::new(e.to_string()))?;
    let mut articles = Vec::new();
    for row in rows {
        articles.push(row.map_err(|e| VaultError::new(e.to_string()))?);
    }
    Ok(Some((file, articles)))
}
