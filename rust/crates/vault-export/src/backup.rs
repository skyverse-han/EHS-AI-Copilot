use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::io::Read;
use std::path::{Path, PathBuf};

use rusqlite::{backup::Backup, Connection};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::zip_io;

use crate::path_security::{validate_secure_file_path, validate_secure_path, PathValidationOptions};
use crate::util::new_uuid;
use crate::vault::{get_vault_artifact_relative_paths, get_vault_report_relative_path};
use crate::db::CURRENT_SCHEMA_VERSION;

pub const BACKUP_VERSION: i64 = 2;
const MAX_ARCHIVE_BYTES: u64 = 1024 * 1024 * 1024;
const MAX_ARCHIVE_ENTRIES: usize = 20_000;
const MAX_CENTRAL_DIRECTORY_BYTES: u64 = 64 * 1024 * 1024;
const MAX_FILE_BYTES: u64 = 1024 * 1024 * 1024;
const MAX_TOTAL_UNCOMPRESSED: u64 = 2 * 1024 * 1024 * 1024;
const MAX_COMPRESSION_RATIO: u64 = 1_000;
const ASSET_ROOTS: &[&str] = &["originals", "evidence", "vault"];
const ALLOWED_ROOT: &[&str] = &["manifest.json", "compliance-vault.db", ".compliance-vault", "originals", "evidence", "vault"];

pub const BACKUP_INVALID: &str = "BACKUP_INVALID";
pub const INVALID_PATH: &str = "INVALID_PATH";
pub const FILE_NOT_FOUND: &str = "FILE_NOT_FOUND";
pub const RESTORE_CONFLICT: &str = "RESTORE_CONFLICT";

#[derive(Debug, Clone)]
pub struct AppError {
    pub code: &'static str,
    pub message: String,
}

impl std::fmt::Display for AppError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}", self.message)
    }
}

#[derive(Debug)]
pub enum BackupFailure {
    App(AppError),
    Other(String),
}

impl std::fmt::Display for BackupFailure {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::App(error) => write!(f, "{}", error.message),
            Self::Other(message) => write!(f, "{message}"),
        }
    }
}

impl std::error::Error for BackupFailure {}

impl BackupFailure {
    fn app(code: &'static str, message: impl Into<String>) -> Self {
        Self::App(AppError { code, message: message.into() })
    }

    pub fn code(&self) -> Option<&'static str> {
        match self {
            Self::App(error) => Some(error.code),
            Self::Other(_) => None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct BackupManifestFile {
    pub path: String,
    pub size: u64,
    pub sha256: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupManifest {
    #[serde(rename = "type")]
    pub kind: String,
    pub version: i64,
    pub company_id: Option<String>,
    pub created_at: i64,
    pub files: Vec<BackupManifestFile>,
    pub assets: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub legacy: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompanyMetadata {
    pub version: i64,
    pub company_id: String,
    pub company_name: String,
    pub industry: String,
    pub created_at: i64,
    #[serde(default)]
    pub schema_version: i64,
}

#[derive(Debug, Clone)]
pub struct BackupInspection {
    pub manifest: BackupManifest,
    pub company_metadata: Option<CompanyMetadata>,
    pub has_database: bool,
    pub files: Vec<BackupManifestFile>,
}

pub struct RestoreOptions<'a> {
    pub expected_company_id: Option<&'a str>,
    pub target_company: Option<CompanyMetadata>,
    pub validate_restored: Option<&'a dyn Fn() -> Result<(), String>>,
}

impl Default for RestoreOptions<'static> {
    fn default() -> Self {
        Self { expected_company_id: None, target_company: None, validate_restored: None }
    }
}

pub fn is_sensitive_setting(key: &str) -> bool {
    let mut spaced = String::new();
    let chars: Vec<char> = key.chars().collect();
    for (index, ch) in chars.iter().enumerate() {
        if index > 0 {
            let prev = chars[index - 1];
            if (prev.is_ascii_lowercase() || prev.is_ascii_digit()) && ch.is_ascii_uppercase() {
                spaced.push(' ');
            }
        }
        spaced.push(*ch);
    }
    let bad = ["api", "weather", "openweathermap", "token", "secret", "password", "credential", "authorization", "private", "access"];
    spaced.to_ascii_lowercase().split(|ch: char| !ch.is_ascii_alphanumeric()).filter(|token| !token.is_empty()).any(|token| bad.contains(&token))
}

fn absolute_path(value: &str, kind: &str) -> Result<PathBuf, BackupFailure> {
    validate_secure_path(value, &PathValidationOptions::new()).map_err(|error| {
        BackupFailure::app(INVALID_PATH, format!("{kind}路径无效: {}", error.message))
    })
}

fn normalize_archive_path(value: &str) -> Result<String, BackupFailure> {
    if value.is_empty() || value.contains('\0') || value.chars().any(|ch| (ch as u32) <= 0x1f && ch != '\0' || (1..=0x1f).contains(&(ch as u32))) {
        return Err(BackupFailure::app(BACKUP_INVALID, "备份包含非法路径"));
    }
    let normalized = value.replace('\\', "/");
    if normalized.starts_with('/') || normalized.starts_with("//") || normalized.chars().nth(1) == Some(':') || normalized.contains(':') {
        return Err(BackupFailure::app(BACKUP_INVALID, format!("备份包含绝对路径或 Windows ADS: {value}")));
    }
    let trimmed = normalized.trim_end_matches('/');
    let parts: Vec<&str> = trimmed.split('/').collect();
    if trimmed.is_empty() || parts.iter().any(|part| part.is_empty() || *part == "." || *part == "..") {
        return Err(BackupFailure::app(BACKUP_INVALID, format!("备份包含非法相对路径: {value}")));
    }
    Ok(parts.join("/"))
}

fn assert_inside(root: &Path, candidate: &Path) -> Result<(), BackupFailure> {
    let root = root.canonicalize().unwrap_or_else(|_| root.to_path_buf());
    let candidate_lex = if candidate.exists() { candidate.canonicalize().unwrap_or_else(|_| candidate.to_path_buf()) } else { candidate.to_path_buf() };
    if !crate::path_security::is_within(&root, &candidate_lex) && !crate::path_security::is_within(&root, candidate) {
        return Err(BackupFailure::app(BACKUP_INVALID, "备份路径越界"));
    }
    Ok(())
}

fn sha256_file(path: &Path) -> Result<String, BackupFailure> {
    let mut file = File::open(path).map_err(|e| BackupFailure::Other(e.to_string()))?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 64 * 1024];
    loop {
        let n = file.read(&mut buf).map_err(|e| BackupFailure::Other(e.to_string()))?;
        if n == 0 { break; }
        hasher.update(&buf[..n]);
    }
    Ok(format!("{:x}", hasher.finalize()))
}

fn list_files(root: &Path) -> Result<Vec<BackupManifestFile>, BackupFailure> {
    fn walk(root: &Path, current: &str, out: &mut Vec<BackupManifestFile>) -> Result<(), BackupFailure> {
        let directory = if current.is_empty() { root.to_path_buf() } else { current.split('/').fold(root.to_path_buf(), |p, part| p.join(part)) };
        let mut names = fs::read_dir(&directory).map_err(|e| BackupFailure::Other(e.to_string()))?.collect::<Result<Vec<_>, _>>().map_err(|e| BackupFailure::Other(e.to_string()))?;
        names.sort_by_key(|entry| entry.file_name());
        for entry in names {
            let name = entry.file_name().to_string_lossy().to_string();
            let relative = if current.is_empty() { name } else { format!("{current}/{name}") };
            let normalized = normalize_archive_path(&relative)?;
            let absolute = normalized.split('/').fold(root.to_path_buf(), |p, part| p.join(part));
            assert_inside(root, &absolute)?;
            let stat = fs::symlink_metadata(&absolute).map_err(|e| BackupFailure::Other(e.to_string()))?;
            if stat.file_type().is_symlink() {
                return Err(BackupFailure::app(BACKUP_INVALID, format!("备份资产不能包含符号链接: {normalized}")));
            }
            if stat.is_dir() {
                walk(root, &normalized, out)?;
            } else if stat.is_file() {
                out.push(BackupManifestFile { path: normalized, size: stat.len(), sha256: sha256_file(&absolute)? });
            } else {
                return Err(BackupFailure::app(BACKUP_INVALID, format!("备份包含不支持的文件类型: {normalized}")));
            }
        }
        Ok(())
    }
    let mut out = Vec::new();
    walk(root, "", &mut out)?;
    Ok(out)
}

fn read_zip_directory(source: &Path) -> Result<(), BackupFailure> {
    let stat = fs::metadata(source).map_err(|e| BackupFailure::Other(e.to_string()))?;
    if !stat.is_file() || stat.len() < 22 || stat.len() > MAX_ARCHIVE_BYTES {
        return Err(BackupFailure::app(BACKUP_INVALID, "备份 ZIP 大小或类型超出限制"));
    }
    let bytes = fs::read(source).map_err(|e| BackupFailure::Other(e.to_string()))?;
    let tail_start = bytes.len().saturating_sub(65_557);
    let tail = &bytes[tail_start..];
    let mut eocd_rel = None;
    if tail.len() >= 22 {
        let mut index = tail.len() - 22;
        loop {
            if u32::from_le_bytes(tail[index..index + 4].try_into().unwrap()) == 0x0605_4b50 {
                let comment = u16::from_le_bytes(tail[index + 20..index + 22].try_into().unwrap()) as usize;
                if index + 22 + comment == tail.len() {
                    eocd_rel = Some(index);
                    break;
                }
            }
            if index == 0 { break; }
            index -= 1;
        }
    }
    let eocd_rel = eocd_rel.ok_or_else(|| BackupFailure::app(BACKUP_INVALID, "ZIP 中央目录缺失或损坏"))?;
    let eocd = &tail[eocd_rel..];
    let disk = u16::from_le_bytes(eocd[4..6].try_into().unwrap());
    let central_disk = u16::from_le_bytes(eocd[6..8].try_into().unwrap());
    let entries_on_disk = u16::from_le_bytes(eocd[8..10].try_into().unwrap());
    let entry_count = u16::from_le_bytes(eocd[10..12].try_into().unwrap()) as usize;
    let central_size = u32::from_le_bytes(eocd[12..16].try_into().unwrap()) as u64;
    let central_offset = u32::from_le_bytes(eocd[16..20].try_into().unwrap()) as u64;
    let eocd_absolute = (tail_start + eocd_rel) as u64;
    if disk != 0 || central_disk != 0 || entries_on_disk as usize != entry_count || entry_count == 0xffff || central_size == 0xffff_ffff || central_offset == 0xffff_ffff {
        return Err(BackupFailure::app(BACKUP_INVALID, "多卷或 ZIP64 备份不受支持"));
    }
    if entry_count > MAX_ARCHIVE_ENTRIES || central_size > MAX_CENTRAL_DIRECTORY_BYTES || central_offset + central_size > eocd_absolute {
        return Err(BackupFailure::app(BACKUP_INVALID, "ZIP 条目数或中央目录大小超出限制"));
    }
    let central = bytes.get(central_offset as usize..(central_offset + central_size) as usize).ok_or_else(|| BackupFailure::app(BACKUP_INVALID, "ZIP 中央目录条目损坏"))?;
    let mut names = HashSet::new();
    let mut offset = 0usize;
    let mut total = 0u64;
    for _ in 0..entry_count {
        if offset + 46 > central.len() || u32::from_le_bytes(central[offset..offset + 4].try_into().unwrap()) != 0x0201_4b50 {
            return Err(BackupFailure::app(BACKUP_INVALID, "ZIP 中央目录条目损坏"));
        }
        let creator = (u16::from_le_bytes(central[offset + 4..offset + 6].try_into().unwrap()) >> 8) as u8;
        let flags = u16::from_le_bytes(central[offset + 8..offset + 10].try_into().unwrap());
        let method = u16::from_le_bytes(central[offset + 10..offset + 12].try_into().unwrap());
        let compressed = u32::from_le_bytes(central[offset + 20..offset + 24].try_into().unwrap()) as u64;
        let uncompressed = u32::from_le_bytes(central[offset + 24..offset + 28].try_into().unwrap()) as u64;
        let name_size = u16::from_le_bytes(central[offset + 28..offset + 30].try_into().unwrap()) as usize;
        let extra_size = u16::from_le_bytes(central[offset + 30..offset + 32].try_into().unwrap()) as usize;
        let comment_size = u16::from_le_bytes(central[offset + 32..offset + 34].try_into().unwrap()) as usize;
        let disk_start = u16::from_le_bytes(central[offset + 34..offset + 36].try_into().unwrap());
        let external = u32::from_le_bytes(central[offset + 38..offset + 42].try_into().unwrap());
        let record = 46 + name_size + extra_size + comment_size;
        if offset + record > central.len() || disk_start != 0 || compressed == 0xffff_ffff || uncompressed == 0xffff_ffff {
            return Err(BackupFailure::app(BACKUP_INVALID, "ZIP 条目越界或使用不支持的 ZIP64 字段"));
        }
        if flags & 0x0001 != 0 {
            return Err(BackupFailure::app(BACKUP_INVALID, "加密 ZIP 不受支持"));
        }
        if method != 0 && method != 8 {
            return Err(BackupFailure::app(BACKUP_INVALID, "ZIP 压缩方式不受支持"));
        }
        let raw_name = &central[offset + 46..offset + 46 + name_size];
        let name = std::str::from_utf8(raw_name).map_err(|_| BackupFailure::app(BACKUP_INVALID, "ZIP 文件名不是有效 UTF-8"))?;
        let is_dir = name.ends_with('/') || name.ends_with('\\');
        let normalized = normalize_archive_path(name)?;
        let collision = normalized.to_lowercase();
        if !names.insert(collision) {
            return Err(BackupFailure::app(BACKUP_INVALID, format!("ZIP 包含重名条目: {normalized}")));
        }
        let unix_mode = external >> 16;
        if external & 0x0000_0400 != 0 {
            return Err(BackupFailure::app(BACKUP_INVALID, format!("ZIP 包含 Windows reparse point: {normalized}")));
        }
        if creator == 3 && unix_mode & 0o170000 == 0o120000 {
            return Err(BackupFailure::app(BACKUP_INVALID, format!("ZIP 包含符号链接: {normalized}")));
        }
        if creator == 3 && unix_mode != 0 && unix_mode & 0o170000 != 0 && unix_mode & 0o170000 != 0o100000 && unix_mode & 0o170000 != 0o040000 {
            return Err(BackupFailure::app(BACKUP_INVALID, format!("ZIP 包含不支持的文件类型: {normalized}")));
        }
        if !is_dir {
            if normalized == "manifest.json" && uncompressed > 16 * 1024 * 1024 {
                return Err(BackupFailure::app(BACKUP_INVALID, "manifest.json 超出大小限制"));
            }
            if normalized == ".compliance-vault" && uncompressed > 1024 * 1024 {
                return Err(BackupFailure::app(BACKUP_INVALID, "公司元数据超出大小限制"));
            }
            if uncompressed > MAX_FILE_BYTES {
                return Err(BackupFailure::app(BACKUP_INVALID, format!("ZIP 文件过大: {normalized}")));
            }
            total += uncompressed;
            if total > MAX_TOTAL_UNCOMPRESSED {
                return Err(BackupFailure::app(BACKUP_INVALID, "ZIP 解压后总大小超出限制"));
            }
            if uncompressed > 1024 * 1024 && (compressed == 0 || uncompressed / compressed.max(1) > MAX_COMPRESSION_RATIO) {
                return Err(BackupFailure::app(BACKUP_INVALID, format!("ZIP 压缩比异常: {normalized}")));
            }
        }
        offset += record;
    }
    if offset != central.len() {
        return Err(BackupFailure::app(BACKUP_INVALID, "ZIP 中央目录包含未识别数据"));
    }
    Ok(())
}

fn required_tables(conn: &Connection) -> Result<(), BackupFailure> {
    let integrity: String = conn.query_row("PRAGMA integrity_check", [], |row| row.get(0)).map_err(|e| BackupFailure::app(BACKUP_INVALID, e.to_string()))?;
    if integrity != "ok" {
        return Err(BackupFailure::app(BACKUP_INVALID, "备份数据库完整性检查失败"));
    }
    let mut stmt = conn.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").map_err(|e| BackupFailure::app(BACKUP_INVALID, e.to_string()))?;
    let names = stmt.query_map([], |row| row.get::<_, String>(0)).map_err(|e| BackupFailure::app(BACKUP_INVALID, e.to_string()))?;
    let mut tables = HashSet::new();
    for name in names {
        tables.insert(name.map_err(|e| BackupFailure::app(BACKUP_INVALID, e.to_string()))?);
    }
    for table in ["regulation_files", "articles", "settings"] {
        if !tables.contains(table) {
            return Err(BackupFailure::app(BACKUP_INVALID, format!("备份数据库缺少必需表: {table}")));
        }
    }
    schema_version(conn)?;
    Ok(())
}

fn schema_version(conn: &Connection) -> Result<i64, BackupFailure> {
    let tables: Vec<String> = conn.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").and_then(|mut stmt| {
        let rows = stmt.query_map([], |row| row.get::<_, String>(0))?;
        rows.collect::<Result<Vec<_>, _>>()
    }).map_err(|e| BackupFailure::app(BACKUP_INVALID, e.to_string()))?;
    if !tables.iter().any(|name| name == "settings") {
        return Ok(0);
    }
    let value: Option<String> = conn.query_row("SELECT value FROM settings WHERE key = 'schema_version'", [], |row| row.get(0)).ok();
    let Some(value) = value else { return Ok(0) };
    let parsed = value.parse::<i64>().map_err(|_| BackupFailure::app(BACKUP_INVALID, "备份数据库 schema_version 无效"))?;
    if parsed < 0 {
        return Err(BackupFailure::app(BACKUP_INVALID, "备份数据库 schema_version 无效"));
    }
    if parsed > CURRENT_SCHEMA_VERSION {
        return Err(BackupFailure::app(BACKUP_INVALID, format!("备份数据库 schema_version={parsed} 高于当前支持版本 {CURRENT_SCHEMA_VERSION}")));
    }
    Ok(parsed)
}

pub fn remove_sensitive_settings(conn: &Connection) -> Result<(), BackupFailure> {
    conn.pragma_update(None, "secure_delete", "ON").map_err(|e| BackupFailure::app(BACKUP_INVALID, e.to_string()))?;
    let mut stmt = conn.prepare("SELECT key FROM settings").map_err(|e| BackupFailure::app(BACKUP_INVALID, e.to_string()))?;
    let keys = stmt.query_map([], |row| row.get::<_, String>(0)).map_err(|e| BackupFailure::app(BACKUP_INVALID, e.to_string()))?;
    let secret: Vec<String> = keys.filter_map(|key| key.ok()).filter(|key| is_sensitive_setting(key)).collect();
    if !secret.is_empty() {
        let tx = conn.unchecked_transaction().map_err(|e| BackupFailure::app(BACKUP_INVALID, e.to_string()))?;
        for key in &secret {
            tx.execute("DELETE FROM settings WHERE key = ?1", [key]).map_err(|e| BackupFailure::app(BACKUP_INVALID, e.to_string()))?;
        }
        tx.commit().map_err(|e| BackupFailure::app(BACKUP_INVALID, e.to_string()))?;
    }
    conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE); PRAGMA journal_mode = DELETE; VACUUM; PRAGMA journal_mode = DELETE;")
        .map_err(|e| BackupFailure::app(BACKUP_INVALID, e.to_string()))?;
    Ok(())
}

fn assert_no_secrets(conn: &Connection) -> Result<(), BackupFailure> {
    let mut stmt = conn.prepare("SELECT key FROM settings").map_err(|_| BackupFailure::app(BACKUP_INVALID, "无法验证备份数据库设置"))?;
    let rows = stmt.query_map([], |row| row.get::<_, String>(0)).map_err(|_| BackupFailure::app(BACKUP_INVALID, "无法验证备份数据库设置"))?;
    for row in rows {
        let key = row.map_err(|_| BackupFailure::app(BACKUP_INVALID, "无法验证备份数据库设置"))?;
        if is_sensitive_setting(&key) {
            return Err(BackupFailure::app(BACKUP_INVALID, "备份数据库包含未清除的密钥设置"));
        }
    }
    Ok(())
}

fn assert_company_identity(conn: &Connection, expected: Option<&str>) -> Result<(), BackupFailure> {
    let Some(expected) = expected.filter(|id| !id.is_empty()) else { return Ok(()) };
    let mut stmt = conn.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").map_err(|e| BackupFailure::app(BACKUP_INVALID, e.to_string()))?;
    let tables = stmt.query_map([], |row| row.get::<_, String>(0)).map_err(|e| BackupFailure::app(BACKUP_INVALID, e.to_string()))?.collect::<Result<Vec<_>, _>>().map_err(|e| BackupFailure::app(BACKUP_INVALID, e.to_string()))?;
    let mut legacy = HashSet::new();
    let mut contains_expected = false;
    let mut accept = |raw: String, source: &str| -> Result<(), BackupFailure> {
        if raw == expected {
            contains_expected = true;
            return Ok(());
        }
        if !raw.is_empty() && raw.chars().all(|ch| ch.is_ascii_digit()) {
            legacy.insert(raw);
            return Ok(());
        }
        Err(BackupFailure::app(RESTORE_CONFLICT, format!("{source} 中存在其他公司 ID，拒绝恢复")))
    };
    if tables.iter().any(|name| name == "companies") {
        let mut stmt = conn.prepare("SELECT id FROM companies").map_err(|e| BackupFailure::app(BACKUP_INVALID, e.to_string()))?;
        let ids = stmt.query_map([], |row| row.get::<_, String>(0)).map_err(|e| BackupFailure::app(BACKUP_INVALID, e.to_string()))?;
        for id in ids {
            accept(id.map_err(|e| BackupFailure::app(BACKUP_INVALID, e.to_string()))?, "备份企业资料")?;
        }
    }
    for table in &tables {
        let escaped = table.replace('"', "\"\"");
        let mut info = conn.prepare(&format!("PRAGMA table_info(\"{escaped}\")")).map_err(|e| BackupFailure::app(BACKUP_INVALID, e.to_string()))?;
        let columns = info.query_map([], |row| row.get::<_, String>(1)).map_err(|e| BackupFailure::app(BACKUP_INVALID, e.to_string()))?.collect::<Result<Vec<_>, _>>().map_err(|e| BackupFailure::app(BACKUP_INVALID, e.to_string()))?;
        if !columns.iter().any(|column| column == "company_id") {
            continue;
        }
        let mut stmt = conn.prepare(&format!("SELECT DISTINCT company_id FROM \"{escaped}\" WHERE company_id IS NOT NULL")).map_err(|e| BackupFailure::app(BACKUP_INVALID, e.to_string()))?;
        let ids = stmt.query_map([], |row| row.get::<_, String>(0)).map_err(|e| BackupFailure::app(BACKUP_INVALID, e.to_string()))?;
        for id in ids {
            accept(id.map_err(|e| BackupFailure::app(BACKUP_INVALID, e.to_string()))?, &format!("备份表 {table}"))?;
        }
    }
    if legacy.len() > 1 || (!legacy.is_empty() && contains_expected) {
        return Err(BackupFailure::app(RESTORE_CONFLICT, "备份混有多个或新旧混合的企业 ID，拒绝恢复"));
    }
    Ok(())
}

fn copy_database(src: &Connection, dest: &Path) -> Result<(), BackupFailure> {
    let mut dst = Connection::open(dest).map_err(|e| BackupFailure::app(BACKUP_INVALID, e.to_string()))?;
    {
        let backup = Backup::new(src, &mut dst).map_err(|_| BackupFailure::app(BACKUP_INVALID, "当前 SQLite 驱动不支持一致性备份"))?;
        backup.step(-1).map_err(|e| BackupFailure::app(BACKUP_INVALID, e.to_string()))?;
    }
    dst.close().map_err(|(_, e)| BackupFailure::app(BACKUP_INVALID, e.to_string()))?;
    Ok(())
}

fn ordinary_file(path: &Path) -> bool {
    fs::symlink_metadata(path).map(|meta| meta.is_file() && !meta.file_type().is_symlink()).unwrap_or(false)
}

fn copy_tree(src: &Path, dst: &Path, label: &str) -> Result<(), BackupFailure> {
    let meta = fs::symlink_metadata(src).map_err(|e| BackupFailure::Other(e.to_string()))?;
    if meta.file_type().is_symlink() || !meta.is_dir() {
        return Err(BackupFailure::app(BACKUP_INVALID, format!("资产根目录无效: {label}")));
    }
    fs::create_dir_all(dst).map_err(|e| BackupFailure::Other(e.to_string()))?;
    let mut entries = fs::read_dir(src).map_err(|e| BackupFailure::Other(e.to_string()))?.collect::<Result<Vec<_>, _>>().map_err(|e| BackupFailure::Other(e.to_string()))?;
    entries.sort_by_key(|entry| entry.file_name());
    for entry in entries {
        let kind = entry.file_type().map_err(|e| BackupFailure::Other(e.to_string()))?;
        let name = entry.file_name();
        if kind.is_symlink() {
            return Err(BackupFailure::app(BACKUP_INVALID, format!("备份资产不能包含符号链接: {label}/{}", name.to_string_lossy())));
        }
        if kind.is_dir() {
            copy_tree(&entry.path(), &dst.join(name), label)?;
        } else if kind.is_file() {
            fs::copy(entry.path(), dst.join(name)).map_err(|e| BackupFailure::Other(e.to_string()))?;
        } else {
            return Err(BackupFailure::app(BACKUP_INVALID, format!("备份包含不支持的文件类型: {label}")));
        }
    }
    Ok(())
}

fn create_snapshot(conn: &Connection, root: &Path, company_id: Option<&str>) -> Result<(PathBuf, BackupManifest), BackupFailure> {
    let snapshot = std::env::temp_dir().join(format!("cv-backup-snapshot-{}", new_uuid()));
    fs::create_dir_all(&snapshot).map_err(|e| BackupFailure::Other(e.to_string()))?;
    let result = (|| {
        let source_db = root.join("compliance-vault.db");
        if !source_db.exists() {
            return Err(BackupFailure::app(FILE_NOT_FOUND, "当前企业数据库不存在"));
        }
        let raw = snapshot.join("compliance-vault.raw.db");
        copy_database(conn, &raw)?;
        {
            let sanitized = Connection::open(&raw).map_err(|e| BackupFailure::app(BACKUP_INVALID, e.to_string()))?;
            required_tables(&sanitized)?;
            remove_sensitive_settings(&sanitized)?;
            sanitized.close().map_err(|(_, e)| BackupFailure::app(BACKUP_INVALID, e.to_string()))?;
        }
        let final_db = snapshot.join("compliance-vault.db");
        fs::rename(&raw, &final_db).map_err(|e| BackupFailure::Other(e.to_string()))?;
        {
            let verify = Connection::open_with_flags(&final_db, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(|e| BackupFailure::app(BACKUP_INVALID, e.to_string()))?;
            required_tables(&verify)?;
            assert_no_secrets(&verify)?;
            assert_company_identity(&verify, company_id)?;
        }
        let metadata = root.join(".compliance-vault");
        if metadata.exists() {
            if !ordinary_file(&metadata) {
                return Err(BackupFailure::app(BACKUP_INVALID, "公司元数据必须是普通文件"));
            }
            fs::copy(&metadata, snapshot.join(".compliance-vault")).map_err(|e| BackupFailure::Other(e.to_string()))?;
        }
        let mut assets = Vec::new();
        for asset in ASSET_ROOTS {
            let source = root.join(asset);
            if !source.exists() { continue; }
            copy_tree(&source, &snapshot.join(asset), asset)?;
            assets.push((*asset).to_string());
        }
        if let Some(company_id) = company_id {
            if let Some(configured) = external_vault(conn, root)? {
                copy_external_vault(conn, &configured, &snapshot, company_id, &mut assets)?;
            }
        }
        let files = list_files(&snapshot)?;
        if files.len() > MAX_ARCHIVE_ENTRIES {
            return Err(BackupFailure::app(BACKUP_INVALID, "备份文件数量超出限制"));
        }
        let total: u64 = files.iter().map(|file| file.size).sum();
        if files.iter().any(|file| file.size > MAX_FILE_BYTES) || total > MAX_TOTAL_UNCOMPRESSED {
            return Err(BackupFailure::app(BACKUP_INVALID, "备份文件大小超出限制"));
        }
        let manifest = BackupManifest {
            kind: "compliance-vault-backup".into(),
            version: BACKUP_VERSION,
            company_id: company_id.map(|id| id.to_string()),
            created_at: crate::util::now_ms(),
            files,
            assets,
            legacy: None,
        };
        fs::write(snapshot.join("manifest.json"), serde_json::to_vec_pretty(&manifest).map_err(|e| BackupFailure::Other(e.to_string()))?).map_err(|e| BackupFailure::Other(e.to_string()))?;
        Ok((snapshot.clone(), manifest))
    })();
    if result.is_err() {
        let _ = fs::remove_dir_all(&snapshot);
    }
    result
}

fn external_vault(conn: &Connection, root: &Path) -> Result<Option<PathBuf>, BackupFailure> {
    let value: Option<String> = conn.query_row("SELECT value FROM settings WHERE key = 'vaultPath'", [], |row| row.get(0)).ok();
    let Some(value) = value.filter(|text| !text.trim().is_empty() && text != "vault") else { return Ok(None) };
    let configured = absolute_path(&value, "Vault")?;
    let local = root.join("vault");
    if configured == local { return Ok(None); }
    Ok(Some(configured))
}

fn copy_external_vault(conn: &Connection, vault: &Path, snapshot: &Path, company_id: &str, assets: &mut Vec<String>) -> Result<(), BackupFailure> {
    if !vault.exists() { return Ok(()) }
    let meta = fs::symlink_metadata(vault).map_err(|e| BackupFailure::Other(e.to_string()))?;
    if meta.file_type().is_symlink() || !meta.is_dir() {
        return Err(BackupFailure::app(BACKUP_INVALID, "配置的外部 Vault 必须是普通目录"));
    }
    let mut owned = Vec::new();
    let mut stmt = conn.prepare("SELECT id, regulation_name FROM regulation_files").map_err(|e| BackupFailure::app(BACKUP_INVALID, e.to_string()))?;
    let files = stmt.query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))).map_err(|e| BackupFailure::app(BACKUP_INVALID, e.to_string()))?;
    for file in files {
        let (id, name) = file.map_err(|e| BackupFailure::app(BACKUP_INVALID, e.to_string()))?;
        let paths = get_vault_artifact_relative_paths(&name, &id, Some(company_id));
        owned.push(paths.regulation);
        owned.push(paths.assessment);
    }
    if crate::db::table_exists(conn, "reports").unwrap_or(false) {
        let mut stmt = conn.prepare("SELECT id FROM reports").map_err(|e| BackupFailure::app(BACKUP_INVALID, e.to_string()))?;
        let ids = stmt.query_map([], |row| row.get::<_, String>(0)).map_err(|e| BackupFailure::app(BACKUP_INVALID, e.to_string()))?;
        for id in ids {
            owned.push(get_vault_report_relative_path(&id.map_err(|e| BackupFailure::app(BACKUP_INVALID, e.to_string()))?, company_id));
        }
    }
    let mut copied = false;
    for relative in owned {
        let source = relative.split('/').fold(vault.to_path_buf(), |path, part| path.join(part));
        if !crate::path_security::is_within(vault, &source) || !source.is_file() {
            continue;
        }
        if fs::symlink_metadata(&source).map(|meta| meta.file_type().is_symlink()).unwrap_or(true) {
            return Err(BackupFailure::app(BACKUP_INVALID, format!("备份不接受符号链接: {relative}")));
        }
        let destination = relative.split('/').fold(snapshot.join("vault"), |path, part| path.join(part));
        if let Some(parent) = destination.parent() {
            fs::create_dir_all(parent).map_err(|e| BackupFailure::Other(e.to_string()))?;
        }
        fs::copy(&source, &destination).map_err(|e| BackupFailure::Other(e.to_string()))?;
        copied = true;
    }
    if copied && !assets.iter().any(|asset| asset == "vault") {
        assets.push("vault".into());
    }
    Ok(())
}

fn archive_directory(directory: &Path, output: &Path) -> Result<(), BackupFailure> {
    let files = list_files(directory)?;
    let mut entries = Vec::new();
    for entry in files {
        let source = entry.path.split('/').fold(directory.to_path_buf(), |path, part| path.join(part));
        let bytes = fs::read(&source).map_err(|e| BackupFailure::Other(e.to_string()))?;
        entries.push((entry.path.replace('\\', "/"), bytes));
    }
    fs::write(output, zip_io::write_zip(&entries)).map_err(|e| BackupFailure::Other(e.to_string()))?;
    Ok(())
}

pub fn create_backup_archive(conn: &Connection, data_path: &Path, output_path: &Path, company_id: Option<&str>) -> Result<BackupManifest, BackupFailure> {
    create_backup_archive_with(conn, data_path, output_path, company_id, &|from, to| fs::rename(from, to))
}

pub fn create_backup_archive_with(
    conn: &Connection,
    data_path: &Path,
    output_path: &Path,
    company_id: Option<&str>,
    install: &dyn Fn(&Path, &Path) -> std::io::Result<()>,
) -> Result<BackupManifest, BackupFailure> {
    let output = absolute_path(&output_path.to_string_lossy(), "备份输出")?;
    let root = absolute_path(&data_path.to_string_lossy(), "企业数据")?;
    if let Some(parent) = output.parent() {
        fs::create_dir_all(parent).map_err(|e| BackupFailure::Other(e.to_string()))?;
    }
    if output.exists() {
        let stat = fs::symlink_metadata(&output).map_err(|e| BackupFailure::Other(e.to_string()))?;
        if stat.file_type().is_symlink() || !stat.is_file() {
            return Err(BackupFailure::app(INVALID_PATH, "备份输出目标必须是普通文件"));
        }
    }
    let temporary = output.parent().unwrap_or(Path::new(".")).join(format!(".{}.cv-{}.tmp", output.file_name().and_then(|n| n.to_str()).unwrap_or("backup"), new_uuid()));
    let (snapshot, manifest) = create_snapshot(conn, &root, company_id)?;
    let archived = (|| {
        archive_directory(&snapshot, &temporary)?;
        install(&temporary, &output).map_err(|error| BackupFailure::Other(error.to_string()))?;
        Ok(manifest)
    })();
    let _ = fs::remove_dir_all(&snapshot);
    let _ = fs::remove_file(&temporary);
    archived
}

fn read_company_metadata(directory: &Path) -> Result<Option<CompanyMetadata>, BackupFailure> {
    let path = directory.join(".compliance-vault");
    if !path.exists() { return Ok(None); }
    if !ordinary_file(&path) {
        return Err(BackupFailure::app(BACKUP_INVALID, "公司元数据不是普通文件"));
    }
    let raw = fs::read(&path).map_err(|_| BackupFailure::app(BACKUP_INVALID, "公司元数据无法解析"))?;
    let value: serde_json::Value = serde_json::from_slice(&raw).map_err(|_| BackupFailure::app(BACKUP_INVALID, "公司元数据无法解析"))?;
    let company_id = value.get("companyId").and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
    let company_name = value.get("companyName").and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
    if company_id.is_empty() || company_name.is_empty() {
        return Err(BackupFailure::app(BACKUP_INVALID, "公司元数据缺少有效 ID 或名称"));
    }
    Ok(Some(CompanyMetadata {
        version: value.get("version").and_then(|v| v.as_i64()).unwrap_or(1),
        company_id,
        company_name,
        industry: value.get("industry").and_then(|v| v.as_str()).unwrap_or("").to_string(),
        created_at: value.get("createdAt").and_then(|v| v.as_i64()).unwrap_or_else(crate::util::now_ms),
        schema_version: value.get("schemaVersion").and_then(|v| v.as_i64()).unwrap_or(0),
    }))
}

fn verify_extracted(extracted: &Path) -> Result<BackupInspection, BackupFailure> {
    for entry in fs::read_dir(extracted).map_err(|e| BackupFailure::Other(e.to_string()))? {
        let entry = entry.map_err(|e| BackupFailure::Other(e.to_string()))?;
        let name = entry.file_name().to_string_lossy().to_string();
        if !ALLOWED_ROOT.contains(&name.as_str()) {
            return Err(BackupFailure::app(BACKUP_INVALID, format!("备份包含不允许的顶层路径: {name}")));
        }
        let kind = entry.file_type().map_err(|e| BackupFailure::Other(e.to_string()))?;
        if kind.is_symlink() {
            return Err(BackupFailure::app(BACKUP_INVALID, "备份不能包含符号链接"));
        }
        if !kind.is_file() && !kind.is_dir() {
            return Err(BackupFailure::app(BACKUP_INVALID, "备份包含不支持的文件类型"));
        }
    }
    let db_path = extracted.join("compliance-vault.db");
    if !db_path.exists() {
        return Err(BackupFailure::app(BACKUP_INVALID, "备份缺少 compliance-vault.db"));
    }
    if !ordinary_file(&db_path) {
        return Err(BackupFailure::app(BACKUP_INVALID, "备份数据库必须是普通文件"));
    }
    let metadata = read_company_metadata(extracted)?;
    let manifest_path = extracted.join("manifest.json");
    if !manifest_path.exists() {
        let db = Connection::open(&db_path).map_err(|e| BackupFailure::app(BACKUP_INVALID, e.to_string()))?;
        required_tables(&db)?;
        remove_sensitive_settings(&db)?;
        db.close().map_err(|(_, e)| BackupFailure::app(BACKUP_INVALID, e.to_string()))?;
    }
    {
        let db = Connection::open_with_flags(&db_path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(|e| BackupFailure::app(BACKUP_INVALID, e.to_string()))?;
        required_tables(&db)?;
        assert_no_secrets(&db)?;
    }
    let manifest = if manifest_path.exists() {
        if !ordinary_file(&manifest_path) {
            return Err(BackupFailure::app(BACKUP_INVALID, "manifest.json 必须是普通文件"));
        }
        parse_manifest(&fs::read(&manifest_path).map_err(|_| BackupFailure::app(BACKUP_INVALID, "备份 manifest.json 无法解析"))?, metadata.as_ref())?
    } else {
        BackupManifest {
            kind: "compliance-vault-backup".into(),
            version: 1,
            company_id: metadata.as_ref().map(|meta| meta.company_id.clone()),
            created_at: 0,
            files: Vec::new(),
            assets: ASSET_ROOTS.iter().filter(|asset| extracted.join(asset).exists()).map(|asset| (*asset).to_string()).collect(),
            legacy: Some(true),
        }
    };
    let actual = list_files(extracted)?;
    if actual.len() > MAX_ARCHIVE_ENTRIES {
        return Err(BackupFailure::app(BACKUP_INVALID, "备份文件数量超出限制"));
    }
    let total: u64 = actual.iter().map(|file| file.size).sum();
    if total > MAX_TOTAL_UNCOMPRESSED {
        return Err(BackupFailure::app(BACKUP_INVALID, "备份解压后总大小超出限制"));
    }
    if manifest.legacy != Some(true) {
        let mut expected = HashMap::new();
        for file in &manifest.files {
            let normalized = normalize_archive_path(&file.path)?;
            if expected.contains_key(&normalized) || normalized == "manifest.json" || !file.sha256.chars().all(|ch| ch.is_ascii_hexdigit()) || file.sha256.len() != 64 {
                return Err(BackupFailure::app(BACKUP_INVALID, format!("manifest 文件记录无效: {normalized}")));
            }
            expected.insert(normalized, file.clone());
        }
        let actual_without: Vec<_> = actual.iter().filter(|file| file.path != "manifest.json").cloned().collect();
        if expected.len() != actual_without.len() {
            return Err(BackupFailure::app(BACKUP_INVALID, "manifest 文件清单数量不匹配"));
        }
        for file in &actual_without {
            let Some(declared) = expected.get(&file.path) else {
                return Err(BackupFailure::app(BACKUP_INVALID, format!("备份文件哈希或大小校验失败: {}", file.path)));
            };
            if declared.size != file.size || !declared.sha256.eq_ignore_ascii_case(&file.sha256) {
                return Err(BackupFailure::app(BACKUP_INVALID, format!("备份文件哈希或大小校验失败: {}", file.path)));
            }
        }
    }
    Ok(BackupInspection { manifest, company_metadata: metadata, has_database: true, files: actual })
}

fn parse_manifest(bytes: &[u8], metadata: Option<&CompanyMetadata>) -> Result<BackupManifest, BackupFailure> {
    let value: serde_json::Value = serde_json::from_slice(bytes).map_err(|_| BackupFailure::app(BACKUP_INVALID, "备份 manifest.json 无法解析"))?;
    let obj = value.as_object().ok_or_else(|| BackupFailure::app(BACKUP_INVALID, "备份 manifest 版本或结构无效"))?;
    let kind = obj.get("type").and_then(|v| v.as_str()).unwrap_or("");
    let version = obj.get("version").and_then(|v| v.as_i64()).unwrap_or(-1);
    let created = obj.get("createdAt").and_then(|v| v.as_i64());
    let company = obj.get("companyId");
    let files = obj.get("files").and_then(|v| v.as_array());
    let assets = obj.get("assets").and_then(|v| v.as_array());
    let company_ok = company.is_some_and(|v| v.is_null() || v.is_string());
    if kind != "compliance-vault-backup" || !(1..=BACKUP_VERSION).contains(&version) || files.is_none() || assets.is_none() || !company_ok || created.is_none_or(|n| n < 0) {
        return Err(BackupFailure::app(BACKUP_INVALID, "备份 manifest 版本或结构无效"));
    }
    let files = serde_json::from_value::<Vec<BackupManifestFile>>(obj.get("files").cloned().unwrap_or(serde_json::Value::Null)).map_err(|_| BackupFailure::app(BACKUP_INVALID, "备份 manifest 版本或结构无效"))?;
    let assets = serde_json::from_value::<Vec<String>>(obj.get("assets").cloned().unwrap_or(serde_json::Value::Null)).map_err(|_| BackupFailure::app(BACKUP_INVALID, "备份 manifest 版本或结构无效"))?;
    if files.len() > MAX_ARCHIVE_ENTRIES {
        return Err(BackupFailure::app(BACKUP_INVALID, "备份 manifest 版本或结构无效"));
    }
    if assets.iter().any(|asset| !ASSET_ROOTS.contains(&asset.as_str())) || assets.iter().collect::<HashSet<_>>().len() != assets.len() {
        return Err(BackupFailure::app(BACKUP_INVALID, "manifest 中的资产目录无效"));
    }
    let company_id = company.and_then(|v| v.as_str().map(|s| s.to_string()));
    if let (Some(company_id), Some(metadata)) = (&company_id, metadata) {
        if company_id != &metadata.company_id {
            return Err(BackupFailure::app(BACKUP_INVALID, "manifest 与公司元数据的 ID 不一致"));
        }
    }
    Ok(BackupManifest { kind: kind.into(), version, company_id, created_at: created.unwrap_or(0), files, assets, legacy: None })
}

fn extract_and_verify(archive: &Path) -> Result<(PathBuf, BackupInspection), BackupFailure> {
    let source = validate_secure_file_path(&archive.to_string_lossy(), &{
        let mut options = PathValidationOptions::new();
        options.check_exists = true;
        options
    }).map_err(|error| BackupFailure::app(INVALID_PATH, error.message))?;
    read_zip_directory(&source)?;
    let directory = std::env::temp_dir().join(format!("cv-backup-import-{}", new_uuid()));
    fs::create_dir_all(&directory).map_err(|e| BackupFailure::Other(e.to_string()))?;
    let extracted = (|| {
        extract_zip(&source, &directory)?;
        verify_extracted(&directory)
    })();
    match extracted {
        Ok(inspection) => Ok((directory, inspection)),
        Err(error) => {
            let _ = fs::remove_dir_all(&directory);
            Err(error)
        }
    }
}

fn extract_zip(source: &Path, directory: &Path) -> Result<(), BackupFailure> {
    let bytes = fs::read(source).map_err(|e| BackupFailure::app(BACKUP_INVALID, e.to_string()))?;
    let entries = zip_io::read_zip(&bytes).map_err(|error| BackupFailure::app(BACKUP_INVALID, error))?;
    for (name, data) in entries {
        let normalized = normalize_archive_path(&name)?;
        let dest = normalized.split('/').fold(directory.to_path_buf(), |path, part| path.join(part));
        if !crate::path_security::is_within(directory, &dest) {
            return Err(BackupFailure::app(BACKUP_INVALID, "备份路径越界"));
        }
        if name.ends_with('/') {
            fs::create_dir_all(&dest).map_err(|e| BackupFailure::Other(e.to_string()))?;
            continue;
        }
        if let Some(parent) = dest.parent() {
            fs::create_dir_all(parent).map_err(|e| BackupFailure::Other(e.to_string()))?;
        }
        fs::write(&dest, data).map_err(|e| BackupFailure::Other(e.to_string()))?;
    }
    Ok(())
}

pub fn inspect_backup_archive(archive: &Path) -> Result<BackupInspection, BackupFailure> {
    let (directory, inspection) = extract_and_verify(archive)?;
    let _ = fs::remove_dir_all(directory);
    Ok(inspection)
}

fn rewrite_restored_settings(db_path: &Path, target_root: &Path) -> Result<(), BackupFailure> {
    let conn = Connection::open(db_path).map_err(|e| BackupFailure::app(BACKUP_INVALID, e.to_string()))?;
    required_tables(&conn)?;
    conn.pragma_update(None, "secure_delete", "ON").map_err(|e| BackupFailure::app(BACKUP_INVALID, e.to_string()))?;
    let tx = conn.unchecked_transaction().map_err(|e| BackupFailure::app(BACKUP_INVALID, e.to_string()))?;
    let mut stmt = tx.prepare("SELECT key, value FROM settings").map_err(|e| BackupFailure::app(BACKUP_INVALID, e.to_string()))?;
    let rows = stmt.query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))).map_err(|e| BackupFailure::app(BACKUP_INVALID, e.to_string()))?.collect::<Result<Vec<_>, _>>().map_err(|e| BackupFailure::app(BACKUP_INVALID, e.to_string()))?;
    drop(stmt);
    let vault = target_root.join("vault").to_string_lossy().to_string();
    for (key, value) in rows {
        if is_sensitive_setting(&key) {
            tx.execute("DELETE FROM settings WHERE key = ?1", [&key]).map_err(|e| BackupFailure::app(BACKUP_INVALID, e.to_string()))?;
        } else if key == "vaultPath" {
            tx.execute("UPDATE settings SET value = ?1 WHERE key = ?2", rusqlite::params![vault, key]).map_err(|e| BackupFailure::app(BACKUP_INVALID, e.to_string()))?;
        } else if key.to_ascii_lowercase().contains("path") || key.to_ascii_lowercase().contains("directory") || key.to_ascii_lowercase().contains("dir") {
            if Path::new(&value).is_absolute() {
                tx.execute("UPDATE settings SET value = '' WHERE key = ?1", [&key]).map_err(|e| BackupFailure::app(BACKUP_INVALID, e.to_string()))?;
            }
        }
    }
    tx.execute("INSERT OR REPLACE INTO settings (key, value) VALUES ('vaultPath', ?1)", [&vault]).map_err(|e| BackupFailure::app(BACKUP_INVALID, e.to_string()))?;
    tx.commit().map_err(|e| BackupFailure::app(BACKUP_INVALID, e.to_string()))?;
    conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE); PRAGMA journal_mode = DELETE; VACUUM; PRAGMA journal_mode = DELETE;").map_err(|e| BackupFailure::app(BACKUP_INVALID, e.to_string()))?;
    required_tables(&conn)?;
    assert_no_secrets(&conn)?;
    conn.close().map_err(|(_, e)| BackupFailure::app(BACKUP_INVALID, e.to_string()))?;
    Ok(())
}

fn write_company_metadata(target: &Path, company: &CompanyMetadata) -> Result<(), BackupFailure> {
    let mut value = company.clone();
    value.version = 1;
    if let Ok(conn) = Connection::open_with_flags(target.join("compliance-vault.db"), rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY) {
        if let Ok(v) = schema_version(&conn) {
            value.schema_version = v;
        }
    }
    let bytes = serde_json::to_vec_pretty(&value).map_err(|e| BackupFailure::Other(e.to_string()))?;
    fs::write(target.join(".compliance-vault"), bytes).map_err(|e| BackupFailure::Other(e.to_string()))?;
    Ok(())
}

pub fn restore_backup_archive(archive: &Path, target_root: &Path, options: RestoreOptions<'_>) -> Result<BackupManifest, BackupFailure> {
    let target = absolute_path(&target_root.to_string_lossy(), "恢复目标")?;
    if target.parent().is_none() {
        return Err(BackupFailure::app(INVALID_PATH, "不能将备份恢复到磁盘根目录"));
    }
    let (prepared, inspection) = extract_and_verify(archive)?;
    let outcome = (|| {
        let backup_company = inspection.manifest.company_id.clone().or_else(|| inspection.company_metadata.as_ref().map(|m| m.company_id.clone()));
        if let (Some(left), Some(right)) = (&inspection.manifest.company_id, inspection.company_metadata.as_ref()) {
            if left != &right.company_id {
                return Err(BackupFailure::app(BACKUP_INVALID, "备份 manifest 与公司元数据不一致"));
            }
        }
        if let Some(expected) = options.expected_company_id {
            if backup_company.as_ref().is_some_and(|id| id != expected) {
                return Err(BackupFailure::app(RESTORE_CONFLICT, "备份所属公司 ID 与目标公司不一致，拒绝覆盖"));
            }
        }
        if let Some(target_company) = &options.target_company {
            if backup_company.as_ref().is_some_and(|id| id != &target_company.company_id) {
                return Err(BackupFailure::app(RESTORE_CONFLICT, "目标公司 ID 与备份公司 ID 不一致"));
            }
        }
        {
            let db = Connection::open_with_flags(prepared.join("compliance-vault.db"), rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(|e| BackupFailure::app(BACKUP_INVALID, e.to_string()))?;
            required_tables(&db)?;
            assert_no_secrets(&db)?;
            let expected = options.expected_company_id.or(options.target_company.as_ref().map(|c| c.company_id.as_str())).or(backup_company.as_deref());
            assert_company_identity(&db, expected)?;
        }
        let old_root = PathBuf::from(format!("{}.restore-old-{}", target.display(), new_uuid()));
        let mut moved_old = false;
        let mut moved_new = false;
        let swapped = (|| {
            if target.exists() {
                let stat = fs::symlink_metadata(&target).map_err(|e| BackupFailure::Other(e.to_string()))?;
                if stat.file_type().is_symlink() || !stat.is_dir() {
                    return Err(BackupFailure::app(RESTORE_CONFLICT, "恢复目标必须是普通目录"));
                }
                fs::rename(&target, &old_root).map_err(|e| BackupFailure::Other(e.to_string()))?;
                moved_old = true;
            }
            fs::rename(&prepared, &target).map_err(|e| BackupFailure::Other(e.to_string()))?;
            moved_new = true;
            rewrite_restored_settings(&target.join("compliance-vault.db"), &target)?;
            fs::create_dir_all(target.join("vault")).map_err(|e| BackupFailure::Other(e.to_string()))?;
            if let Some(company) = &options.target_company {
                write_company_metadata(&target, company)?;
            } else if let Some(company) = &inspection.company_metadata {
                write_company_metadata(&target, company)?;
            }
            if let Some(validate) = options.validate_restored {
                validate().map_err(BackupFailure::Other)?;
            }
            if moved_old {
                let _ = fs::remove_dir_all(&old_root);
            }
            Ok(inspection.manifest.clone())
        })();
        if let Err(error) = swapped {
            let mut failed_root = None;
            if moved_new && target.exists() {
                let failed = PathBuf::from(format!("{}.restore-failed-{}", target.display(), new_uuid()));
                if fs::rename(&target, &failed).is_ok() {
                    failed_root = Some(failed);
                }
            }
            if moved_old && old_root.exists() && !target.exists() {
                let _ = fs::rename(&old_root, &target);
            }
            if let Some(failed) = failed_root {
                if target.exists() {
                    let _ = fs::remove_dir_all(failed);
                }
            }
            return Err(error);
        }
        swapped
    })();
    if prepared.exists() {
        let _ = fs::remove_dir_all(&prepared);
    }
    outcome
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::CompanyDb;
    use crate::path_security::{validate_secure_path, PathValidationOptions, INVALID_PATH, PATH_OUTSIDE_ALLOWED, PATH_TRAVERSAL};
    use std::fs;
    use std::os::unix::fs::symlink;

    fn temp_root(label: &str) -> PathBuf {
        let path = std::env::temp_dir().join(format!("cv-backup-{label}-{}", new_uuid()));
        fs::create_dir_all(&path).unwrap();
        path
    }

    fn company_fixture(root: &Path) -> CompanyDb {
        let source = root.join("source");
        let db = CompanyDb::create(&source).unwrap();
        assert!(db.db_file().is_file());
        assert!(fs::read(&db.db_file()).unwrap().starts_with(b"SQLite format 3"));
        assert!(db.setting("schema_version").unwrap().is_none());
        db.seed_company("company-backup-source", "备份测试企业", "测试").unwrap();
        db.set_setting("graphKeywords", "[\"消防\",\"危化品\"]").unwrap();
        db.set_setting("apiKey", "sk-should-not-ship").unwrap();
        db.set_setting("openWeatherMapApiKey", "weather-secret").unwrap();
        db.set_setting("apiBaseUrl", "https://private.example").unwrap();
        db.set_setting("weatherCache", "sensitive weather response").unwrap();
        for folder in ["originals", "evidence", "vault"] {
            fs::create_dir_all(source.join(folder)).unwrap();
        }
        fs::write(source.join("originals/source.pdf"), b"%PDF-source-bytes").unwrap();
        fs::write(source.join("evidence/proof.bin"), [0, 1, 2, 255]).unwrap();
        fs::write(source.join("vault/notes.md"), "company vault").unwrap();
        fs::write(
            source.join(".compliance-vault"),
            r#"{"version":1,"companyId":"company-backup-source","companyName":"备份测试企业","industry":"测试","createdAt":10}"#,
        )
        .unwrap();
        db
    }

    fn target_company() -> CompanyMetadata {
        CompanyMetadata {
            version: 1,
            company_id: "company-backup-source".into(),
            company_name: "备份测试企业".into(),
            industry: "测试".into(),
            created_at: 10,
            schema_version: 0,
        }
    }

    #[test]
    fn backup_is_version_2_and_drops_secret_settings() {
        let root = temp_root("live");
        let db = company_fixture(&root);
        assert_eq!(db.journal_mode().unwrap(), "wal");
        let archive = root.join("company.zip");
        let manifest = create_backup_archive(db.conn(), &root.join("source"), &archive, Some("company-backup-source")).unwrap();
        assert_eq!(manifest.version, 2);
        assert_eq!(manifest.kind, "compliance-vault-backup");
        assert_eq!(manifest.company_id.as_deref(), Some("company-backup-source"));
        let inspection = inspect_backup_archive(&archive).unwrap();
        let paths: Vec<&str> = inspection.files.iter().map(|file| file.path.as_str()).collect();
        for expected in ["compliance-vault.db", ".compliance-vault", "originals/source.pdf", "evidence/proof.bin", "vault/notes.md"] {
            assert!(paths.contains(&expected), "missing {expected} in {paths:?}");
        }
        let target = root.join("restored");
        fs::create_dir_all(&target).unwrap();
        fs::write(target.join("previous-data.txt"), "old target").unwrap();
        restore_backup_archive(&archive, &target, RestoreOptions {
            expected_company_id: Some("company-backup-source"),
            target_company: Some(target_company()),
            validate_restored: None,
        }).unwrap();
        let restored = CompanyDb::open_readonly(&target).unwrap();
        assert!(restored.integrity_ok().unwrap());
        assert_eq!(restored.setting("graphKeywords").unwrap().as_deref(), Some("[\"消防\",\"危化品\"]"));
        assert!(restored.setting("apiKey").unwrap().is_none());
        assert!(restored.setting("openWeatherMapApiKey").unwrap().is_none());
        assert!(restored.setting("apiBaseUrl").unwrap().is_none());
        assert!(restored.setting("weatherCache").unwrap().is_none());
        assert_eq!(restored.setting("vaultPath").unwrap().as_deref(), Some(target.join("vault").to_str().unwrap()));
        assert_eq!(fs::read(target.join("originals/source.pdf")).unwrap(), b"%PDF-source-bytes");
        assert_eq!(fs::read(target.join("evidence/proof.bin")).unwrap(), vec![0, 1, 2, 255]);
        assert_eq!(fs::read_to_string(target.join("vault/notes.md")).unwrap(), "company vault");
        assert!(!target.join("previous-data.txt").exists());
        let archived = crate::zip_io::read_zip(&fs::read(&archive).unwrap()).unwrap();
        let db_bytes = archived.iter().find(|(name, _)| name == "compliance-vault.db").unwrap().1.as_slice();
        for secret in ["sk-should-not-ship", "weather-secret", "https://private.example", "sensitive weather response"] {
            assert!(!db_bytes.windows(secret.len()).any(|window| window == secret.as_bytes()), "archived db still contains {secret}");
        }
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn rejects_future_schema_traversal_null_and_symlink_escape() {
        let root = temp_root("reject");
        let db = company_fixture(&root);
        db.set_setting("schema_version", "14").unwrap();
        let err = create_backup_archive(db.conn(), &root.join("source"), &root.join("future.zip"), Some("company-backup-source")).unwrap_err();
        assert_eq!(err.code(), Some(BACKUP_INVALID));

        fs::write(root.join("damaged.zip"), b"not a zip").unwrap();
        let err = inspect_backup_archive(&root.join("damaged.zip")).unwrap_err();
        assert_eq!(err.code(), Some(BACKUP_INVALID));

        let stored = crate::zip_io::write_zip(&[("xx/evil".into(), b"untrusted".to_vec())]);
        let from = b"xx/evil";
        let to = b"../evil";
        let mut bytes = stored;
        let mut offset = 0;
        let mut replacements = 0;
        while let Some(found) = bytes[offset..].windows(from.len()).position(|window| window == from) {
            let at = offset + found;
            bytes[at..at + from.len()].copy_from_slice(to);
            offset = at + from.len();
            replacements += 1;
        }
        assert!(replacements >= 2);
        fs::write(root.join("traversal.zip"), &bytes).unwrap();
        let err = inspect_backup_archive(&root.join("traversal.zip")).unwrap_err();
        assert_eq!(err.code(), Some(BACKUP_INVALID));

        let linked = root.join("source/originals/escape");
        symlink(root.join("outside"), &linked).unwrap();
        db.conn().execute("DELETE FROM settings WHERE key = 'schema_version'", []).unwrap();
        let err = create_backup_archive(db.conn(), &root.join("source"), &root.join("link.zip"), Some("company-backup-source")).unwrap_err();
        assert_eq!(err.code(), Some(BACKUP_INVALID));
        assert!(err.to_string().contains("符号链接"));

        let err = validate_secure_path("/tmp/a\0b", &PathValidationOptions::new()).unwrap_err();
        assert_eq!(err.code, INVALID_PATH);
        let err = validate_secure_path("/tmp/foo/../../etc/passwd", &PathValidationOptions::new()).unwrap_err();
        assert_eq!(err.code, PATH_TRAVERSAL);
        let base = root.join("allowed");
        fs::create_dir_all(&base).unwrap();
        let outside = root.join("outside-target");
        fs::create_dir_all(&outside).unwrap();
        symlink(&outside, base.join("link")).unwrap();
        let mut options = PathValidationOptions::new();
        options.allowed_base_path = Some(base.clone());
        let err = validate_secure_path(base.join("link/secret").to_str().unwrap(), &options).unwrap_err();
        assert_eq!(err.code, PATH_OUTSIDE_ALLOWED);
        let _ = fs::remove_dir_all(&root);
    }
}
