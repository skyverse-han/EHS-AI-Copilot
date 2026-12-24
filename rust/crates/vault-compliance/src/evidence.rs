use std::fs;
use std::path::Path;

use rusqlite::{Connection, OptionalExtension};
use uuid::Uuid;

use crate::db::{now_ms, sha256_hex, MAX_EVIDENCE_BYTES};
use vault_db::VaultDb;
use crate::error::{ComplianceError, Result};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ArticleEvidence {
    pub id: String,
    pub article_id: String,
    pub file_name: String,
    pub sha256: String,
    pub byte_size: i64,
    pub mime_type: Option<String>,
    pub note: String,
    pub created_at: i64,
}

pub struct NewArticleEvidence<'a> {
    pub article_id: &'a str,
    pub file_name: &'a str,
    pub bytes: &'a [u8],
    pub note: Option<&'a str>,
    pub mime_type: Option<&'a str>,
}

pub fn add_article_evidence(
    db: &VaultDb,
    company_id: &str,
    input: NewArticleEvidence<'_>,
) -> Result<ArticleEvidence> {
    if company_id.trim().is_empty()
        || db
            .connection()
            .query_row(
                "SELECT 1 FROM companies WHERE id = ?",
                [company_id],
                |row| row.get::<_, i64>(0),
            )
            .optional()?
            .is_none()
    {
        return Err(ComplianceError::new("企业会话与当前数据库不匹配"));
    }
    if input.bytes.is_empty() || input.bytes.len() as u64 > MAX_EVIDENCE_BYTES {
        return Err(ComplianceError::new(format!(
            "附件大小必须在 1 至 {MAX_EVIDENCE_BYTES} 字节之间"
        )));
    }
    let file_name = display_file_name(input.file_name)?;
    if db
        .connection()
        .query_row(
            "SELECT id FROM articles WHERE id = ?",
            [input.article_id],
            |row| row.get::<_, String>(0),
        )
        .optional()?
        .is_none()
    {
        return Err(ComplianceError::new("未找到当前企业的条款"));
    }
    let id = Uuid::new_v4().to_string();
    let storage_name = format!("{id}{}", safe_extension(&file_name));
    let path = evidence_file(db.data_path(), &storage_name)?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    fs::write(&path, input.bytes)?;
    let now = now_ms();
    let hash = sha256_hex(input.bytes);
    let inserted = db.connection().execute(
        "INSERT INTO article_evidence (
            id, company_id, article_id, file_name, storage_name,
            sha256, byte_size, mime_type, note, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        rusqlite::params![
            id,
            company_id,
            input.article_id,
            file_name,
            storage_name,
            hash,
            input.bytes.len() as i64,
            input.mime_type,
            input.note.unwrap_or(""),
            now,
        ],
    );
    if let Err(error) = inserted {
        let _ = fs::remove_file(path);
        return Err(error.into());
    }
    load_evidence(db.connection(), &id, company_id)
}

pub fn list_article_evidence(
    conn: &Connection,
    company_id: &str,
    article_id: &str,
) -> Result<Vec<ArticleEvidence>> {
    let mut statement = conn.prepare(
        "SELECT id, article_id, file_name, sha256, byte_size, mime_type, note, created_at
         FROM article_evidence WHERE company_id = ? AND article_id = ? ORDER BY created_at DESC",
    )?;
    let rows = statement.query_map([company_id, article_id], |row| {
        Ok(ArticleEvidence {
            id: row.get(0)?,
            article_id: row.get(1)?,
            file_name: row.get(2)?,
            sha256: row.get(3)?,
            byte_size: row.get(4)?,
            mime_type: row.get(5)?,
            note: row.get(6)?,
            created_at: row.get(7)?,
        })
    })?;
    rows.collect::<std::result::Result<Vec<_>, _>>()
        .map_err(Into::into)
}

pub fn delete_article_evidence(db: &VaultDb, company_id: &str, id: &str) -> Result<()> {
    let storage_name: String = db
        .connection()
        .query_row(
            "SELECT storage_name FROM article_evidence WHERE id = ? AND company_id = ?",
            [id, company_id],
            |row| row.get(0),
        )
        .optional()?
        .ok_or_else(|| ComplianceError::new("未找到当前企业的条款附件"))?;
    let path = evidence_file(db.data_path(), &storage_name)?;
    db.connection().execute(
        "DELETE FROM article_evidence WHERE id = ? AND company_id = ?",
        [id, company_id],
    )?;
    let _ = fs::remove_file(path);
    Ok(())
}

fn load_evidence(conn: &Connection, id: &str, company_id: &str) -> Result<ArticleEvidence> {
    conn.query_row(
        "SELECT id, article_id, file_name, sha256, byte_size, mime_type, note, created_at
         FROM article_evidence WHERE id = ? AND company_id = ?",
        [id, company_id],
        |row| {
            Ok(ArticleEvidence {
                id: row.get(0)?,
                article_id: row.get(1)?,
                file_name: row.get(2)?,
                sha256: row.get(3)?,
                byte_size: row.get(4)?,
                mime_type: row.get(5)?,
                note: row.get(6)?,
                created_at: row.get(7)?,
            })
        },
    )
    .map_err(Into::into)
}

fn display_file_name(value: &str) -> Result<String> {
    if value.contains('/') || value.contains('\\') || value == "." || value == ".." {
        return Err(ComplianceError::new("文件名不得包含路径"));
    }
    let mut cleaned = String::new();
    for ch in value.chars() {
        if (ch as u32) < 0x20 || ch == '\u{7f}' {
            cleaned.push('_');
        } else {
            cleaned.push(ch);
        }
    }
    let cleaned = cleaned.trim().chars().take(255).collect::<String>();
    if cleaned.is_empty() || cleaned == "." || cleaned == ".." {
        return Err(ComplianceError::new("文件名无效"));
    }
    Ok(cleaned)
}

fn safe_extension(file_name: &str) -> String {
    match file_name.rfind('.') {
        Some(index) => {
            let ext = &file_name[index..];
            if ext.len() >= 2
                && ext.len() <= 11
                && ext.starts_with('.')
                && ext[1..].chars().all(|ch| ch.is_ascii_alphanumeric())
            {
                return ext.to_lowercase();
            }
            ".bin".to_string()
        }
        None => ".bin".to_string(),
    }
}

pub(crate) fn evidence_file(data_path: &Path, storage_name: &str) -> Result<std::path::PathBuf> {
    if storage_name.contains('/') || storage_name.contains('\\') || storage_name == "." || storage_name == ".."
    {
        return Err(ComplianceError::new("文档资产文件名无效"));
    }
    let root = data_path.canonicalize()?;
    Ok(root.join("evidence").join(storage_name))
}
