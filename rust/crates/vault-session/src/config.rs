//! `companies.json` 与 `.compliance-vault`。读写和回滚顺序跟 `configManager.ts` 一致。

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use md5::{Digest, Md5};
use rusqlite::{Connection, OpenFlags};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use uuid::Uuid;

use crate::pathsec::{validate_secure_path, PathOptions};
use crate::startup::DiscoveredCompany;
use crate::AppError;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompanyInfo {
    pub id: String,
    pub name: String,
    pub industry: String,
    pub contact_person: String,
    pub contact_email: String,
    pub base_path: String,
    pub data_path: String,
    pub created_at: i64,
    pub last_accessed_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompaniesConfig {
    pub version: i64,
    pub active_company_id: Option<String>,
    pub companies: Vec<CompanyInfo>,
    pub recent_paths: Vec<String>,
}

impl Default for CompaniesConfig {
    fn default() -> Self {
        Self { version: 1, active_company_id: None, companies: Vec::new(), recent_paths: Vec::new() }
    }
}

#[derive(Debug, Clone)]
pub struct NewCompany {
    pub name: String,
    pub industry: String,
    pub contact_person: String,
    pub contact_email: String,
    pub base_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultMetadata {
    pub version: i64,
    pub company_id: String,
    pub company_name: String,
    pub industry: String,
    pub created_at: i64,
    pub schema_version: i64,
}

#[derive(Clone)]
pub struct CompanyStore {
    user_data: PathBuf,
    fail_next_commit: Arc<AtomicBool>,
}

impl CompanyStore {
    pub fn new(user_data: impl Into<PathBuf>) -> Self {
        Self { user_data: user_data.into(), fail_next_commit: Arc::new(AtomicBool::new(false)) }
    }

    pub fn user_data(&self) -> &Path {
        &self.user_data
    }

    pub fn config_path(&self) -> PathBuf {
        self.user_data.join("companies.json")
    }

    pub fn fail_next_commit(&self) {
        self.fail_next_commit.store(true, Ordering::SeqCst);
    }

    pub fn read(&self) -> Result<CompaniesConfig, AppError> {
        let path = self.config_path();
        if !path.exists() {
            let defaults = CompaniesConfig::default();
            self.write(&defaults)?;
            return Ok(defaults);
        }
        let text = match fs::read_to_string(&path) {
            Ok(text) => text,
            Err(_) => return Ok(CompaniesConfig::default()),
        };
        let raw: Value = match serde_json::from_str(&text) {
            Ok(value) => value,
            Err(_) => return Ok(CompaniesConfig::default()),
        };
        Ok(normalize_config(&raw))
    }

    pub fn write(&self, config: &CompaniesConfig) -> Result<(), AppError> {
        let path = self.config_path();
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).map_err(|error| AppError::message(error.to_string()))?;
        }
        let tmp = path.with_file_name(format!(
            "{}.{}.tmp",
            path.file_name().and_then(|name| name.to_str()).unwrap_or("companies.json"),
            Uuid::new_v4()
        ));
        let body = serde_json::to_vec_pretty(config).map_err(|error| AppError::message(error.to_string()))?;
        fs::write(&tmp, body).map_err(|error| AppError::message(error.to_string()))?;
        if self.fail_next_commit.swap(false, Ordering::SeqCst) {
            let _ = fs::remove_file(&tmp);
            return Err(AppError::message("config commit failed"));
        }
        if let Err(error) = fs::rename(&tmp, &path) {
            let _ = fs::remove_file(&tmp);
            return Err(AppError::message(error.to_string()));
        }
        Ok(())
    }

    pub fn active_company(&self) -> Result<Option<CompanyInfo>, AppError> {
        let config = self.read()?;
        Ok(active_from(&config))
    }

    pub fn create_company(&self, info: &NewCompany) -> Result<CompanyInfo, AppError> {
        let mut config = self.read()?;
        if config.companies.iter().any(|company| company.name == info.name) {
            return Err(AppError::message(format!("公司名称「{}」已存在，请使用不同的名称", info.name)));
        }
        let base_path = match &info.base_path {
            Some(path) if !path.trim().is_empty() => {
                validate_secure_path(path, &PathOptions::default())?.to_string_lossy().into_owned()
            }
            _ => self.user_data.join("companies").to_string_lossy().into_owned(),
        };
        let mut folder_name = to_english_folder_name(&info.name);
        let existing = config
            .companies
            .iter()
            .filter_map(|company| Path::new(&company.data_path).file_name().map(|name| name.to_string_lossy().to_lowercase()))
            .collect::<std::collections::HashSet<_>>();
        let mut suffix = 0;
        while existing.contains(&folder_name.to_lowercase()) || Path::new(&base_path).join(&folder_name).exists() {
            suffix += 1;
            folder_name = format!("{}-{}", to_english_folder_name(&info.name), &Uuid::new_v4().simple().to_string()[..8]);
            if suffix > 4 {
                return Err(AppError::message("无法生成不冲突的企业数据目录"));
            }
        }
        let data_path = Path::new(&base_path).join(&folder_name);
        let now = vault_db::now_ms();
        let id = format!("company-{now}-{}", &Uuid::new_v4().simple().to_string()[..8]);
        let company = CompanyInfo {
            id: id.clone(),
            name: info.name.clone(),
            industry: info.industry.clone(),
            contact_person: info.contact_person.clone(),
            contact_email: info.contact_email.clone(),
            base_path: base_path.clone(),
            data_path: data_path.to_string_lossy().into_owned(),
            created_at: now,
            last_accessed_at: now,
        };
        let vault = data_path.join("vault");
        if let Err(error) = fs::create_dir_all(&vault) {
            return Err(AppError::message(format!(
                "无法创建数据目录「{}」：{error}。请检查路径权限。",
                data_path.display()
            )));
        }
        let metadata = VaultMetadata {
            version: 1,
            company_id: id.clone(),
            company_name: info.name.clone(),
            industry: info.industry.clone(),
            created_at: now,
            schema_version: 1,
        };
        if let Err(error) = write_json(&data_path.join(".compliance-vault"), &metadata) {
            let _ = fs::remove_dir_all(&data_path);
            return Err(AppError::message(format!(
                "无法创建数据目录「{}」：{error}。请检查路径权限。",
                data_path.display()
            )));
        }
        config.companies.push(company.clone());
        if config.active_company_id.is_none() {
            config.active_company_id = Some(id);
        }
        if let Err(error) = self.write(&config) {
            let _ = fs::remove_dir_all(&data_path);
            return Err(error);
        }
        Ok(company)
    }

    pub fn switch_company(&self, id: &str) -> Result<CompanyInfo, AppError> {
        let mut config = self.read()?;
        let company = config
            .companies
            .iter_mut()
            .find(|company| company.id == id)
            .ok_or_else(|| AppError::message(format!("公司 {id} 不存在")))?;
        company.last_accessed_at = vault_db::now_ms();
        let updated = company.clone();
        let base = updated.base_path.clone();
        config.active_company_id = Some(id.to_string());
        config.recent_paths.retain(|path| path != &base);
        config.recent_paths.insert(0, base);
        config.recent_paths.truncate(5);
        self.write(&config)?;
        Ok(updated)
    }

    pub fn update_data_path(&self, id: &str, new_base_path: &str) -> Result<CompanyInfo, AppError> {
        let mut config = self.read()?;
        let index = config
            .companies
            .iter()
            .position(|company| company.id == id)
            .ok_or_else(|| AppError::message(format!("公司 {id} 不存在")))?;
        let old = config.companies[index].clone();
        let new_base = validate_secure_path(new_base_path, &PathOptions::default())?;
        let folder_name = Path::new(&old.data_path)
            .file_name()
            .ok_or_else(|| AppError::message(format!("公司 {id} 不存在")))?;
        let new_data = new_base.join(folder_name);
        if paths_same(Path::new(&old.data_path), &new_data) {
            return Err(AppError::message("新路径与当前路径相同，无需修改"));
        }
        if new_data.exists() {
            return Err(AppError::message(format!("目标路径「{}」已存在，请选择其他路径", new_data.display())));
        }
        if let Err(error) = fs::create_dir_all(&new_base) {
            return Err(AppError::message(format!(
                "无法创建目标目录「{}」：{error}。请检查路径权限。",
                new_base.display()
            )));
        }
        if let Err(error) = fs::rename(&old.data_path, &new_data) {
            return Err(AppError::message(format!("移动数据目录失败：{error}。请检查文件是否被占用。")));
        }
        config.companies[index].base_path = new_base.to_string_lossy().into_owned();
        config.companies[index].data_path = new_data.to_string_lossy().into_owned();
        let updated = config.companies[index].clone();
        if let Err(error) = self.write(&config) {
            let _ = fs::rename(&new_data, &old.data_path);
            return Err(error);
        }
        Ok(updated)
    }

    pub fn rollback_data_path(&self, previous: &CompanyInfo) -> Result<(), AppError> {
        let mut config = self.read()?;
        let index = config
            .companies
            .iter()
            .position(|company| company.id == previous.id)
            .ok_or_else(|| AppError::message(format!("公司 {} 已不存在，无法回滚数据路径", previous.id)))?;
        let current_path = vault_db::absolute_lexical(Path::new(&config.companies[index].data_path));
        let previous_path = vault_db::absolute_lexical(Path::new(&previous.data_path));
        if current_path == previous_path {
            config.companies[index] = previous.clone();
            config.active_company_id = Some(previous.id.clone());
            self.write(&config)?;
            return Ok(());
        }
        if previous_path.exists() {
            return Err(AppError::message(format!("原公司数据目录已被占用，无法回滚: {}", previous_path.display())));
        }
        let mut moved = false;
        let result = (|| {
            if current_path.exists() {
                fs::rename(&current_path, &previous_path).map_err(|error| AppError::message(error.to_string()))?;
                moved = true;
            }
            config.companies[index] = previous.clone();
            config.active_company_id = Some(previous.id.clone());
            self.write(&config)
        })();
        if result.is_err() && moved && previous_path.exists() && !current_path.exists() {
            let _ = fs::rename(&previous_path, &current_path);
        }
        result
    }

    pub fn stage_deletion(&self, id: &str) -> Result<CompanyDeleteStage, AppError> {
        let mut config = self.read()?;
        let index = config
            .companies
            .iter()
            .position(|company| company.id == id)
            .ok_or_else(|| AppError::message(format!("公司 {id} 不存在")))?;
        let company = config.companies[index].clone();
        let next_active = if config.active_company_id.as_deref() == Some(id) {
            config.companies.iter().find(|item| item.id != id).map(|item| item.id.clone())
        } else {
            config.active_company_id.clone()
        };
        let previous = config.clone();
        config.companies.remove(index);
        if previous.active_company_id.as_deref() == Some(id) {
            config.active_company_id = next_active.clone();
        }
        let tombstone = format!("{}.deleting-{}", company.data_path, Uuid::new_v4());
        let mut moved = false;
        let prepared = (|| {
            if Path::new(&company.data_path).exists() {
                fs::rename(&company.data_path, &tombstone).map_err(|error| AppError::message(error.to_string()))?;
                moved = true;
            }
            self.write(&config)
        })();
        if let Err(error) = prepared {
            let _ = self.write(&previous);
            if moved {
                let _ = fs::rename(&tombstone, &company.data_path);
            }
            return Err(error);
        }
        Ok(CompanyDeleteStage {
            store: self.clone(),
            company,
            next_active_id: next_active,
            previous,
            tombstone,
            moved,
            completed: false,
        })
    }

    pub fn delete_company(&self, id: &str) -> Result<(), AppError> {
        let mut staged = self.stage_deletion(id)?;
        if let Err(error) = staged.commit() {
            let _ = staged.rollback();
            return Err(AppError::message(format!(
                "删除公司数据失败：{error}。原数据已尝试恢复，请检查文件是否被占用。"
            )));
        }
        Ok(())
    }

    pub fn scan(&self, scan_path: Option<&Path>) -> Result<Vec<DiscoveredCompany>, AppError> {
        let target = scan_path
            .map(Path::to_path_buf)
            .unwrap_or_else(|| self.user_data.join("companies"));
        if !target.exists() {
            return Ok(Vec::new());
        }
        let mut results = Vec::new();
        let entries = fs::read_dir(&target).map_err(|error| AppError::message(error.to_string()))?;
        for entry in entries.flatten() {
            if !entry.file_type().map(|kind| kind.is_dir()).unwrap_or(false) {
                continue;
            }
            let dir = entry.path();
            if !dir.join("compliance-vault.db").is_file() {
                continue;
            }
            let metadata = read_metadata(&dir).or_else(|| infer_metadata(&dir, true));
            if let Some(metadata) = metadata {
                results.push(DiscoveredCompany {
                    data_path: dir.to_string_lossy().into_owned(),
                    company_name: metadata.company_name,
                    company_id: metadata.company_id,
                    industry: metadata.industry,
                    created_at: metadata.created_at,
                    schema_version: metadata.schema_version,
                    source: "scan".to_string(),
                });
            }
        }
        Ok(results)
    }

    pub fn validate_data(&self, dir_path: &Path) -> Validation {
        if !dir_path.exists() {
            return Validation { valid: false, error: Some("目录不存在".into()), metadata: None, has_multiple: false, sub_companies: Vec::new() };
        }
        let db_path = dir_path.join("compliance-vault.db");
        if db_path.is_file() {
            let metadata = read_metadata(dir_path).or_else(|| infer_metadata(dir_path, true));
            match open_readonly(&db_path) {
                Ok(conn) => {
                    if let Err(error) = integrity_and_tables(&conn) {
                        return Validation { valid: false, error: Some(error), metadata, has_multiple: false, sub_companies: Vec::new() };
                    }
                    Validation { valid: true, error: None, metadata, has_multiple: false, sub_companies: Vec::new() }
                }
                Err(error) => Validation {
                    valid: false,
                    error: Some(format!("数据库读取失败: {error}")),
                    metadata,
                    has_multiple: false,
                    sub_companies: Vec::new(),
                },
            }
        } else {
            match self.scan(Some(dir_path)) {
                Ok(found) if !found.is_empty() => Validation {
                    valid: true,
                    error: None,
                    metadata: None,
                    has_multiple: true,
                    sub_companies: found,
                },
                Ok(_) => Validation {
                    valid: false,
                    error: Some("未在此目录中找到有效的 EHS management system 数据".into()),
                    metadata: None,
                    has_multiple: false,
                    sub_companies: Vec::new(),
                },
                Err(error) => Validation {
                    valid: false,
                    error: Some(error.message),
                    metadata: None,
                    has_multiple: false,
                    sub_companies: Vec::new(),
                },
            }
        }
    }

    pub fn recover(&self, data_path: &str) -> Result<CompanyInfo, AppError> {
        let data_path = validate_secure_path(data_path, &PathOptions { check_exists: true, allowed_base: None })?;
        let meta_path = data_path.join(".compliance-vault");
        let metadata = if meta_path.exists() {
            let kind = fs::symlink_metadata(&meta_path).map_err(|error| AppError::message(error.to_string()))?;
            if !kind.is_file() || kind.file_type().is_symlink() {
                return Err(AppError::message("企业元数据必须是普通文件"));
            }
            read_metadata(&data_path).ok_or_else(|| AppError::message("无法从数据目录恢复公司信息"))?
        } else {
            infer_metadata(&data_path, false).ok_or_else(|| AppError::message("无法从数据目录恢复公司信息"))?
        };
        if metadata.company_id.trim().is_empty() || metadata.company_name.trim().is_empty() {
            return Err(AppError::message("企业元数据缺少有效的公司 ID 或名称"));
        }
        let mut config = self.read()?;
        let resolved = vault_db::absolute_lexical(&data_path);
        if let Some(existing) = config.companies.iter_mut().find(|company| vault_db::absolute_lexical(Path::new(&company.data_path)) == resolved) {
            if existing.id != metadata.company_id {
                return Err(AppError::message(format!(
                    "目标目录已登记为公司 {}，但备份 ID 为 {}",
                    existing.id, metadata.company_id
                )));
            }
            existing.last_accessed_at = vault_db::now_ms();
            let updated = existing.clone();
            config.active_company_id = Some(updated.id.clone());
            let previous = self.read()?;
            if let Err(error) = self.write(&config) {
                let _ = self.write(&previous);
                return Err(error);
            }
            if !meta_path.exists() {
                write_company_metadata(&data_path, &updated)?;
            }
            return Ok(updated);
        }
        if let Some(conflict) = config.companies.iter().find(|company| company.id == metadata.company_id) {
            let _ = conflict;
            return Err(AppError::message(format!(
                "公司 ID {} 已登记到其他数据目录，拒绝重复注册",
                metadata.company_id
            )));
        }
        let company = CompanyInfo {
            id: metadata.company_id.clone(),
            name: metadata.company_name.clone(),
            industry: metadata.industry.clone(),
            contact_person: String::new(),
            contact_email: String::new(),
            base_path: data_path.parent().unwrap_or(&data_path).to_string_lossy().into_owned(),
            data_path: data_path.to_string_lossy().into_owned(),
            created_at: metadata.created_at,
            last_accessed_at: vault_db::now_ms(),
        };
        config.companies.push(company.clone());
        config.active_company_id = Some(company.id.clone());
        let parent = company.base_path.clone();
        if !config.recent_paths.iter().any(|path| path == &parent) {
            config.recent_paths.insert(0, parent);
            config.recent_paths.truncate(5);
        }
        let previous = self.read()?;
        if let Err(error) = self.write(&config) {
            let _ = self.write(&previous);
            return Err(error);
        }
        if !meta_path.exists() {
            if let Err(error) = write_company_metadata(&data_path, &company) {
                let _ = self.write(&previous);
                return Err(error);
            }
        }
        Ok(company)
    }

    pub fn remove_created_company(&self, company: &CompanyInfo) -> Result<(), AppError> {
        let mut config = self.read()?;
        config.companies.retain(|item| item.id != company.id);
        if config.active_company_id.as_deref() == Some(company.id.as_str()) {
            config.active_company_id = None;
        }
        self.write(&config)?;
        let _ = fs::remove_dir_all(&company.data_path);
        Ok(())
    }
}

pub struct CompanyDeleteStage {
    store: CompanyStore,
    pub company: CompanyInfo,
    pub next_active_id: Option<String>,
    previous: CompaniesConfig,
    tombstone: String,
    moved: bool,
    completed: bool,
}

impl CompanyDeleteStage {
    pub fn commit(&mut self) -> Result<(), AppError> {
        if self.completed {
            return Ok(());
        }
        if self.moved && Path::new(&self.tombstone).exists() {
            fs::remove_dir_all(&self.tombstone).map_err(|error| AppError::message(error.to_string()))?;
        }
        self.completed = true;
        Ok(())
    }

    pub fn rollback(&mut self) -> Result<(), AppError> {
        if self.completed {
            return Ok(());
        }
        self.store.write(&self.previous)?;
        if self.moved && Path::new(&self.tombstone).exists() && !Path::new(&self.company.data_path).exists() {
            fs::rename(&self.tombstone, &self.company.data_path).map_err(|error| AppError::message(error.to_string()))?;
        }
        self.completed = true;
        Ok(())
    }
}

#[derive(Debug, Clone)]
pub struct Validation {
    pub valid: bool,
    pub error: Option<String>,
    pub metadata: Option<VaultMetadata>,
    pub has_multiple: bool,
    pub sub_companies: Vec<DiscoveredCompany>,
}

pub fn write_company_metadata(data_path: &Path, company: &CompanyInfo) -> Result<(), AppError> {
    let secure = validate_secure_path(&data_path.to_string_lossy(), &PathOptions::default())?;
    let meta_path = secure.join(".compliance-vault");
    let schema_version = schema_version_of(&secure);
    let metadata = VaultMetadata {
        version: 1,
        company_id: company.id.clone(),
        company_name: company.name.clone(),
        industry: company.industry.clone(),
        created_at: company.created_at,
        schema_version,
    };
    let temp = meta_path.with_file_name(format!(".compliance-vault.{}.tmp", Uuid::new_v4()));
    let previous = meta_path.with_file_name(format!(".compliance-vault.{}.previous", Uuid::new_v4()));
    let mut moved_previous = false;
    let mut installed = false;
    let result = (|| {
        fs::create_dir_all(&secure).map_err(|error| AppError::message(error.to_string()))?;
        write_json(&temp, &metadata)?;
        if meta_path.exists() {
            let kind = fs::symlink_metadata(&meta_path).map_err(|error| AppError::message(error.to_string()))?;
            if !kind.is_file() || kind.file_type().is_symlink() {
                return Err(AppError::message("企业元数据必须是普通文件"));
            }
            fs::rename(&meta_path, &previous).map_err(|error| AppError::message(error.to_string()))?;
            moved_previous = true;
        }
        fs::rename(&temp, &meta_path).map_err(|error| AppError::message(error.to_string()))?;
        installed = true;
        if moved_previous {
            let _ = fs::remove_file(&previous);
        }
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temp);
        if installed {
            let _ = fs::remove_file(&meta_path);
        }
        if moved_previous && previous.exists() && !meta_path.exists() {
            let _ = fs::rename(&previous, &meta_path);
        }
    }
    result
}

fn schema_version_of(data_path: &Path) -> i64 {
    let db_path = data_path.join("compliance-vault.db");
    if !db_path.is_file() {
        return 0;
    }
    let Ok(conn) = Connection::open_with_flags(&db_path, OpenFlags::SQLITE_OPEN_READ_ONLY) else {
        return 0;
    };
    conn.query_row("SELECT value FROM settings WHERE key = 'schema_version'", [], |row| row.get::<_, String>(0))
        .ok()
        .and_then(|value| value.parse().ok())
        .unwrap_or(0)
}

fn infer_metadata(dir: &Path, persist: bool) -> Option<VaultMetadata> {
    let db_path = dir.join("compliance-vault.db");
    let conn = Connection::open_with_flags(&db_path, OpenFlags::SQLITE_OPEN_READ_ONLY).ok()?;
    let schema_version = conn
        .query_row("SELECT value FROM settings WHERE key = 'schema_version'", [], |row| row.get::<_, String>(0))
        .ok()
        .and_then(|value| value.parse().ok())
        .unwrap_or(0);
    let folder = dir.file_name().map(|name| name.to_string_lossy().into_owned()).unwrap_or_else(|| "company".into());
    let digest = format!("{:x}", Md5::new().chain_update(folder.as_bytes()).finalize());
    let metadata = VaultMetadata {
        version: 1,
        company_id: format!("recovered-{}", &digest[..12]),
        company_name: title_case_folder(&folder),
        industry: String::new(),
        created_at: 0,
        schema_version,
    };
    if persist {
        let _ = write_json(&dir.join(".compliance-vault"), &metadata);
    }
    Some(metadata)
}

fn read_metadata(dir: &Path) -> Option<VaultMetadata> {
    let text = fs::read_to_string(dir.join(".compliance-vault")).ok()?;
    serde_json::from_str(&text).ok()
}

fn integrity_and_tables(conn: &Connection) -> Result<(), String> {
    let status: String = conn
        .query_row("PRAGMA integrity_check", [], |row| row.get(0))
        .map_err(|error| format!("数据库读取失败: {error}"))?;
    if status != "ok" {
        return Err("数据库文件已损坏".into());
    }
    let mut statement = conn
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
        .map_err(|error| format!("数据库读取失败: {error}"))?;
    let names = statement
        .query_map([], |row| row.get::<_, String>(0))
        .map_err(|error| format!("数据库读取失败: {error}"))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| format!("数据库读取失败: {error}"))?;
    for required in ["regulation_files", "articles", "settings"] {
        if !names.iter().any(|name| name == required) {
            return Err(format!("缺少必需表: {required}"));
        }
    }
    Ok(())
}

fn open_readonly(path: &Path) -> Result<Connection, rusqlite::Error> {
    Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)
}

fn active_from(config: &CompaniesConfig) -> Option<CompanyInfo> {
    let id = config.active_company_id.as_deref()?;
    config.companies.iter().find(|company| company.id == id).cloned()
}

fn normalize_config(raw: &Value) -> CompaniesConfig {
    let version = raw.get("version").and_then(Value::as_i64).unwrap_or(1);
    let active = raw
        .get("activeCompanyId")
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
        .map(str::to_string);
    let companies = raw
        .get("companies")
        .and_then(Value::as_array)
        .map(|items| items.iter().filter_map(company_from_value).collect())
        .unwrap_or_default();
    let recent_paths = raw
        .get("recentPaths")
        .and_then(Value::as_array)
        .map(|items| items.iter().filter_map(|item| item.as_str().map(str::to_string)).collect())
        .unwrap_or_default();
    CompaniesConfig { version, active_company_id: active, companies, recent_paths }
}

fn company_from_value(value: &Value) -> Option<CompanyInfo> {
    let created_at = value.get("createdAt").and_then(Value::as_i64).unwrap_or(0);
    Some(CompanyInfo {
        id: value.get("id").and_then(Value::as_str)?.to_string(),
        name: value.get("name").and_then(Value::as_str).unwrap_or("").to_string(),
        industry: value.get("industry").and_then(Value::as_str).unwrap_or("").to_string(),
        contact_person: value.get("contactPerson").and_then(Value::as_str).unwrap_or("").to_string(),
        contact_email: value.get("contactEmail").and_then(Value::as_str).unwrap_or("").to_string(),
        base_path: value.get("basePath").and_then(Value::as_str).unwrap_or("").to_string(),
        data_path: value.get("dataPath").and_then(Value::as_str).unwrap_or("").to_string(),
        created_at,
        last_accessed_at: value.get("lastAccessedAt").and_then(Value::as_i64).unwrap_or(created_at),
    })
}

fn write_json(path: &Path, value: &impl Serialize) -> Result<(), AppError> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|error| AppError::message(error.to_string()))?;
    }
    let body = serde_json::to_vec_pretty(value).map_err(|error| AppError::message(error.to_string()))?;
    fs::write(path, body).map_err(|error| AppError::message(error.to_string()))
}

fn paths_same(left: &Path, right: &Path) -> bool {
    vault_db::absolute_lexical(left) == vault_db::absolute_lexical(right)
}

fn to_english_folder_name(name: &str) -> String {
    const MAP: &[(&str, &str)] = &[
        ("科技", "tech"),
        ("信息", "info"),
        ("网络", "net"),
        ("数据", "data"),
        ("安全", "security"),
        ("智能", "smart"),
        ("数字", "digital"),
        ("云", "cloud"),
        ("软件", "software"),
        ("电子", "electronics"),
        ("通信", "telecom"),
        ("能源", "energy"),
        ("金融", "finance"),
        ("医疗", "medical"),
        ("教育", "education"),
        ("制造", "manufacturing"),
        ("物流", "logistics"),
        ("建筑", "construction"),
    ];
    let mut folder = name.trim().to_string();
    for (zh, en) in MAP {
        folder = folder.replace(zh, en);
    }
    let mut cleaned = String::new();
    for character in folder.chars() {
        if ('\u{4e00}'..='\u{9fff}').contains(&character) {
            continue;
        }
        if character.is_ascii_alphanumeric() || character == '-' || character == '_' {
            cleaned.push(character.to_ascii_lowercase());
        } else if !cleaned.ends_with('-') {
            cleaned.push('-');
        }
    }
    let cleaned = cleaned.trim_matches('-').to_string();
    if cleaned.is_empty() {
        format!("company-{}", base36(vault_db::now_ms() as u64))
    } else {
        cleaned
    }
}

fn title_case_folder(name: &str) -> String {
    let spaced = name.replace(['-', '_'], " ");
    let mut out = String::new();
    let mut new_word = true;
    for character in spaced.chars() {
        if character.is_whitespace() {
            new_word = true;
            out.push(character);
        } else if new_word && character.is_ascii_alphanumeric() {
            out.extend(character.to_uppercase());
            new_word = false;
        } else {
            out.push(character);
            if character.is_ascii_alphanumeric() {
                new_word = false;
            }
        }
    }
    out
}

fn base36(mut value: u64) -> String {
    const DIGITS: &[u8] = b"0123456789abcdefghijklmnopqrstuvwxyz";
    if value == 0 {
        return "0".into();
    }
    let mut bytes = Vec::new();
    while value > 0 {
        bytes.push(DIGITS[(value % 36) as usize]);
        value /= 36;
    }
    bytes.reverse();
    String::from_utf8(bytes).unwrap_or_else(|_| "0".into())
}
